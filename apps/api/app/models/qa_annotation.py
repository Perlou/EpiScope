import enum
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Enum, Float, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, utcnow, uuid_pk


class QACategory(enum.StrEnum):
    FRAME_DROP = "frame_drop"
    VELOCITY_SPIKE = "velocity_spike"
    TRACKING_ERROR = "tracking_error"
    NAN_VALUE = "nan_value"
    JOINT_LIMIT = "joint_limit"
    COLLISION = "collision"
    GRASP_FAILURE = "grasp_failure"
    SENSOR_GLITCH = "sensor_glitch"
    OTHER = "other"


class QASeverity(enum.StrEnum):
    INFO = "info"
    WARNING = "warning"
    CRITICAL = "critical"


class QASource(enum.StrEnum):
    AUTO_PRECHECK = "auto_precheck"
    HUMAN = "human"


class QAAnnotation(Base):
    __tablename__ = "qa_annotations"
    __table_args__ = (Index("idx_qa_annotations_episode_time", "episode_id", "start_time_sec"),)

    id: Mapped[str] = uuid_pk()
    episode_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="CASCADE"), nullable=False
    )
    author_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    start_time_sec: Mapped[float] = mapped_column(Float, nullable=False)
    end_time_sec: Mapped[float] = mapped_column(Float, nullable=False)
    frame_index: Mapped[int] = mapped_column(Integer, nullable=False)
    category: Mapped[QACategory] = mapped_column(
        Enum(QACategory, name="qa_category", values_callable=lambda x: [e.value for e in x]),
        nullable=False,
    )
    severity: Mapped[QASeverity] = mapped_column(
        Enum(QASeverity, name="qa_severity", values_callable=lambda x: [e.value for e in x]),
        default=QASeverity.WARNING,
        nullable=False,
    )
    joint_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    metric_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    comment: Mapped[str] = mapped_column(Text, default="", nullable=False)
    source: Mapped[QASource] = mapped_column(
        Enum(QASource, name="qa_source", values_callable=lambda x: [e.value for e in x]),
        default=QASource.HUMAN,
        nullable=False,
    )
    is_resolved: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    episode = relationship("Episode", back_populates="annotations")
