from __future__ import annotations

import math
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.agent_trace import AgentTrace, TraceStatus
from app.models.user import User, UserRole
from app.schemas.agent import AgentMetricsSummary, ToolMetricItem


@dataclass
class TraceRecorder:
    user_id: str
    user_prompt: str
    session_id: str
    episode_id: str | None = None
    provider: str = "deepseek"
    model_name: str = "deepseek-chat"
    trace_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    started_at: float = field(default_factory=time.perf_counter)

    assistant_reply: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    client_actions: list[dict[str, Any]] = field(default_factory=list)
    llm_latency_ms: int = 0
    tool_latency_ms: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    status: TraceStatus = TraceStatus.SUCCESS
    error_message: str | None = None

    def record_tool(
        self,
        *,
        name: str,
        args: dict[str, Any],
        result_summary: str,
        latency_ms: int,
        ok: bool,
        error: str | None = None,
    ) -> None:
        self.tool_latency_ms += latency_ms
        self.tool_calls.append(
            {
                "name": name,
                "args": args,
                "result_summary": result_summary,
                "latency_ms": latency_ms,
                "ok": ok,
                "error": error,
            }
        )

    def record_action(self, action_obj: dict[str, Any]) -> None:
        self.client_actions.append(action_obj)

    def add_usage(self, prompt_tokens: int, completion_tokens: int) -> None:
        self.prompt_tokens += max(prompt_tokens, 0)
        self.completion_tokens += max(completion_tokens, 0)
        self.total_tokens = self.prompt_tokens + self.completion_tokens

    @property
    def total_latency_ms(self) -> int:
        return max(int((time.perf_counter() - self.started_at) * 1000), 1)

    async def persist(self, db: AsyncSession) -> AgentTrace:
        row = AgentTrace(
            id=self.trace_id,
            session_id=self.session_id,
            user_id=self.user_id,
            episode_id=self.episode_id,
            user_prompt=self.user_prompt,
            assistant_reply=self.assistant_reply,
            provider=self.provider,
            model_name=self.model_name,
            tool_calls=self.tool_calls,
            client_actions=self.client_actions,
            total_latency_ms=self.total_latency_ms,
            llm_latency_ms=self.llm_latency_ms,
            tool_latency_ms=self.tool_latency_ms,
            prompt_tokens=self.prompt_tokens,
            completion_tokens=self.completion_tokens,
            total_tokens=self.total_tokens,
            status=self.status,
            error_message=self.error_message,
        )
        db.add(row)
        await db.commit()
        await db.refresh(row)
        return row


def _percentile(sorted_vals: list[int], pct: float) -> int:
    if not sorted_vals:
        return 0
    k = (len(sorted_vals) - 1) * pct
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return int(sorted_vals[int(k)])
    return int(round(sorted_vals[f] * (c - k) + sorted_vals[c] * (k - f)))


async def list_traces(
    db: AsyncSession,
    *,
    viewer: User,
    status_filter: TraceStatus | None = None,
    feedback_score: int | None = None,
    episode_id: str | None = None,
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[AgentTrace], int]:
    stmt = select(AgentTrace)
    count_stmt = select(func.count(AgentTrace.id))

    if viewer.role != UserRole.ADMIN:
        stmt = stmt.where(AgentTrace.user_id == viewer.id)
        count_stmt = count_stmt.where(AgentTrace.user_id == viewer.id)

    if status_filter is not None:
        stmt = stmt.where(AgentTrace.status == status_filter)
        count_stmt = count_stmt.where(AgentTrace.status == status_filter)
    if feedback_score is not None:
        stmt = stmt.where(AgentTrace.feedback_score == feedback_score)
        count_stmt = count_stmt.where(AgentTrace.feedback_score == feedback_score)
    if episode_id:
        stmt = stmt.where(AgentTrace.episode_id == episode_id)
        count_stmt = count_stmt.where(AgentTrace.episode_id == episode_id)

    total = int((await db.execute(count_stmt)).scalar_one())
    offset = (max(page, 1) - 1) * page_size
    rows = list(
        (
            await db.execute(
                stmt.order_by(AgentTrace.created_at.desc()).offset(offset).limit(page_size)
            )
        )
        .scalars()
        .all()
    )
    return rows, total


async def compute_metrics_summary(db: AsyncSession, viewer: User) -> AgentMetricsSummary:
    stmt = select(AgentTrace)
    if viewer.role != UserRole.ADMIN:
        stmt = stmt.where(AgentTrace.user_id == viewer.id)
    rows = list((await db.execute(stmt)).scalars().all())

    if not rows:
        return AgentMetricsSummary(
            total_traces=0,
            success_count=0,
            fallback_count=0,
            timeout_count=0,
            error_count=0,
            p50_latency_ms=0,
            p95_latency_ms=0,
            avg_llm_latency_ms=0.0,
            avg_tool_latency_ms=0.0,
            total_prompt_tokens=0,
            total_completion_tokens=0,
            total_tokens=0,
            thumbs_up=0,
            thumbs_down=0,
            satisfaction_rate=None,
            tool_distribution=[],
        )

    latencies = sorted(r.total_latency_ms for r in rows)
    success_count = sum(1 for r in rows if r.status == TraceStatus.SUCCESS)
    fallback_count = sum(1 for r in rows if r.status == TraceStatus.FALLBACK)
    timeout_count = sum(1 for r in rows if r.status == TraceStatus.TIMEOUT)
    error_count = sum(1 for r in rows if r.status == TraceStatus.ERROR)

    thumbs_up = sum(1 for r in rows if r.feedback_score == 1)
    thumbs_down = sum(1 for r in rows if r.feedback_score == -1)
    rated_total = thumbs_up + thumbs_down
    satisfaction_rate = round(thumbs_up / rated_total, 3) if rated_total > 0 else None

    tool_agg: dict[str, dict[str, int]] = {}
    for r in rows:
        for tc in r.tool_calls or []:
            name = str(tc.get("name", "unknown"))
            bucket = tool_agg.setdefault(name, {"count": 0, "latency": 0, "errors": 0})
            bucket["count"] += 1
            bucket["latency"] += int(tc.get("latency_ms", 0))
            if not tc.get("ok", True):
                bucket["errors"] += 1

    tool_dist = [
        ToolMetricItem(
            name=name,
            count=data["count"],
            avg_latency_ms=round(data["latency"] / max(data["count"], 1), 1),
            error_count=data["errors"],
        )
        for name, data in sorted(tool_agg.items(), key=lambda kv: kv[1]["count"], reverse=True)
    ]

    return AgentMetricsSummary(
        total_traces=len(rows),
        success_count=success_count,
        fallback_count=fallback_count,
        timeout_count=timeout_count,
        error_count=error_count,
        p50_latency_ms=_percentile(latencies, 0.50),
        p95_latency_ms=_percentile(latencies, 0.95),
        avg_llm_latency_ms=round(sum(r.llm_latency_ms for r in rows) / len(rows), 1),
        avg_tool_latency_ms=round(sum(r.tool_latency_ms for r in rows) / len(rows), 1),
        total_prompt_tokens=sum(r.prompt_tokens for r in rows),
        total_completion_tokens=sum(r.completion_tokens for r in rows),
        total_tokens=sum(r.total_tokens for r in rows),
        thumbs_up=thumbs_up,
        thumbs_down=thumbs_down,
        satisfaction_rate=satisfaction_rate,
        tool_distribution=tool_dist,
    )
