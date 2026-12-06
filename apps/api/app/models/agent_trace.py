import enum
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Enum, ForeignKey, Index, Integer, SmallInteger, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, JSONVariant, utcnow, uuid_pk


class TraceStatus(enum.StrEnum):
    SUCCESS = "success"
    TIMEOUT = "timeout"
    FALLBACK = "fallback"
    ERROR = "error"


class AgentTrace(Base):
    __tablename__ = "agent_traces"
    __table_args__ = (
        Index("idx_agent_traces_created", "created_at"),
        Index("idx_agent_traces_user_session", "user_id", "session_id"),
    )

    id: Mapped[str] = uuid_pk()
    session_id: Mapped[str] = mapped_column(String(36), nullable=False)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    episode_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="SET NULL"), nullable=True
    )
    user_prompt: Mapped[str] = mapped_column(Text, nullable=False)
    assistant_reply: Mapped[str] = mapped_column(Text, default="", nullable=False)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    model_name: Mapped[str] = mapped_column(String(64), nullable=False)
    tool_calls: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONVariant, default=list, nullable=False
    )
    client_actions: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONVariant, default=list, nullable=False
    )
    total_latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    llm_latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tool_latency_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    prompt_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    completion_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_tokens: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    status: Mapped[TraceStatus] = mapped_column(
        Enum(TraceStatus, name="trace_status", values_callable=lambda x: [e.value for e in x]),
        default=TraceStatus.SUCCESS,
        nullable=False,
    )
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    feedback_score: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    feedback_comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
