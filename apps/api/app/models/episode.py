import enum
from typing import Any

from sqlalchemy import Enum, Float, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, JSONVariant, TimestampMixin, uuid_pk


class QAStatus(enum.StrEnum):
    PENDING = "pending"
    IN_REVIEW = "in_review"
    APPROVED = "approved"
    REJECTED = "rejected"


class Episode(Base, TimestampMixin):
    __tablename__ = "episodes"
    __table_args__ = (
        Index("idx_episodes_filter", "qa_status", "robot_type", "dataset_name"),
        Index("idx_episodes_anomalies", "drop_frame_count", "tracking_rmse"),
    )

    id: Mapped[str] = uuid_pk()
    org_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("organizations.id", ondelete="SET NULL"), nullable=True, index=True
    )
    episode_code: Mapped[str] = mapped_column(String(64), unique=True, index=True, nullable=False)
    dataset_name: Mapped[str] = mapped_column(String(128), nullable=False)
    robot_type: Mapped[str] = mapped_column(String(64), nullable=False)
    task_name: Mapped[str] = mapped_column(String(255), nullable=False)
    fps: Mapped[float] = mapped_column(Float, default=30.0, nullable=False)
    num_frames: Mapped[int] = mapped_column(Integer, nullable=False)
    duration_sec: Mapped[float] = mapped_column(Float, nullable=False)

    parquet_key: Mapped[str] = mapped_column(String(512), nullable=False)
    video_keys: Mapped[dict[str, str]] = mapped_column(JSONVariant, default=dict, nullable=False)
    urdf_key: Mapped[str] = mapped_column(String(512), nullable=False)
    joint_names: Mapped[list[str]] = mapped_column(JSONVariant, default=list, nullable=False)

    qa_status: Mapped[QAStatus] = mapped_column(
        Enum(QAStatus, name="qa_status", values_callable=lambda x: [e.value for e in x]),
        default=QAStatus.PENDING,
        nullable=False,
    )
    assigned_reviewer_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    # Precheck summary metrics indexed for fast multi-dim queries & Agent tool filtering
    drop_frame_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    velocity_spike_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tracking_rmse: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    precheck_summary: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )

    annotations = relationship(
        "QAAnnotation",
        back_populates="episode",
        cascade="all, delete-orphan",
        lazy="select",
    )
    audit_logs = relationship(
        "AuditLog",
        back_populates="episode",
        cascade="all, delete-orphan",
        lazy="select",
    )
