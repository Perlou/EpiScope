from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Enum, ForeignKey, Index, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, JSONVariant, utcnow, uuid_pk
from app.models.episode import QAStatus
from app.models.user import UserRole


class AuditLog(Base):
    __tablename__ = "audit_logs"
    __table_args__ = (Index("idx_audit_logs_episode_created", "episode_id", "created_at"),)

    id: Mapped[str] = uuid_pk()
    episode_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="CASCADE"), nullable=False
    )
    actor_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    actor_role: Mapped[UserRole] = mapped_column(
        Enum(UserRole, name="user_role", values_callable=lambda x: [e.value for e in x]),
        nullable=False,
    )
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    from_status: Mapped[QAStatus | None] = mapped_column(
        Enum(QAStatus, name="qa_status", values_callable=lambda x: [e.value for e in x]),
        nullable=True,
    )
    to_status: Mapped[QAStatus | None] = mapped_column(
        Enum(QAStatus, name="qa_status", values_callable=lambda x: [e.value for e in x]),
        nullable=True,
    )
    reason: Mapped[str] = mapped_column(Text, default="", nullable=False)
    payload_json: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    episode = relationship("Episode", back_populates="audit_logs")
