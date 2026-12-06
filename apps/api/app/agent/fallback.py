"""Deterministic rule-based fallback engine for EpiCopilot.

Activated automatically when LLM_API_KEY is unconfigured or an external LLM call times out/fails.
Executes the exact same grounded tools (`query_episodes`, `analyze_episode_qa`, `seek_viewport`)
and emits identical SSE events so the full 3D viewport linkage & observability pipeline works offline.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.tools import execute_tool
from app.agent.tracer import TraceRecorder
from app.models.agent_trace import TraceStatus


async def run_deterministic_fallback(
    db: AsyncSession,
    *,
    user_prompt: str,
    active_episode_id: str | None,
    recorder: TraceRecorder,
    fallback_reason: str | None = None,
) -> AsyncIterator[tuple[str, dict[str, Any]]]:
    recorder.provider = "fallback_rule"
    recorder.model_name = "deterministic-rule-v1"
    recorder.status = TraceStatus.FALLBACK
    if fallback_reason:
        recorder.error_message = fallback_reason

    text = user_prompt.strip()
    lower = text.lower()
    call_seq = 0

    def next_call_id() -> str:
        nonlocal call_seq
        call_seq += 1
        return f"fallback-call-{call_seq}"

    # Extract explicit episode code if user mentioned one (e.g. EP-2026-0001)
    code_match = re.search(r"(EP-\d{4}-\d{4})", text, re.IGNORECASE)
    target_episode = code_match.group(1).upper() if code_match else active_episode_id

    # Intent 1: Direct timestamp seek (e.g. "跳到 8.5s 看 J3" or "定位到 4.2 秒")
    ts_match = re.search(r"(\d+(?:\.\d+)?)\s*(?:s|秒)", lower)
    joint_match = re.search(r"(panda_joint\d+|panda_finger_joint1|joint[_-]?\d+|\bj[1-7]\b)", lower)

    reply_lines: list[str] = []
    if fallback_reason:
        reply_lines.append(f"*(外部大模型暂不可用，已自动切换至离线确定性规则引擎：{fallback_reason})*\n")

    if ts_match and any(k in lower for k in ("跳", "定位", "seek", "看", "转到")):
        ts_val = float(ts_match.group(1))
        joint_val = joint_match.group(1) if joint_match else None
        cid = next_call_id()
        args = {
            "timestamp": ts_val,
            "highlight_joint": joint_val,
            "episode_id": target_episode,
            "pause": True,
            "reason": f"按指令定位至 {ts_val:.2f}s",
        }
        yield ("tool_call_start", {"call_id": cid, "name": "seek_viewport", "args": args})
        out = await execute_tool(db, "seek_viewport", args, active_episode_id=active_episode_id)
        recorder.record_tool(
            name="seek_viewport",
            args=args,
            result_summary=out.summary,
            latency_ms=out.latency_ms,
            ok=out.ok,
            error=out.error,
        )
        yield (
            "tool_call_end",
            {
                "call_id": cid,
                "name": "seek_viewport",
                "ok": out.ok,
                "latency_ms": out.latency_ms,
                "summary": out.summary,
                "error": out.error,
            },
        )
        if out.client_action:
            recorder.record_action(out.client_action)
            yield (
                "client_action",
                {"trace_id": recorder.trace_id, **out.client_action},
            )
        p = out.result_data
        reply_lines.append(
            f"已为您将 3D 视口、多视角相机与关节曲线同步定位至 **{p['timestamp']:.2f}s**"
            + (f"，并高亮关节 **`{p['highlight_joint']}`**" if p.get("highlight_joint") else "")
            + "。"
        )
        if p.get("clamped"):
            reply_lines.append("（注：请求时间超出轨迹范围，已自动裁剪至合法边界。）")

    # Intent 2: Query / list / rank episodes
    elif any(k in lower for k in ("列出", "检索", "查询", "找", "哪些", "待复核", "待质检", "驳回", "通过", "排行", "query")):
        filter_obj: dict[str, Any] = {"limit": 5, "sort_by": "drop_frame_count_desc"}
        if any(k in lower for k in ("待复核", "待质检", "pending")):
            filter_obj["qa_status"] = "pending"
        elif any(k in lower for k in ("复核中", "in_review")):
            filter_obj["qa_status"] = "in_review"
        elif any(k in lower for k in ("已通过", "通过", "approved")):
            filter_obj["qa_status"] = "approved"
        elif any(k in lower for k in ("已驳回", "驳回", "rejected")):
            filter_obj["qa_status"] = "rejected"

        if any(k in lower for k in ("异常", "掉帧", "突变", "最严重")):
            filter_obj["has_anomalies"] = True
        if any(k in lower for k in ("误差", "rmse")):
            filter_obj["sort_by"] = "tracking_rmse_desc"

        lim_m = re.search(r"(\d+)\s*条", text)
        if lim_m:
            filter_obj["limit"] = min(max(int(lim_m.group(1)), 1), 20)

        cid = next_call_id()
        args = {"filter": filter_obj}
        yield ("tool_call_start", {"call_id": cid, "name": "query_episodes", "args": args})
        out = await execute_tool(db, "query_episodes", args, active_episode_id=active_episode_id)
        recorder.record_tool(
            name="query_episodes",
            args=args,
            result_summary=out.summary,
            latency_ms=out.latency_ms,
            ok=out.ok,
            error=out.error,
        )
        yield (
            "tool_call_end",
            {
                "call_id": cid,
                "name": "query_episodes",
                "ok": out.ok,
                "latency_ms": out.latency_ms,
                "summary": out.summary,
                "error": out.error,
            },
        )

        eps = out.result_data.get("episodes", [])
        if not eps:
            reply_lines.append("未检索到符合条件的 Episode，建议放宽状态或异常筛选条件。")
        else:
            reply_lines.append(f"共检索到 **{out.result_data['total_matched']}** 条轨迹，按风险排序如下：\n")
            for idx, ep in enumerate(eps, start=1):
                reply_lines.append(
                    f"{idx}. **`{ep['episode_code']}`**（{ep['qa_status']}）— {ep['task_name']}  \n"
                    f"   掉帧：`{ep['drop_frame_count']}` 次 ｜ 速度突变：`{ep['velocity_spike_count']}` 次 ｜ "
                    f"跟踪 RMSE：`{ep['tracking_rmse']:.4f} rad`"
                )

    # Intent 3: Analyze active/specified episode QA (+ auto-seek to top anomaly)
    else:
        if not target_episode:
            # Fallback to listing top anomalous episodes when none is focused
            cid = next_call_id()
            args = {"filter": {"has_anomalies": True, "limit": 3, "sort_by": "drop_frame_count_desc"}}
            yield ("tool_call_start", {"call_id": cid, "name": "query_episodes", "args": args})
            out = await execute_tool(db, "query_episodes", args, active_episode_id=active_episode_id)
            recorder.record_tool(
                name="query_episodes",
                args=args,
                result_summary=out.summary,
                latency_ms=out.latency_ms,
                ok=out.ok,
                error=out.error,
            )
            yield (
                "tool_call_end",
                {
                    "call_id": cid,
                    "name": "query_episodes",
                    "ok": out.ok,
                    "latency_ms": out.latency_ms,
                    "summary": out.summary,
                    "error": out.error,
                },
            )
            eps = out.result_data.get("episodes", [])
            if eps:
                target_episode = eps[0]["id"]

        if target_episode:
            cid1 = next_call_id()
            a_args = {"episode_id": target_episode}
            yield ("tool_call_start", {"call_id": cid1, "name": "analyze_episode_qa", "args": a_args})
            a_out = await execute_tool(
                db, "analyze_episode_qa", a_args, active_episode_id=active_episode_id
            )
            recorder.record_tool(
                name="analyze_episode_qa",
                args=a_args,
                result_summary=a_out.summary,
                latency_ms=a_out.latency_ms,
                ok=a_out.ok,
                error=a_out.error,
            )
            yield (
                "tool_call_end",
                {
                    "call_id": cid1,
                    "name": "analyze_episode_qa",
                    "ok": a_out.ok,
                    "latency_ms": a_out.latency_ms,
                    "summary": a_out.summary,
                    "error": a_out.error,
                },
            )

            if not a_out.ok:
                reply_lines.append(f"无法分析该轨迹：{a_out.result_data.get('error', '未知错误')}")
            else:
                d = a_out.result_data
                anomalies = d.get("top_anomalies", [])
                worst_joints = d.get("worst_joints_by_rmse", [])
                reply_lines.append(
                    f"### `{d['episode_code']}` 质检诊断报告\n"
                    f"- **基础信息**：{d['task_name']}（{d['num_frames']} 帧 · {d['fps']}Hz · {d['duration_sec']:.2f}s）\n"
                    f"- **核心指标**：掉帧 **{d['drop_frame_count']}** 次 ｜ 速度突变 **{d['velocity_spike_count']}** 次 ｜ "
                    f"全局跟踪 RMSE **`{d['tracking_rmse']:.4f} rad`**\n"
                )
                if worst_joints:
                    top_j_str = "、".join(
                        f"`{item['joint_name']}` ({item['rmse_rad']:.4f} rad)"
                        for item in worst_joints[:3]
                    )
                    reply_lines.append(f"- **跟踪误差最高关节**：{top_j_str}\n")

                if anomalies:
                    # Pick most relevant anomaly (prefer tracking_error if user asked about 误差, else top severe)
                    chosen = anomalies[0]
                    if any(k in lower for k in ("误差", "跟踪", "滞后", "rmse")):
                        err_match = next(
                            (a for a in anomalies if a["category"] == "tracking_error"), None
                        )
                        if err_match:
                            chosen = err_match
                    elif any(k in lower for k in ("掉帧", "丢帧", "卡顿")):
                        drop_match = next(
                            (a for a in anomalies if a["category"] == "frame_drop"), None
                        )
                        if drop_match:
                            chosen = drop_match
                    elif any(k in lower for k in ("突变", "速度", "抖动")):
                        spike_match = next(
                            (a for a in anomalies if a["category"] == "velocity_spike"), None
                        )
                        if spike_match:
                            chosen = spike_match

                    cid2 = next_call_id()
                    seek_args = {
                        "episode_id": d["episode_id"],
                        "timestamp": chosen["start_time_sec"],
                        "highlight_joint": chosen["joint_name"],
                        "pause": True,
                        "zoom_window_sec": 3.0,
                        "reason": chosen["comment"],
                    }
                    yield ("tool_call_start", {"call_id": cid2, "name": "seek_viewport", "args": seek_args})
                    s_out = await execute_tool(
                        db, "seek_viewport", seek_args, active_episode_id=active_episode_id
                    )
                    recorder.record_tool(
                        name="seek_viewport",
                        args=seek_args,
                        result_summary=s_out.summary,
                        latency_ms=s_out.latency_ms,
                        ok=s_out.ok,
                        error=s_out.error,
                    )
                    yield (
                        "tool_call_end",
                        {
                            "call_id": cid2,
                            "name": "seek_viewport",
                            "ok": s_out.ok,
                            "latency_ms": s_out.latency_ms,
                            "summary": s_out.summary,
                            "error": s_out.error,
                        },
                    )
                    if s_out.client_action:
                        recorder.record_action(s_out.client_action)
                        yield (
                            "client_action",
                            {"trace_id": recorder.trace_id, **s_out.client_action},
                        )

                    reply_lines.append(
                        f"- **已联动 3D 视口跳转**：定位至 **`{chosen['start_time_sec']:.2f}s`（第 {chosen['frame_index']} 帧）**，"
                        + (
                            f"并高亮异常关节 **`{chosen['joint_name']}`**。"
                            if chosen.get("joint_name")
                            else "请结合时间轴与多视角画面核验全局掉帧。"
                        )
                        + f"\n  > {chosen['comment']}"
                    )
                else:
                    reply_lines.append("- **结论**：该轨迹未检出自动预检异常，各项指标正常，建议审核通过。")
        else:
            reply_lines.append("当前库中暂无可分析的 Episode，请先入库数据。")

    full_text = "\n".join(reply_lines)
    recorder.assistant_reply = full_text

    # Stream response in small chunks so frontend renders smooth token streaming
    chunk_size = 24
    for i in range(0, len(full_text), chunk_size):
        yield ("token", {"delta": full_text[i : i + chunk_size]})
        await asyncio.sleep(0.008)
