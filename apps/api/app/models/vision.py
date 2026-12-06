import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, DateTime, Enum, Float, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.models.base import Base, TimestampMixin

JSONType = JSON().with_variant(JSONB(), "postgresql")


class VlmJobStatus(enum.StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"


class StorageProvider(enum.StrEnum):
    AWS_S3 = "aws_s3"
    ALIYUN_OSS = "aliyun_oss"
    MINIO = "minio"
    GCS = "gcs"


class VlmQaJob(Base, TimestampMixin):
    __tablename__ = "vlm_qa_jobs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    episode_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    triggered_by: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    status: Mapped[VlmJobStatus] = mapped_column(
        Enum(VlmJobStatus, name="vlm_job_status"),
        default=VlmJobStatus.COMPLETED,
        nullable=False,
    )
    provider: Mapped[str] = mapped_column(String(64), default="vlm_heuristic_v1", nullable=False)
    model_name: Mapped[str] = mapped_column(
        String(128), default="episcope-vlm-contact-sheet-v1", nullable=False
    )
    keyframes_sampled: Mapped[int] = mapped_column(Integer, default=6, nullable=False)
    task_success_pred: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    confidence_score: Mapped[float] = mapped_column(Float, default=0.92, nullable=False)
    estimated_cost_cny: Mapped[float] = mapped_column(Float, default=0.014, nullable=False)
    summary: Mapped[str] = mapped_column(Text, default="", nullable=False)
    detected_issues: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONType, default=list, nullable=False
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class FrameEmbedding(Base, TimestampMixin):
    __tablename__ = "frame_embeddings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    episode_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("episodes.id", ondelete="CASCADE"), nullable=False, index=True
    )
    timestamp_sec: Mapped[float] = mapped_column(Float, nullable=False, index=True)
    frame_index: Mapped[int] = mapped_column(Integer, nullable=False)
    camera_name: Mapped[str] = mapped_column(String(64), default="top", nullable=False)
    caption: Mapped[str] = mapped_column(Text, nullable=False)
    semantic_tags: Mapped[list[str]] = mapped_column(JSONType, default=list, nullable=False)
    embedding_dim: Mapped[int] = mapped_column(Integer, default=64, nullable=False)
    embedding_vector: Mapped[list[float]] = mapped_column(JSONType, default=list, nullable=False)


class ByocStorageConfig(Base, TimestampMixin):
    __tablename__ = "byoc_storage_configs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    org_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    provider: Mapped[StorageProvider] = mapped_column(
        Enum(StorageProvider, name="storage_provider"),
        default=StorageProvider.ALIYUN_OSS,
        nullable=False,
    )
    bucket_name: Mapped[str] = mapped_column(String(128), nullable=False)
    region: Mapped[str] = mapped_column(String(64), default="cn-hangzhou", nullable=False)
    endpoint_url: Mapped[str] = mapped_column(String(512), nullable=False)
    path_prefix: Mapped[str] = mapped_column(String(256), default="episcope/", nullable=False)
    access_key_masked: Mapped[str] = mapped_column(String(64), nullable=False)
    secret_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False)
    encrypted_credentials: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    last_tested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_test_status: Mapped[str] = mapped_column(String(32), default="untested", nullable=False)
    last_test_message: Mapped[str] = mapped_column(Text, default="", nullable=False)
