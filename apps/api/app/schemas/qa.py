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
