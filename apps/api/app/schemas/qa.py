from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.episode import QAStatus
from app.models.qa_annotation import QACategory, QASeverity, QASource
from app.models.user import UserRole


class StatusTransitionRequest(BaseModel):
    target_status: QAStatus
    expected_current_status: QAStatus | None = None
    reason: str = Field(default="", max_length=1000)
    rejection_tags: list[str] = Field(default_factory=list)


class QAAnnotationCreate(BaseModel):
    start_time_sec: float = Field(..., ge=0.0)
    end_time_sec: float = Field(..., ge=0.0)
    frame_index: int = Field(..., ge=0)
    category: QACategory
    severity: QASeverity = QASeverity.WARNING
    joint_name: str | None = Field(default=None, max_length=64)
    metric_value: float | None = None
    comment: str = Field(default="", max_length=2000)

    @model_validator(mode="after")
    def validate_time_bounds(self) -> "QAAnnotationCreate":
        if self.end_time_sec < self.start_time_sec:
            raise ValueError("end_time_sec 必须大于或等于 start_time_sec")
        return self


class QAAnnotationPatch(BaseModel):
    is_resolved: bool | None = None
    comment: str | None = Field(default=None, max_length=2000)


class QAAnnotationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_id: str
    author_id: str | None = None
    start_time_sec: float
    end_time_sec: float
    frame_index: int
    category: QACategory
    severity: QASeverity
    joint_name: str | None = None
    metric_value: float | None = None
    comment: str
    source: QASource
    is_resolved: bool
    created_at: datetime


class AuditLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    episode_id: str
    actor_id: str
    actor_role: UserRole
    actor_username: str | None = None
    action: str
    from_status: QAStatus | None = None
    to_status: QAStatus | None = None
    reason: str
    payload_json: dict[str, Any]
    created_at: datetime


class BatchStatusTransitionRequest(BaseModel):
    episode_ids: list[str] = Field(..., min_length=1, max_length=200)
    target_status: QAStatus
    reason: str = Field(default="", max_length=1000)
    rejection_tags: list[str] = Field(default_factory=list)
    auto_claim_pending: bool = Field(
        default=True,
        description="批量审批/驳回时自动将 pending 轨迹先认领为 in_review 再完成流转",
    )


class BatchTransitionItemResult(BaseModel):
    episode_id: str
    episode_code: str | None = None
    ok: bool
    from_status: QAStatus | None = None
    to_status: QAStatus | None = None
    error: str | None = None


class BatchTransitionResponse(BaseModel):
    requested: int
    succeeded: int
    failed: int
    results: list[BatchTransitionItemResult]


class AnomalyCategoryStat(BaseModel):
    category: str
    count: int
    error_count: int
    warning_count: int


class GroupQAStat(BaseModel):
    key: str
    total: int
    approved: int
    rejected: int
    pending: int
    in_review: int
    approval_rate_pct: float
    avg_rmse: float


class RecentQADecisionOut(BaseModel):
    id: str
    episode_id: str
    episode_code: str
    actor_username: str
    from_status: QAStatus | None = None
    to_status: QAStatus | None = None
    reason: str
    created_at: datetime


class QAAnalyticsResponse(BaseModel):
    total_episodes: int
    total_frames: int
    total_duration_sec: float
    status_counts: dict[str, int]
    approval_rate_pct: float
    avg_tracking_rmse: float
    total_drop_frames: int
    total_velocity_spikes: int
    anomaly_by_category: list[AnomalyCategoryStat]
    by_robot_type: list[GroupQAStat]
    by_dataset: list[GroupQAStat]
    recent_decisions: list[RecentQADecisionOut]
