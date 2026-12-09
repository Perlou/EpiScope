"""HuggingFace LeRobot v2 / v2.1 / v3.0 dataset import service.

Shared by both the authenticated Studio API (`POST /api/v1/uploads/import-huggingface`)
and the CLI script (`scripts/ingest_lerobot.py`).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.storage import storage_client
from app.models.episode import Episode
from app.models.user import User
from app.schemas.episode import EpisodeIngestRequest
from app.services import quota_service
from app.services.episode_service import ingest_episode
from app.services.vision_service import index_episode_frames

DEFAULT_HF_ENDPOINTS: tuple[str, ...] = (
    "https://hf-mirror.com",
    "https://huggingface.co",
)

HF_REPO_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


@dataclass(frozen=True)
class HfDatasetPreset:
    repo: str
    title: str
    description: str
    robot_type: str
    dof: int
    fps: float
    default_count: int = 2


HF_DATASET_PRESETS: tuple[HfDatasetPreset, ...] = (
    HfDatasetPreset(
        repo="lerobot/aloha_sim_insertion_human",
        title="ALOHA 双臂精密插孔（人工遥操）",
        description="真实 HuggingFace LeRobot v3.0 数据集 · 14-DoF 双臂协同插孔 + 俯视真机视频",
        robot_type="aloha_bimanual",
        dof=14,
        fps=50.0,
        default_count=2,
    ),
    HfDatasetPreset(
        repo="lerobot/aloha_sim_transfer_cube_human",
        title="ALOHA 双臂方块交接（人工遥操）",
        description="真实 HuggingFace LeRobot v3.0 数据集 · 14-DoF 双手传递方块 + 俯视相机视频",
        robot_type="aloha_bimanual",
        dof=14,
        fps=50.0,
        default_count=2,
    ),
    HfDatasetPreset(
        repo="lerobot/aloha_sim_insertion_scripted",
        title="ALOHA 双臂插孔（脚本专家轨迹）",
        description="低噪声脚本专家策略演示，适合与人工遥操轨迹做跟踪误差 RMSE 对比分析",
        robot_type="aloha_bimanual",
        dof=14,
        fps=50.0,
        default_count=2,
    ),
    HfDatasetPreset(
        repo="lerobot/aloha_sim_transfer_cube_scripted",
        title="ALOHA 双臂交接（脚本专家轨迹）",
        description="高精度双臂抓取交接脚本演示 · 50Hz 14-DoF 关节与动作指令同步",
        robot_type="aloha_bimanual",
        dof=14,
        fps=50.0,
        default_count=2,
    ),
    HfDatasetPreset(
        repo="lerobot/svla_so100_pickplace",
        title="LeRobot SO-100 桌面抓取放置（6-DoF 开源臂）",
        description="HuggingFace 官方开源低成本 SO-100 桌面臂数据集 · 自动匹配 3D SO-100 URDF",
        robot_type="so100",
        dof=6,
        fps=30.0,
        default_count=2,
    ),
    HfDatasetPreset(
        repo="lerobot/pusht",
        title="Push-T 平面推块基准任务",
        description="具身智能经典 Diffusion Policy 基准数据集 · 10Hz 状态与顶视相机视频",
        robot_type="pusht_planar",
        dof=2,
        fps=10.0,
        default_count=2,
    ),
)


def parse_lerobot_meta(info: dict[str, Any], repo: str) -> dict[str, Any]:
    """Extracts FPS, robot type, joint names, camera keys, and v2/v3 path templates from info.json."""
    features = info.get("features") or {}
    fps = float(info.get("fps") or 30.0)
    robot_type = str(info.get("robot_type") or "").strip()
    codebase_version = str(info.get("codebase_version") or "v2.0")

    state_feat = features.get("observation.state") or {}
    state_names = state_feat.get("names")
    joint_names: list[str] = []
    if isinstance(state_names, list):
        joint_names = [str(n) for n in state_names]
    elif isinstance(state_names, dict):
        for val in state_names.values():
            if isinstance(val, list):
                joint_names.extend(str(n) for n in val)

    shape = state_feat.get("shape") or []
    dof = int(shape[0]) if isinstance(shape, list) and shape else len(joint_names)

    lower_repo = repo.lower()
    lower_rt = robot_type.lower()
    lower_joints = {n.lower() for n in joint_names}

    if (
        "unitree" in lower_repo
        or "unitree" in lower_rt
        or "_g1" in lower_repo
        or lower_rt in ("g1", "unitree_g1")
        or "waist_yaw_joint" in lower_joints
    ):
        robot_type = "unitree_g1"
        urdf_key = "/robots/g1/unitree_g1_upper.urdf"
    elif (
        "ur5" in lower_repo
        or "ur5" in lower_rt
        or "ur10" in lower_rt
        or "shoulder_pan_joint" in lower_joints
    ):
        robot_type = "ur5e"
        urdf_key = "/robots/ur5e/ur5e_gripper.urdf"
    elif (
        "so100" in lower_repo
        or "so-100" in lower_repo
        or "so101" in lower_repo
        or "so100" in lower_rt
        or "so101" in lower_rt
        or "elbow_flex" in lower_joints
    ):
        robot_type = "so100"
        urdf_key = "/robots/so100/so100_arm.urdf"
    elif "aloha" in lower_repo or "aloha" in lower_rt or dof >= 14:
        robot_type = "aloha_bimanual"
        urdf_key = "/robots/aloha/aloha_bimanual.urdf"
    else:
        if not robot_type:
            robot_type = "franka_panda"
        urdf_key = "/robots/panda/panda_primitive.urdf"

    camera_keys: list[str] = []
    for k, feat in features.items():
        if not isinstance(feat, dict):
            continue
        dtype = str(feat.get("dtype") or "")
        if dtype in ("video", "image") or k.startswith("observation.images."):
            camera_keys.append(k)

    data_path_tpl = str(
        info.get("data_path") or "data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet"
    )
    video_path_tpl = str(
        info.get("video_path")
        or "videos/chunk-{episode_chunk:03d}/{video_key}/episode_{episode_index:06d}.mp4"
    )
    chunks_size = int(info.get("chunks_size") or 1000)
    is_v3 = "{file_index" in data_path_tpl or codebase_version.startswith("v3")

    return {
        "codebase_version": codebase_version,
        "is_v3": is_v3,
        "fps": fps,
        "robot_type": robot_type,
        "urdf_key": urdf_key,
        "joint_names": joint_names,
        "dof": dof,
        "camera_keys": camera_keys[:4],
        "data_path_tpl": data_path_tpl,
        "video_path_tpl": video_path_tpl,
        "chunks_size": chunks_size,
    }


def transcode_short_gop(
    input_mp4: Path,
    output_mp4: Path,
    *,
    start_sec: float | None = None,
    duration_sec: float | None = None,
) -> bool:
    """Slices (optional) and transcodes any codec (AV1/H.264) to browser-safe short-GOP MP4."""
    if shutil.which("ffmpeg") is None:
        return False
    cmd = ["ffmpeg", "-y", "-loglevel", "error"]
    if start_sec is not None and start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(["-i", str(input_mp4)])
    if duration_sec is not None and duration_sec > 0:
        cmd.extend(["-t", f"{duration_sec:.3f}"])
    cmd.extend(
        [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "15",
            "-keyint_min",
            "15",
            "-sc_threshold",
            "0",
            "-movflags",
            "+faststart",
            str(output_mp4),
        ]
    )
    subprocess.run(cmd, check=True, timeout=120)
    return True


def split_v3_parquet_episodes(
    packed_parquet_bytes: bytes,
    count: int,
    fps: float,
) -> list[tuple[int, bytes, float, float]]:
    """Splits a LeRobot v3 packed Parquet into [(ep_idx, pq_bytes, video_start_sec, duration_sec)]."""
    table = pq.read_table(BytesIO(packed_parquet_bytes))
    if "episode_index" not in table.column_names:
        dur = max(table.num_rows / max(fps, 1.0), 0.1)
        return [(0, packed_parquet_bytes, 0.0, dur)]

    ep_col = table["episode_index"].to_pylist()
    unique_eps: list[int] = []
    seen: set[int] = set()
    for val in ep_col:
        iv = int(val)
        if iv not in seen:
            seen.add(iv)
            unique_eps.append(iv)

    results: list[tuple[int, bytes, float, float]] = []
    cursor_sec = 0.0
    for ep_idx in unique_eps[:count]:
        mask = pc.equal(table["episode_index"], pa.scalar(ep_idx, type=table["episode_index"].type))
        sub = table.filter(mask)
        if sub.num_rows == 0:
            continue
        if "timestamp" in sub.column_names:
            ts_list = [float(x) for x in sub["timestamp"].to_pylist()]
            t0 = ts_list[0]
            rel_ts = [round(t - t0, 6) for t in ts_list]
            dur = max(rel_ts[-1] - rel_ts[0], sub.num_rows / max(fps, 1.0))
            col_idx = sub.schema.get_field_index("timestamp")
            sub = sub.set_column(col_idx, "timestamp", pa.array(rel_ts, type=pa.float32()))
        else:
            dur = max(sub.num_rows / max(fps, 1.0), 0.1)

        buf = BytesIO()
        pq.write_table(sub, buf, compression="snappy")
        results.append((ep_idx, buf.getvalue(), cursor_sec, dur))
        cursor_sec += sub.num_rows / max(fps, 1.0)
    return results


async def _fetch_first_reachable(
    client: httpx.AsyncClient,
    endpoints: list[str],
    repo: str,
    rel_path: str,
) -> tuple[bytes | None, str]:
    for ep in endpoints:
        url = f"{ep.rstrip('/')}/datasets/{repo}/resolve/main/{rel_path.lstrip('/')}"
        try:
            r = await client.get(url)
            if r.status_code == 200:
                return r.content, ep
        except httpx.HTTPError:
            continue
    return None, endpoints[0]


async def list_hf_presets(db: AsyncSession, actor: User) -> list[dict[str, Any]]:
    primary_org = await quota_service.resolve_user_primary_org(db, actor)
    rows = (
        await db.execute(
            select(Episode.dataset_name, func.count(Episode.id))
            .where(Episode.org_id == primary_org.id)
            .group_by(Episode.dataset_name)
        )
    ).all()
    counts = {str(ds): int(cnt) for ds, cnt in rows}
    return [
        {
            "repo": p.repo,
            "title": p.title,
            "description": p.description,
            "robot_type": p.robot_type,
            "dof": p.dof,
            "fps": p.fps,
            "default_count": p.default_count,
            "imported_count": counts.get(p.repo, 0),
        }
        for p in HF_DATASET_PRESETS
    ]


async def import_hf_dataset(
    db: AsyncSession,
    actor: User,
    repo: str,
    count: int = 2,
    *,
    robot_type_override: str | None = None,
    fps_override: float | None = None,
    hf_endpoint: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    enforce_quota: bool = True,
) -> dict[str, Any]:
    clean_repo = repo.strip()
    if not HF_REPO_PATTERN.match(clean_repo):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="仓库名格式无效，请输入形如 lerobot/aloha_sim_insertion_human 的 HuggingFace 数据集标识",
        )

    clamped_count = max(1, min(int(count), 5))
    storage_client.ensure_bucket()
    primary_org = await quota_service.resolve_user_primary_org(db, actor)
    if enforce_quota:
        await quota_service.enforce_storage_quota(
            db, actor, incoming_bytes=clamped_count * 2 * 1024 * 1024
        )

    endpoints: list[str] = []
    if hf_endpoint:
        endpoints.append(hf_endpoint)
    env_ep = os.environ.get("HF_ENDPOINT", "").strip()
    if env_ep and env_ep not in endpoints:
        endpoints.append(env_ep)
    for ep in DEFAULT_HF_ENDPOINTS:
        if ep not in endpoints:
            endpoints.append(ep)

    imported_codes: list[str] = []
    skipped_codes: list[str] = []
    episode_ids: list[str] = []

    async with httpx.AsyncClient(
        follow_redirects=True,
        timeout=90.0,
        transport=transport,
        trust_env=False,
    ) as client:
        info_bytes, active_ep = await _fetch_first_reachable(
            client, endpoints, clean_repo, "meta/info.json"
        )
        if info_bytes:
            info = json.loads(info_bytes.decode("utf-8"))
            endpoints = [active_ep] + [e for e in endpoints if e != active_ep]
        else:
            info = {}
        meta = parse_lerobot_meta(info, clean_repo)

        task_title = clean_repo
        tasks_bytes, _ = await _fetch_first_reachable(
            client, endpoints, clean_repo, "meta/tasks.jsonl"
        )
        if tasks_bytes:
            lines = tasks_bytes.decode("utf-8", errors="ignore").splitlines()
            if lines and lines[0].strip():
                try:
                    task_obj = json.loads(lines[0])
                    if task_obj.get("task"):
                        task_title = str(task_obj["task"])
                except json.JSONDecodeError:
                    pass

        fps = fps_override or meta["fps"]
        robot_type = robot_type_override or meta["robot_type"]
        repo_short = clean_repo.split("/")[-1].replace("_", "-")[:16].upper()
        cam_candidates = meta["camera_keys"] or ["observation.images.top"]

        async def _resolve_code_or_existing(ep_idx: int) -> tuple[str, Episode | None]:
            base_code = f"HF-{repo_short}-{ep_idx:03d}"
            existing = (
                await db.execute(select(Episode).where(Episode.episode_code == base_code))
            ).scalar_one_or_none()
            if existing is None:
                return base_code, None
            if existing.org_id == primary_org.id:
                return base_code, existing
            # Another tenant owns base_code; namespace cleanly for this org
            scoped_code = f"HF-{repo_short}-{ep_idx:03d}-{primary_org.id[:4].upper()}"
            scoped_existing = (
                await db.execute(select(Episode).where(Episode.episode_code == scoped_code))
            ).scalar_one_or_none()
            return scoped_code, scoped_existing

        if meta["is_v3"]:
            pq_rel = meta["data_path_tpl"].format(chunk_index=0, file_index=0)
            packed_pq, _ = await _fetch_first_reachable(client, endpoints, clean_repo, pq_rel)
            if not packed_pq:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"无法从 HuggingFace 拉取 {clean_repo}/{pq_rel}",
                )
            sliced = split_v3_parquet_episodes(packed_pq, count=clamped_count, fps=fps)

            with tempfile.TemporaryDirectory() as tmpdir:
                packed_videos: dict[str, Path] = {}
                for cam_key in cam_candidates:
                    short_cam = cam_key.split(".")[-1]
                    vid_rel = meta["video_path_tpl"].format(
                        video_key=cam_key, chunk_index=0, file_index=0
                    )
                    vbytes, _ = await _fetch_first_reachable(client, endpoints, clean_repo, vid_rel)
                    if vbytes:
                        vp = Path(tmpdir) / f"packed_{short_cam}.mp4"
                        vp.write_bytes(vbytes)
                        packed_videos[short_cam] = vp

                for ep_idx, ep_pq_bytes, v_start, v_dur in sliced:
                    ep_code, existing = await _resolve_code_or_existing(ep_idx)
                    if existing is not None:
                        skipped_codes.append(existing.episode_code)
                        episode_ids.append(existing.id)
                        continue

                    parquet_key = f"episodes/{ep_code}/episode.parquet"
                    storage_client.put_bytes(
                        parquet_key, ep_pq_bytes, content_type="application/octet-stream"
                    )
                    video_keys: dict[str, str] = {}
                    for short_cam, packed_path in packed_videos.items():
                        out_mp4 = Path(tmpdir) / f"{ep_code}_{short_cam}.mp4"
                        if transcode_short_gop(
                            packed_path, out_mp4, start_sec=v_start, duration_sec=v_dur
                        ):
                            vkey = f"episodes/{ep_code}/{short_cam}.mp4"
                            storage_client.put_file(vkey, out_mp4, content_type="video/mp4")
                            video_keys[short_cam] = vkey

                    req = EpisodeIngestRequest(
                        episode_code=ep_code,
                        dataset_name=clean_repo,
                        robot_type=robot_type,
                        task_name=f"[HF 真实公开数据集] {task_title} (#{ep_idx + 1})",
                        fps=fps,
                        parquet_key=parquet_key,
                        video_keys=video_keys,
                        urdf_key=meta["urdf_key"],
                        joint_names=meta["joint_names"],
                        metadata_json={
                            "source": "huggingface_lerobot",
                            "codebase_version": meta["codebase_version"],
                            "repo": clean_repo,
                            "endpoint": active_ep,
                            "cameras": list(video_keys.keys()),
                        },
                        run_precheck=True,
                    )
                    ep = await ingest_episode(db, req, actor, org_id=primary_org.id)
                    await index_episode_frames(db, ep)
                    imported_codes.append(ep.episode_code)
                    episode_ids.append(ep.id)
        else:
            for i in range(clamped_count):
                ep_code, existing = await _resolve_code_or_existing(i)
                if existing is not None:
                    skipped_codes.append(existing.episode_code)
                    episode_ids.append(existing.id)
                    continue

                chunk_idx = i // max(meta["chunks_size"], 1)
                pq_rel = meta["data_path_tpl"].format(episode_chunk=chunk_idx, episode_index=i)
                pq_bytes, _ = await _fetch_first_reachable(client, endpoints, clean_repo, pq_rel)
                if not pq_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"无法从 HuggingFace 拉取 {clean_repo}/{pq_rel}",
                    )

                parquet_key = f"episodes/{ep_code}/episode.parquet"
                storage_client.put_bytes(
                    parquet_key, pq_bytes, content_type="application/octet-stream"
                )

                video_keys = {}
                for cam_key in cam_candidates:
                    short_cam = cam_key.split(".")[-1]
                    vid_rel = meta["video_path_tpl"].format(
                        episode_chunk=chunk_idx, video_key=cam_key, episode_index=i
                    )
                    vid_bytes, _ = await _fetch_first_reachable(
                        client, endpoints, clean_repo, vid_rel
                    )
                    if vid_bytes:
                        with tempfile.TemporaryDirectory() as tmpdir:
                            raw_mp4 = Path(tmpdir) / "raw.mp4"
                            opt_mp4 = Path(tmpdir) / "faststart.mp4"
                            raw_mp4.write_bytes(vid_bytes)
                            final_path = (
                                opt_mp4 if transcode_short_gop(raw_mp4, opt_mp4) else raw_mp4
                            )
                            vkey = f"episodes/{ep_code}/{short_cam}.mp4"
                            storage_client.put_file(vkey, final_path, content_type="video/mp4")
                            video_keys[short_cam] = vkey

                req = EpisodeIngestRequest(
                    episode_code=ep_code,
                    dataset_name=clean_repo,
                    robot_type=robot_type,
                    task_name=f"[HF 真实公开数据集] {task_title} (#{i + 1})",
                    fps=fps,
                    parquet_key=parquet_key,
                    video_keys=video_keys,
                    urdf_key=meta["urdf_key"],
                    joint_names=meta["joint_names"],
                    metadata_json={
                        "source": "huggingface_lerobot",
                        "codebase_version": meta["codebase_version"],
                        "repo": clean_repo,
                        "endpoint": active_ep,
                        "cameras": list(video_keys.keys()),
                    },
                    run_precheck=True,
                )
                ep = await ingest_episode(db, req, actor, org_id=primary_org.id)
                await index_episode_frames(db, ep)
                imported_codes.append(ep.episode_code)
                episode_ids.append(ep.id)

    return {
        "repo": clean_repo,
        "codebase_version": meta["codebase_version"],
        "robot_type": robot_type,
        "imported_codes": imported_codes,
        "skipped_codes": skipped_codes,
        "episode_ids": episode_ids,
        "primary_episode_id": episode_ids[0] if episode_ids else None,
    }
