from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.models.vision import StorageProvider, VlmJobStatus


class VlmQaRunRequest(BaseModel):
    sample_fps: float = Field(default=1.0, ge=0.2, le=5.0)
    auto_create_annotations: bool = True


class VlmDetectedIssue(BaseModel):
    timestamp_sec: float
    frame_index: int
    issue_type: str
    severity: str
    confidence: float
    joint_name: str | None = None
    description: str


class VlmQaJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_id: str
    triggered_by: str | None = None
    status: VlmJobStatus
    provider: str
    model_name: str
    keyframes_sampled: int
    task_success_pred: bool
    confidence_score: float
    estimated_cost_cny: float
    summary: str
    detected_issues: list[dict[str, Any]]
    created_at: datetime
    completed_at: datetime | None = None


class FrameSearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=300)
    top_k: int = Field(default=8, ge=1, le=30)
    episode_id: str | None = None


class FrameSearchHit(BaseModel):
    embedding_id: str
    episode_id: str
    episode_code: str
    task_name: str
    timestamp_sec: float
    frame_index: int
    camera_name: str
    similarity_score: float
    caption: str
    semantic_tags: list[str]


class FrameSearchResponse(BaseModel):
    query: str
    total_indexed_frames: int
    latency_ms: float
    hits: list[FrameSearchHit]


class FrameIndexResponse(BaseModel):
    episode_id: str
    indexed_count: int


class ByocStorageCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=128)
    provider: StorageProvider = StorageProvider.ALIYUN_OSS
    bucket_name: str = Field(..., min_length=3, max_length=128, pattern=r"^[a-z0-9][a-z0-9.-]{1,126}[a-z0-9]$")
    region: str = Field(default="cn-hangzhou", min_length=2, max_length=64)
    endpoint_url: str = Field(..., min_length=8, max_length=512)
    path_prefix: str = Field(default="episcope/", max_length=256)
    access_key: str = Field(..., min_length=4, max_length=128)
    secret_key: str = Field(..., min_length=6, max_length=256)


class ByocStorageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    org_id: str
    name: str
    provider: StorageProvider
    bucket_name: str
    region: str
    endpoint_url: str
    path_prefix: str
    access_key_masked: str
    is_active: bool
    last_tested_at: datetime | None = None
    last_test_status: str
    last_test_message: str
    created_at: datetime


class ByocTestResponse(BaseModel):
    bucket: ByocStorageOut
    ok: bool
    latency_ms: float
    capabilities: list[str]
    message: str
