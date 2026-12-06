from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent import tracer
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.agent_trace import AgentTrace, TraceStatus
from app.models.user import User, UserRole
from app.schemas.agent import (
    AgentMetricsSummary,
    AgentTraceListResponse,
    AgentTraceOut,
    TraceFeedbackRequest,
)

router = APIRouter(prefix="/agent", tags=["Agent Observability"])


@router.get("/traces", response_model=AgentTraceListResponse)
async def get_traces(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
    trace_status: TraceStatus | None = Query(default=None, alias="status"),
    feedback_score: int | None = Query(default=None),
    episode_id: str | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> AgentTraceListResponse:
    rows, total = await tracer.list_traces(
        db,
        viewer=current_user,
        status_filter=trace_status,
        feedback_score=feedback_score,
        episode_id=episode_id,
        page=page,
        page_size=page_size,
    )
    return AgentTraceListResponse(
        items=[AgentTraceOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/metrics/summary", response_model=AgentMetricsSummary)
async def get_metrics_summary(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> AgentMetricsSummary:
    return await tracer.compute_metrics_summary(db, current_user)


@router.get("/traces/{trace_id}", response_model=AgentTraceOut)
async def get_trace_detail(
    trace_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> AgentTraceOut:
    res = await db.execute(select(AgentTrace).where(AgentTrace.id == trace_id))
    row = res.scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trace 不存在")
    if current_user.role != UserRole.ADMIN and row.user_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权查看他人的 Trace")
    return AgentTraceOut.model_validate(row)


@router.post("/traces/{trace_id}/feedback", response_model=AgentTraceOut)
async def submit_trace_feedback(
    trace_id: str,
    body: TraceFeedbackRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> AgentTraceOut:
    res = await db.execute(select(AgentTrace).where(AgentTrace.id == trace_id))
    row = res.scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trace 不存在")
    if current_user.role != UserRole.ADMIN and row.user_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="无权评价他人的对话 Trace")

    row.feedback_score = body.feedback_score
    if body.feedback_comment is not None:
        row.feedback_comment = body.feedback_comment.strip()
    await db.commit()
    await db.refresh(row)
    return AgentTraceOut.model_validate(row)
