from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.models.episode import QAStatus


class EpisodeOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_code: str
    dataset_name: str
    robot_type: str
    task_name: str
    fps: float
    num_frames: int
    duration_sec: float
    parquet_key: str
    video_keys: dict[str, str]
    urdf_key: str
    joint_names: list[str]
    qa_status: QAStatus
    assigned_reviewer_id: str | None = None
    drop_frame_count: int
    velocity_spike_count: int
    tracking_rmse: float
    precheck_summary: dict[str, Any]
    metadata_json: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class EpisodeListResponse(BaseModel):
    items: list[EpisodeOut]
    total: int
    page: int
    page_size: int


class EpisodeIngestRequest(BaseModel):
    episode_code: str = Field(..., min_length=2, max_length=64)
    dataset_name: str = Field(..., min_length=1, max_length=128)
    robot_type: str = Field(..., min_length=1, max_length=64)
    task_name: str = Field(..., min_length=1, max_length=255)
    fps: float = Field(default=30.0, gt=0)
    parquet_key: str = Field(..., min_length=1)
    video_keys: dict[str, str] = Field(default_factory=dict)
    urdf_key: str = "/robots/panda/panda_primitive.urdf"
    joint_names: list[str] = Field(default_factory=list)
    metadata_json: dict[str, Any] = Field(default_factory=dict)
    run_precheck: bool = True


class MediaUrlsResponse(BaseModel):
    episode_id: str
    parquet_url: str
    parquet_presigned_url: str | None = None
    video_urls: dict[str, str]
    video_presigned_urls: dict[str, str]
    urdf_url: str
    storage_backend: str


class TrainingManifestItem(BaseModel):
    episode_id: str
    episode_code: str
    dataset_name: str
    robot_type: str
    task_name: str
    fps: float
    num_frames: int
    duration_sec: float
    parquet_key: str
    video_keys: dict[str, str]
    tracking_rmse: float


class TrainingManifestResponse(BaseModel):
    generated_at: datetime
    filter_qa_status: str
    total_episodes: int
    total_frames: int
    total_duration_sec: float
    episodes: list[TrainingManifestItem]
