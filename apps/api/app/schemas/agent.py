from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.agent_trace import TraceStatus


class ChatHistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=4000)


class AgentChatRequest(BaseModel):
    session_id: str | None = None
    episode_id: str | None = None
    message: str = Field(..., min_length=1, max_length=2000)
    history: list[ChatHistoryItem] = Field(default_factory=list, max_length=12)


class TraceFeedbackRequest(BaseModel):
    feedback_score: Literal[-1, 1]
    feedback_comment: str | None = Field(default=None, max_length=1000)


class AgentTraceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    session_id: str
    user_id: str
    episode_id: str | None = None
    user_prompt: str
    assistant_reply: str
    provider: str
    model_name: str
    tool_calls: list[dict[str, Any]]
    client_actions: list[dict[str, Any]]
    total_latency_ms: int
    llm_latency_ms: int
    tool_latency_ms: int
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    status: TraceStatus
    error_message: str | None = None
    feedback_score: int | None = None
    feedback_comment: str | None = None
    created_at: datetime


class AgentTraceListResponse(BaseModel):
    items: list[AgentTraceOut]
    total: int
    page: int
    page_size: int


class ToolMetricItem(BaseModel):
    name: str
    count: int
    avg_latency_ms: float
    error_count: int


class AgentMetricsSummary(BaseModel):
    total_traces: int
    success_count: int
    fallback_count: int
    timeout_count: int
    error_count: int
    p50_latency_ms: int
    p95_latency_ms: int
    avg_llm_latency_ms: float
    avg_tool_latency_ms: float
    total_prompt_tokens: int
    total_completion_tokens: int
    total_tokens: int
    thumbs_up: int
    thumbs_down: int
    satisfaction_rate: float | None = None
    tool_distribution: list[ToolMetricItem]
