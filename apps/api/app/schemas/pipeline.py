from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.episode import QAStatus
from app.models.upload import IngestJobStatus, UploadStatus


class MultipartInitRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    content_type: str = "application/octet-stream"
    total_size: int = Field(..., gt=0)
    chunk_size: int = Field(default=4 * 1024 * 1024, ge=1024, le=64 * 1024 * 1024)
    sha256: str | None = Field(default=None, max_length=64)
    # Optional target episode metadata for automated ingest upon completion
    episode_code: str | None = Field(default=None, max_length=64)
    dataset_name: str = Field(default="episcope/uploaded_dataset", max_length=128)
    robot_type: str = Field(default="franka_panda", max_length=64)
    task_name: str = Field(default="自定义上传轨迹", max_length=255)
    fps: float = Field(default=30.0, gt=0)
    attach_to_episode_id: str | None = None
    camera_name: str | None = Field(default=None, max_length=32)


class MultipartInitResponse(BaseModel):
    upload_id: str
    storage_key: str
    total_parts: int
    chunk_size: int
    deduplicated: bool = False
    uploaded_part_numbers: list[int] = Field(default_factory=list)


class MultipartPartResponse(BaseModel):
    upload_id: str
    part_number: int
    etag: str
    uploaded_count: int
    total_parts: int


class UploadSessionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    filename: str
    total_size: int
    chunk_size: int
    total_parts: int
    uploaded_parts: dict[str, Any]
    storage_key: str
    status: UploadStatus
    created_at: datetime


class IngestJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    upload_session_id: str | None = None
    episode_id: str | None = None
    episode_code: str
    status: IngestJobStatus
    progress_pct: int
    stage_message: str
    error_message: str | None = None
    created_at: datetime
    updated_at: datetime


class MultipartCompleteResponse(BaseModel):
    upload_id: str
    storage_key: str
    job: IngestJobOut


class TimelineEventCreate(BaseModel):
    label: str = Field(..., min_length=1, max_length=64)
    start_time_sec: float = Field(..., ge=0.0)
    end_time_sec: float = Field(..., ge=0.0)
    color: str = Field(default="#38bdf8", max_length=24)
    note: str = Field(default="", max_length=1000)
    metadata_json: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def check_bounds(self) -> "TimelineEventCreate":
        if self.end_time_sec < self.start_time_sec:
            raise ValueError("end_time_sec 必须大于或等于 start_time_sec")
        return self


class TimelineEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_id: str
    author_id: str | None = None
    label: str
    start_time_sec: float
    end_time_sec: float
    color: str
    note: str
    metadata_json: dict[str, Any]
    created_at: datetime


class DatasetVersionCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    version_tag: str = Field(..., min_length=1, max_length=64)
    description: str = Field(default="", max_length=2000)
    qa_status: QAStatus | None = QAStatus.APPROVED
    dataset_name: str | None = None
    robot_type: str | None = None
    episode_ids: list[str] | None = None


class DatasetVersionItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_id: str
    event_id: str | None = None
    episode_code: str
    parquet_key: str
    video_keys: dict[str, str]
    num_frames: int
    duration_sec: float
    tracking_rmse: float


class DatasetVersionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    version_tag: str
    description: str
    created_by: str
    is_frozen: bool
    manifest_sha256: str
    episode_count: int
    total_frames: int
    total_duration_sec: float
    filter_snapshot: dict[str, Any]
    created_at: datetime


class DatasetVersionDetailOut(DatasetVersionOut):
    items: list[DatasetVersionItemOut]


class DatasetVersionDiffResponse(BaseModel):
    base_version: DatasetVersionOut
    target_version: DatasetVersionOut
    added_episodes: list[str]
    removed_episodes: list[str]
    unchanged_count: int
    frame_delta: int
    duration_delta_sec: float


class HfDatasetPresetOut(BaseModel):
    repo: str
    title: str
    description: str
    robot_type: str
    dof: int
    fps: float
    default_count: int
    imported_count: int = 0


class HfImportRequest(BaseModel):
    repo: str = Field(..., min_length=3, max_length=160)
    count: int = Field(default=2, ge=1, le=5)
    robot_type: str | None = Field(default=None, max_length=64)
    fps: float | None = Field(default=None, gt=0)


class HfImportResponse(BaseModel):
    repo: str
    codebase_version: str
    robot_type: str
    imported_codes: list[str]
    skipped_codes: list[str]
    episode_ids: list[str]
    primary_episode_id: str | None = None
