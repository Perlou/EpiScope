from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, JSONVariant, utcnow, uuid_pk


class TimelineEvent(Base):
    """Foxglove-style Event / Subtask slice on an Episode timeline."""

    __tablename__ = "timeline_events"
    __table_args__ = (Index("idx_timeline_events_ep_time", "episode_id", "start_time_sec"),)

    id: Mapped[str] = uuid_pk()
    episode_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="CASCADE"), nullable=False
    )
    author_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    label: Mapped[str] = mapped_column(String(64), nullable=False)  # reach / grasp / place / failure
    start_time_sec: Mapped[float] = mapped_column(Float, nullable=False)
    end_time_sec: Mapped[float] = mapped_column(Float, nullable=False)
    color: Mapped[str] = mapped_column(String(24), default="#38bdf8", nullable=False)
    note: Mapped[str] = mapped_column(Text, default="", nullable=False)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )


class DatasetVersion(Base):
    """Immutable frozen snapshot of curated Episodes/Events for reproducible VLA training."""

    __tablename__ = "dataset_versions"
    __table_args__ = (Index("idx_dataset_versions_name_tag", "name", "version_tag", unique=True),)

    id: Mapped[str] = uuid_pk()
    org_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("organizations.id", ondelete="SET NULL"), nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    version_tag: Mapped[str] = mapped_column(String(64), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    created_by: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    is_frozen: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    manifest_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    episode_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_frames: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    total_duration_sec: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    filter_snapshot: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )

    items = relationship(
        "DatasetVersionItem",
        back_populates="version",
        cascade="all, delete-orphan",
        lazy="select",
    )


class DatasetVersionItem(Base):
    __tablename__ = "dataset_version_items"
    __table_args__ = (Index("idx_dataset_version_items_ver", "version_id"),)

    id: Mapped[str] = uuid_pk()
    version_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("dataset_versions.id", ondelete="CASCADE"), nullable=False
    )
    episode_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="CASCADE"), nullable=False
    )
    event_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("timeline_events.id", ondelete="SET NULL"), nullable=True
    )
    episode_code: Mapped[str] = mapped_column(String(64), nullable=False)
    parquet_key: Mapped[str] = mapped_column(String(512), nullable=False)
    video_keys: Mapped[dict[str, str]] = mapped_column(JSONVariant, default=dict, nullable=False)
    num_frames: Mapped[int] = mapped_column(Integer, nullable=False)
    duration_sec: Mapped[float] = mapped_column(Float, nullable=False)
    tracking_rmse: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    version = relationship("DatasetVersion", back_populates="items")
