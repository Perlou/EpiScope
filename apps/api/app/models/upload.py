import enum
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, Enum, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, JSONVariant, TimestampMixin, utcnow, uuid_pk


class UploadStatus(enum.StrEnum):
    UPLOADING = "uploading"
    COMPLETED = "completed"
    ABORTED = "aborted"


class IngestJobStatus(enum.StrEnum):
    QUEUED = "queued"
    PARSING = "parsing"
    TRANSCODING = "transcoding"
    PRECHECKING = "prechecking"
    READY = "ready"
    FAILED = "failed"


class UploadSession(Base, TimestampMixin):
    __tablename__ = "upload_sessions"
    __table_args__ = (Index("idx_upload_sessions_sha256", "sha256"),)

    id: Mapped[str] = uuid_pk()
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(128), default="application/octet-stream")
    total_size: Mapped[int] = mapped_column(Integer, nullable=False)
    chunk_size: Mapped[int] = mapped_column(Integer, default=4 * 1024 * 1024, nullable=False)
    total_parts: Mapped[int] = mapped_column(Integer, nullable=False)
    uploaded_parts: Mapped[dict[str, Any]] = mapped_column(JSONVariant, default=dict, nullable=False)
    sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    storage_key: Mapped[str] = mapped_column(String(512), nullable=False)
    s3_upload_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[UploadStatus] = mapped_column(
        Enum(UploadStatus, name="upload_status", values_callable=lambda x: [e.value for e in x]),
        default=UploadStatus.UPLOADING,
        nullable=False,
    )
    ingest_metadata: Mapped[dict[str, Any]] = mapped_column(
        JSONVariant, default=dict, nullable=False
    )


class IngestJob(Base):
    __tablename__ = "ingest_jobs"
    __table_args__ = (Index("idx_ingest_jobs_created", "created_at"),)

    id: Mapped[str] = uuid_pk()
    upload_session_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("upload_sessions.id", ondelete="SET NULL"), nullable=True
    )
    episode_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="SET NULL"), nullable=True
    )
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    episode_code: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[IngestJobStatus] = mapped_column(
        Enum(
            IngestJobStatus,
            name="ingest_job_status",
            values_callable=lambda x: [e.value for e in x],
        ),
        default=IngestJobStatus.QUEUED,
        nullable=False,
    )
    progress_pct: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    stage_message: Mapped[str] = mapped_column(String(255), default="排队等待处理", nullable=False)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )
