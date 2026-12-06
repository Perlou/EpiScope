from dataclasses import dataclass
from io import BytesIO
from typing import Any

import numpy as np
import pyarrow.parquet as pq
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.storage import storage_client
from app.models.episode import Episode
from app.models.qa_annotation import QAAnnotation, QACategory, QASeverity, QASource


@dataclass(slots=True)
class PrecheckConfig:
    adaptive_drop_threshold: bool = True
    fixed_drop_threshold_sec: float = 0.040
    drop_factor: float = 1.5
    velocity_threshold_rad_per_sec: float = 4.5
    tracking_error_threshold_rad: float = 0.25
    tracking_error_min_duration_sec: float = 0.20
    merge_window_sec: float = 0.30
    idle_velocity_threshold: float = 0.02


@dataclass(slots=True)
class DetectedAnomaly:
    start_time_sec: float
    end_time_sec: float
    frame_index: int
    category: QACategory
    severity: QASeverity
    joint_name: str | None
    metric_value: float
    comment: str


@dataclass(slots=True)
class PrecheckAnalysis:
    num_frames: int
    duration_sec: float
    joint_names: list[str]
    drop_frame_count: int
    velocity_spike_count: int
    tracking_error_count: int
    nan_count: int
    tracking_rmse: float
    max_velocity_spike: float
    summary: dict[str, Any]
    anomalies: list[DetectedAnomaly]


def analyze_parquet_bytes(
    parquet_bytes: bytes,
    fps: float = 30.0,
    joint_names: list[str] | None = None,
    config: PrecheckConfig | None = None,
) -> PrecheckAnalysis:
    cfg = config or PrecheckConfig()
    table = pq.read_table(BytesIO(parquet_bytes))
    cols = set(table.column_names)
    num_frames = table.num_rows

    if num_frames == 0:
        return PrecheckAnalysis(
            num_frames=0,
            duration_sec=0.0,
            joint_names=joint_names or [],
            drop_frame_count=0,
            velocity_spike_count=0,
            tracking_error_count=0,
            nan_count=0,
            tracking_rmse=0.0,
            max_velocity_spike=0.0,
            summary={"effectiveDropThresholdMs": round(cfg.fixed_drop_threshold_sec * 1000, 1)},
            anomalies=[],
        )

    if "timestamp" in cols:
        raw_ts = np.asarray(table["timestamp"].to_pylist(), dtype=np.float64)
        timestamps = raw_ts - raw_ts[0]
    else:
        timestamps = np.arange(num_frames, dtype=np.float64) / max(fps, 1.0)

    if "frame_index" in cols:
        frame_indices = np.asarray(table["frame_index"].to_pylist(), dtype=np.int32)
    else:
        frame_indices = np.arange(num_frames, dtype=np.int32)

    obs_list = table["observation.state"].to_pylist() if "observation.state" in cols else []
    act_list = table["action"].to_pylist() if "action" in cols else obs_list

    obs_arr = np.asarray(obs_list, dtype=np.float32)  # shape (N, J)
    act_arr = np.asarray(act_list, dtype=np.float32)  # shape (N, J)
    if obs_arr.ndim == 1:
        obs_arr = obs_arr.reshape(num_frames, -1)
    if act_arr.ndim == 1:
        act_arr = act_arr.reshape(num_frames, -1)

    num_joints = obs_arr.shape[1] if obs_arr.size > 0 else 0
    resolved_joints = (
        joint_names
        if joint_names and len(joint_names) == num_joints
        else [f"joint_{i + 1}" for i in range(num_joints)]
    )

    expected_dt = 1.0 / fps if fps > 0 else 1.0 / 30.0
    effective_drop_sec = (
        max(cfg.drop_factor * expected_dt, cfg.fixed_drop_threshold_sec)
        if cfg.adaptive_drop_threshold
        else cfg.fixed_drop_threshold_sec
    )

    anomalies: list[DetectedAnomaly] = []
    drop_frame_count = 0
    velocity_spike_count = 0
    tracking_error_count = 0
    nan_count = 0
    max_velocity_spike = 0.0

    # 1. Frame drop scan
    dts = np.diff(timestamps)
    for i, dt in enumerate(dts, start=1):
        if not np.isfinite(dt):
            nan_count += 1
            continue
        if dt > effective_drop_sec:
            drop_frame_count += 1
            dt_ms = float(dt * 1000.0)
            anomalies.append(
                DetectedAnomaly(
                    start_time_sec=float(timestamps[i - 1]),
                    end_time_sec=float(timestamps[i]),
                    frame_index=int(frame_indices[i]),
                    category=QACategory.FRAME_DROP,
                    severity=QASeverity.CRITICAL if dt_ms > 80.0 else QASeverity.WARNING,
                    joint_name=None,
                    metric_value=round(dt_ms, 2),
                    comment=f"掉帧告警：帧间隔 {dt_ms:.1f} ms (阈值 {effective_drop_sec * 1000:.1f} ms)",
                )
            )

    # 2. Per-joint velocity spikes, sustained tracking error, NaN & RMSE
    per_joint_rmse: dict[str, float] = {}
    global_sq_sum = 0.0
    global_count = 0
    frame_has_motion = np.zeros(num_frames, dtype=np.bool_)

    for j in range(num_joints):
        jname = resolved_joints[j]
        q_col = obs_arr[:, j]
        a_col = act_arr[:, j]

        finite_mask = np.isfinite(q_col) & np.isfinite(a_col)
        invalid_indices = np.where(~finite_mask)[0]
        nan_count += int(invalid_indices.size)
        for bad_i in invalid_indices[:5]:
            anomalies.append(
                DetectedAnomaly(
                    start_time_sec=float(timestamps[bad_i]),
                    end_time_sec=float(timestamps[bad_i]),
                    frame_index=int(frame_indices[bad_i]),
                    category=QACategory.NAN_VALUE,
                    severity=QASeverity.CRITICAL,
                    joint_name=jname,
                    metric_value=0.0,
                    comment=f"数值异常：{jname} 在第 {int(frame_indices[bad_i])} 帧出现 NaN/Inf",
                )
            )

        valid_diff = np.abs(a_col[finite_mask] - q_col[finite_mask])
        if valid_diff.size > 0:
            sq_sum = float(np.sum(valid_diff**2))
            per_joint_rmse[jname] = round(float(np.sqrt(sq_sum / valid_diff.size)), 4)
            global_sq_sum += sq_sum
            global_count += int(valid_diff.size)
        else:
            per_joint_rmse[jname] = 0.0

        # Sustained tracking error scan
        err_start = -1
        err_peak = 0.0
        err_peak_frame = 0
        for i in range(num_frames):
            if not finite_mask[i]:
                continue
            abs_err = float(abs(a_col[i] - q_col[i]))
            if abs_err > cfg.tracking_error_threshold_rad:
                if err_start == -1:
                    err_start = i
                    err_peak = abs_err
                    err_peak_frame = int(frame_indices[i])
                elif abs_err > err_peak:
                    err_peak = abs_err
                    err_peak_frame = int(frame_indices[i])
            elif err_start != -1:
                dur = float(timestamps[i - 1] - timestamps[err_start])
                if dur >= cfg.tracking_error_min_duration_sec:
                    tracking_error_count += 1
                    anomalies.append(
                        DetectedAnomaly(
                            start_time_sec=float(timestamps[err_start]),
                            end_time_sec=float(timestamps[i - 1]),
                            frame_index=err_peak_frame,
                            category=QACategory.TRACKING_ERROR,
                            severity=QASeverity.CRITICAL if err_peak > 0.45 else QASeverity.WARNING,
                            joint_name=jname,
                            metric_value=round(err_peak, 3),
                            comment=f"跟踪误差超限：{jname} 峰值 |action - state| = {err_peak:.3f} rad (持续 {dur * 1000:.0f} ms)",
                        )
                    )
                err_start = -1

        if err_start != -1:
            dur = float(timestamps[-1] - timestamps[err_start])
            if dur >= cfg.tracking_error_min_duration_sec:
                tracking_error_count += 1
                anomalies.append(
                    DetectedAnomaly(
                        start_time_sec=float(timestamps[err_start]),
                        end_time_sec=float(timestamps[-1]),
                        frame_index=err_peak_frame,
                        category=QACategory.TRACKING_ERROR,
                        severity=QASeverity.CRITICAL if err_peak > 0.45 else QASeverity.WARNING,
                        joint_name=jname,
                        metric_value=round(err_peak, 3),
                        comment=f"跟踪误差超限：{jname} 峰值 |action - state| = {err_peak:.3f} rad (持续 {dur * 1000:.0f} ms)",
                    )
                )

        # Velocity spike scan with merge window
        active_spike: DetectedAnomaly | None = None
        for i in range(1, num_frames):
            if not (finite_mask[i] and finite_mask[i - 1]):
                continue
            dt = max(float(timestamps[i] - timestamps[i - 1]), 1e-4)
            vel = float(abs(q_col[i] - q_col[i - 1]) / dt)
            if vel > cfg.idle_velocity_threshold:
                frame_has_motion[i] = True
            if vel > max_velocity_spike:
                max_velocity_spike = vel
            if vel > cfg.velocity_threshold_rad_per_sec:
                t_now = float(timestamps[i])
                if active_spike is not None and (t_now - active_spike.end_time_sec) <= cfg.merge_window_sec:
                    active_spike.end_time_sec = t_now
                    if vel > active_spike.metric_value:
                        active_spike.metric_value = round(vel, 2)
                        active_spike.frame_index = int(frame_indices[i])
                        active_spike.severity = (
                            QASeverity.CRITICAL if vel > 6.5 else QASeverity.WARNING
                        )
                        active_spike.comment = f"关节速度突变：{jname} 峰值角速度 {vel:.2f} rad/s (阈值 {cfg.velocity_threshold_rad_per_sec} rad/s)"
                else:
                    velocity_spike_count += 1
                    active_spike = DetectedAnomaly(
                        start_time_sec=float(timestamps[i - 1]),
                        end_time_sec=t_now,
                        frame_index=int(frame_indices[i]),
                        category=QACategory.VELOCITY_SPIKE,
                        severity=QASeverity.CRITICAL if vel > 6.5 else QASeverity.WARNING,
                        joint_name=jname,
                        metric_value=round(vel, 2),
                        comment=f"关节速度突变：{jname} 峰值角速度 {vel:.2f} rad/s (阈值 {cfg.velocity_threshold_rad_per_sec} rad/s)",
                    )
                    anomalies.append(active_spike)

    anomalies.sort(key=lambda x: x.start_time_sec)
    duration_sec = float(timestamps[-1] - timestamps[0]) if num_frames > 1 else 0.0
    tracking_rmse = round(float(np.sqrt(global_sq_sum / global_count)), 4) if global_count > 0 else 0.0
    idle_ratio = (
        round(float(np.sum(~frame_has_motion[1:]) / max(num_frames - 1, 1)), 3)
        if num_frames > 1
        else 0.0
    )

    summary = {
        "dropFrameCount": drop_frame_count,
        "velocitySpikeCount": velocity_spike_count,
        "trackingErrorCount": tracking_error_count,
        "nanCount": nan_count,
        "idleFrameRatio": idle_ratio,
        "trackingRmse": tracking_rmse,
        "maxVelocitySpike": round(max_velocity_spike, 2),
        "effectiveDropThresholdMs": round(effective_drop_sec * 1000.0, 1),
        "perJointRmse": per_joint_rmse,
    }

    return PrecheckAnalysis(
        num_frames=num_frames,
        duration_sec=round(duration_sec, 4),
        joint_names=resolved_joints,
        drop_frame_count=drop_frame_count,
        velocity_spike_count=velocity_spike_count,
        tracking_error_count=tracking_error_count,
        nan_count=nan_count,
        tracking_rmse=tracking_rmse,
        max_velocity_spike=round(max_velocity_spike, 2),
        summary=summary,
        anomalies=anomalies,
    )


async def run_episode_precheck(
    db: AsyncSession,
    episode: Episode,
    config: PrecheckConfig | None = None,
) -> PrecheckAnalysis:
    raw_bytes = storage_client.get_bytes(episode.parquet_key)
    analysis = analyze_parquet_bytes(
        raw_bytes,
        fps=episode.fps,
        joint_names=episode.joint_names or None,
        config=config,
    )

    episode.num_frames = analysis.num_frames
    episode.duration_sec = analysis.duration_sec
    if not episode.joint_names:
        episode.joint_names = analysis.joint_names
    episode.drop_frame_count = analysis.drop_frame_count
    episode.velocity_spike_count = analysis.velocity_spike_count
    episode.tracking_rmse = analysis.tracking_rmse
    episode.precheck_summary = analysis.summary

    # Replace previous auto_precheck annotations idempotently (preserving human annotations)
    await db.execute(
        delete(QAAnnotation).where(
            QAAnnotation.episode_id == episode.id,
            QAAnnotation.source == QASource.AUTO_PRECHECK,
        )
    )

    for item in analysis.anomalies:
        db.add(
            QAAnnotation(
                episode_id=episode.id,
                author_id=None,
                start_time_sec=item.start_time_sec,
                end_time_sec=item.end_time_sec,
                frame_index=item.frame_index,
                category=item.category,
                severity=item.severity,
                joint_name=item.joint_name,
                metric_value=item.metric_value,
                comment=item.comment,
                source=QASource.AUTO_PRECHECK,
                is_resolved=False,
            )
        )

    await db.flush()
    return analysis
