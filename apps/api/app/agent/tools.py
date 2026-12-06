from __future__ import annotations

import re
import time
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.episode import QAStatus
from app.schemas.vision import FrameSearchRequest
from app.services import episode_service, qa_service, vision_service

TOOLS_SCHEMA: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "query_episodes",
            "description": "按机器人型号、任务名称、质检状态或自动预检异常指标检索平台中的 Episode 列表。",
            "parameters": {
                "type": "object",
                "properties": {
                    "filter": {
                        "type": "object",
                        "description": "多维结构化筛选条件",
                        "properties": {
                            "robot_type": {"type": "string"},
                            "task_name": {"type": "string"},
                            "qa_status": {
                                "type": "string",
                                "enum": ["pending", "in_review", "approved", "rejected"],
                            },
                            "has_anomalies": {"type": "boolean"},
                            "min_drop_frames": {"type": "integer", "minimum": 0},
                            "min_tracking_rmse": {"type": "number", "minimum": 0},
                            "sort_by": {
                                "type": "string",
                                "enum": [
                                    "created_at_desc",
                                    "drop_frame_count_desc",
                                    "tracking_rmse_desc",
                                    "duration_desc",
                                ],
                                "default": "drop_frame_count_desc",
                            },
                            "limit": {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": 20,
                                "default": 5,
                            },
                        },
                        "additionalProperties": False,
                    }
                },
                "required": ["filter"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "analyze_episode_qa",
            "description": "获取指定 Episode 的详细自动预检报告、异常时间点列表（掉帧/速度突变/跟踪误差）、关节误差排名及已有人工质检标注。",
            "parameters": {
                "type": "object",
                "properties": {
                    "episode_id": {
                        "type": "string",
                        "description": "Episode UUID 或 episode_code（例如 EP-2026-0001）",
                    }
                },
                "required": ["episode_id"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "seek_viewport",
            "description": "控制前端 3D 视口、多视角相机与关节曲线游标精确跳转到指定时间戳，并高亮指定异常关节。",
            "parameters": {
                "type": "object",
                "properties": {
                    "timestamp": {
                        "type": "number",
                        "minimum": 0,
                        "description": "目标时间戳（秒），需在 Episode 时长范围内",
                    },
                    "highlight_joint": {
                        "type": ["string", "null"],
                        "description": "需要高亮的关节名称（如 panda_joint3），全局异常可为 null",
                    },
                    "episode_id": {
                        "type": ["string", "null"],
                        "description": "可选目标 Episode UUID 或编号；省略时操作当前打开的 Episode",
                    },
                    "pause": {
                        "type": "boolean",
                        "default": True,
                        "description": "跳转后是否自动暂停播放",
                    },
                    "zoom_window_sec": {
                        "type": "number",
                        "minimum": 0.5,
                        "maximum": 15.0,
                        "default": 3.0,
                    },
                    "reason": {
                        "type": "string",
                        "description": "简短说明跳转原因，显示在 3D 视口提示条",
                    },
                },
                "required": ["timestamp"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_visual_frames",
            "description": "基于多模态视觉与运动学向量索引，通过自然语言查询检索匹配的轨迹关键帧（如「夹爪滑脱」「抽屉滞后」「速度突变碰撞」）。",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "自然语言检索描述（中文或英文）",
                    },
                    "top_k": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 10,
                        "default": 5,
                    },
                    "episode_id": {
                        "type": ["string", "null"],
                        "description": "可选：限定检索特定 Episode",
                    },
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
]


class EpisodeFilterModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    robot_type: str | None = None
    task_name: str | None = None
    qa_status: QAStatus | None = None
    has_anomalies: bool | None = None
    min_drop_frames: int | None = Field(default=None, ge=0)
    min_tracking_rmse: float | None = Field(default=None, ge=0.0)
    sort_by: Literal[
        "created_at_desc",
        "drop_frame_count_desc",
        "tracking_rmse_desc",
        "duration_desc",
    ] = "drop_frame_count_desc"
    limit: int = Field(default=5, ge=1, le=20)


class QueryEpisodesArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filter: EpisodeFilterModel = Field(default_factory=EpisodeFilterModel)


class AnalyzeEpisodeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    episode_id: str = Field(..., min_length=1, max_length=128)


class SeekViewportArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    timestamp: float
    highlight_joint: str | None = None
    episode_id: str | None = None
    pause: bool = True
    zoom_window_sec: float = Field(default=3.0, ge=0.5, le=15.0)
    reason: str = Field(default="", max_length=300)


@dataclass(slots=True)
class ToolExecutionOutcome:
    ok: bool
    result_data: dict[str, Any]
    summary: str
    latency_ms: int
    client_action: dict[str, Any] | None = None
    error: str | None = None


def normalize_joint_name(raw_joint: str | None, valid_joints: list[str]) -> str | None:
    """Grounds LLM-emitted joint names strictly against the episode's real URDF joint list."""
    if not raw_joint or not valid_joints:
        return None
    cleaned = raw_joint.strip()
    if not cleaned:
        return None

    # 1. Exact match
    if cleaned in valid_joints:
        return cleaned

    # 2. Case-insensitive exact match
    lower = cleaned.lower()
    for j in valid_joints:
        if j.lower() == lower:
            return j

    # 3. Shorthand like "J3", "j3", "joint3", "joint_3" -> "panda_joint3"
    m = re.match(r"^(?:j|joint[_-]?)(\d+)$", lower)
    if m:
        idx_num = m.group(1)
        for j in valid_joints:
            if j.lower().endswith(f"joint{idx_num}") or j.lower().endswith(f"joint_{idx_num}"):
                return j

    # 4. Gripper / finger shorthand
    if any(k in lower for k in ("grip", "finger", "夹爪")):
        for j in valid_joints:
            if "finger" in j.lower() or "grip" in j.lower():
                return j

    # 5. Substring match when unique
    matches = [j for j in valid_joints if lower in j.lower()]
    if len(matches) == 1:
        return matches[0]

    return None


async def execute_tool(
    db: AsyncSession,
    tool_name: str,
    raw_args: dict[str, Any],
    *,
    active_episode_id: str | None = None,
) -> ToolExecutionOutcome:
    t0 = time.perf_counter()

    def elapsed_ms() -> int:
        return max(int((time.perf_counter() - t0) * 1000), 1)

    try:
        if tool_name == "query_episodes":
            parsed = QueryEpisodesArgs.model_validate(raw_args)
            f = parsed.filter
            rows, total = await episode_service.query_episodes(
                db,
                robot_type=f.robot_type,
                qa_status=f.qa_status,
                has_anomalies=f.has_anomalies,
                min_drop_frames=f.min_drop_frames,
                min_tracking_rmse=f.min_tracking_rmse,
                q=f.task_name,
                sort_by=f.sort_by,
                page=1,
                page_size=f.limit,
            )
            items = [
                {
                    "id": ep.id,
                    "episode_code": ep.episode_code,
                    "task_name": ep.task_name,
                    "robot_type": ep.robot_type,
                    "qa_status": ep.qa_status.value,
                    "duration_sec": ep.duration_sec,
                    "fps": ep.fps,
                    "drop_frame_count": ep.drop_frame_count,
                    "velocity_spike_count": ep.velocity_spike_count,
                    "tracking_rmse": ep.tracking_rmse,
                }
                for ep in rows
            ]
            return ToolExecutionOutcome(
                ok=True,
                result_data={"total_matched": total, "returned": len(items), "episodes": items},
                summary=f"检索命中 {total} 条，返回前 {len(items)} 条轨迹",
                latency_ms=elapsed_ms(),
            )

        if tool_name == "analyze_episode_qa":
            parsed = AnalyzeEpisodeArgs.model_validate(raw_args)
            target_id = parsed.episode_id or active_episode_id
            if not target_id:
                return ToolExecutionOutcome(
                    ok=False,
                    result_data={"error": "未指定 episode_id"},
                    summary="未指定目标 Episode",
                    latency_ms=elapsed_ms(),
                    error="missing_episode_id",
                )

            ep = await episode_service.get_episode_by_id_or_code(db, target_id)
            if ep is None:
                return ToolExecutionOutcome(
                    ok=False,
                    result_data={"error": f"找不到 Episode: {target_id}"},
                    summary=f"未找到 Episode {target_id}",
                    latency_ms=elapsed_ms(),
                    error="episode_not_found",
                )

            annotations = await qa_service.list_annotations(db, ep.id)
            severity_rank = {"critical": 0, "warning": 1, "info": 2}
            sorted_anns = sorted(
                annotations,
                key=lambda a: (severity_rank.get(a.severity.value, 3), -(a.metric_value or 0.0)),
            )
            top_anomalies = [
                {
                    "id": a.id,
                    "start_time_sec": round(a.start_time_sec, 3),
                    "end_time_sec": round(a.end_time_sec, 3),
                    "frame_index": a.frame_index,
                    "category": a.category.value,
                    "severity": a.severity.value,
                    "joint_name": a.joint_name,
                    "metric_value": a.metric_value,
                    "source": a.source.value,
                    "is_resolved": a.is_resolved,
                    "comment": a.comment,
                }
                for a in sorted_anns[:15]
            ]

            per_joint_rmse = ep.precheck_summary.get("perJointRmse", {})
            worst_joints = sorted(
                per_joint_rmse.items(),
                key=lambda kv: float(kv[1]),
                reverse=True,
            )[:5]

            return ToolExecutionOutcome(
                ok=True,
                result_data={
                    "episode_id": ep.id,
                    "episode_code": ep.episode_code,
                    "task_name": ep.task_name,
                    "qa_status": ep.qa_status.value,
                    "fps": ep.fps,
                    "num_frames": ep.num_frames,
                    "duration_sec": ep.duration_sec,
                    "joint_names": ep.joint_names,
                    "drop_frame_count": ep.drop_frame_count,
                    "velocity_spike_count": ep.velocity_spike_count,
                    "tracking_rmse": ep.tracking_rmse,
                    "worst_joints_by_rmse": [
                        {"joint_name": k, "rmse_rad": v} for k, v in worst_joints
                    ],
                    "total_annotations": len(annotations),
                    "top_anomalies": top_anomalies,
                },
                summary=f"{ep.episode_code}：掉帧 {ep.drop_frame_count}、速度突变 {ep.velocity_spike_count}、共 {len(annotations)} 条标注",
                latency_ms=elapsed_ms(),
            )

        if tool_name == "seek_viewport":
            parsed = SeekViewportArgs.model_validate(raw_args)
            target_id = parsed.episode_id or active_episode_id
            ep = (
                await episode_service.get_episode_by_id_or_code(db, target_id)
                if target_id
                else None
            )

            max_dur = ep.duration_sec if ep else 600.0
            clamped_ts = round(min(max(parsed.timestamp, 0.0), max(max_dur, 0.0)), 3)
            was_clamped = abs(clamped_ts - parsed.timestamp) > 1e-3

            valid_joints = ep.joint_names if ep else []
            grounded_joint = normalize_joint_name(parsed.highlight_joint, valid_joints)
            joint_rejected = bool(parsed.highlight_joint) and grounded_joint is None

            reason = parsed.reason.strip() or (
                f"EpiCopilot 定位至 {clamped_ts:.2f}s"
                + (f"（高亮 {grounded_joint}）" if grounded_joint else "")
            )

            client_action = {
                "action": "seek_viewport",
                "payload": {
                    "episode_id": ep.id if ep else target_id,
                    "episode_code": ep.episode_code if ep else None,
                    "timestamp": clamped_ts,
                    "highlight_joint": grounded_joint,
                    "pause": parsed.pause,
                    "zoom_window_sec": parsed.zoom_window_sec,
                    "reason": reason,
                },
            }
            return ToolExecutionOutcome(
                ok=True,
                result_data={
                    "dispatched": True,
                    "episode_id": ep.id if ep else target_id,
                    "timestamp": clamped_ts,
                    "clamped": was_clamped,
                    "highlight_joint": grounded_joint,
                    "joint_rejected": joint_rejected,
                    "pause": parsed.pause,
                },
                summary=f"已下发视口跳转 {clamped_ts:.2f}s"
                + (f" · 高亮 {grounded_joint}" if grounded_joint else ""),
                latency_ms=elapsed_ms(),
                client_action=client_action,
            )

        if tool_name == "search_visual_frames":
            query = str(raw_args.get("query", "")).strip()
            top_k = max(1, min(int(raw_args.get("top_k", 5)), 10))
            ep_filter = raw_args.get("episode_id")
            if ep_filter:
                ep_obj = await episode_service.get_episode_by_id_or_code(db, str(ep_filter))
                ep_filter = ep_obj.id if ep_obj else None
            res = await vision_service.search_frames(
                db,
                FrameSearchRequest(query=query or "异常", top_k=top_k, episode_id=ep_filter),
            )
            return ToolExecutionOutcome(
                ok=True,
                result_data={
                    "query": res.query,
                    "total_indexed_frames": res.total_indexed_frames,
                    "hits": [h.model_dump() for h in res.hits],
                },
                summary=f"语义搜帧命中 {len(res.hits)} 帧（检索库 {res.total_indexed_frames} 帧，耗时 {res.latency_ms}ms）",
                latency_ms=elapsed_ms(),
            )

        return ToolExecutionOutcome(
            ok=False,
            result_data={"error": f"未知工具: {tool_name}"},
            summary=f"拒绝未注册工具 {tool_name}",
            latency_ms=elapsed_ms(),
            error="unknown_tool",
        )
    except ValidationError as exc:
        return ToolExecutionOutcome(
            ok=False,
            result_data={"error": "工具参数校验失败", "details": exc.errors()},
            summary=f"{tool_name} 参数校验失败",
            latency_ms=elapsed_ms(),
            error="validation_error",
        )
    except Exception as exc:
        return ToolExecutionOutcome(
            ok=False,
            result_data={"error": str(exc)},
            summary=f"{tool_name} 执行异常",
            latency_ms=elapsed_ms(),
            error=str(exc),
        )
