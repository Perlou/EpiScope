from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.models.tenant import DeviceStatus, PlanTier


class OrganizationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    slug: str
    plan_tier: PlanTier
    seat_limit: int
    storage_gb_limit: float
    ai_quota_monthly: int
    has_license: bool = False
    created_at: datetime


class OrganizationCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=128)
    slug: str = Field(..., min_length=2, max_length=64, pattern=r"^[a-z0-9-]+$")
    plan_tier: PlanTier = PlanTier.FREE


class ProjectOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    org_id: str
    name: str
    slug: str
    description: str
    default_robot_type: str
    created_at: datetime


class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    slug: str = Field(..., min_length=2, max_length=64, pattern=r"^[a-z0-9-]+$")
    description: str = Field(default="", max_length=1000)
    default_robot_type: str = Field(default="franka_panda", max_length=64)


class DeviceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    org_id: str
    project_id: str | None = None
    serial_number: str
    name: str
    robot_model: str
    firmware_version: str
    status: DeviceStatus
    last_seen_at: datetime | None = None
    created_at: datetime


class DeviceCreate(BaseModel):
    serial_number: str = Field(..., min_length=2, max_length=64)
    name: str = Field(..., min_length=1, max_length=128)
    robot_model: str = Field(default="franka_panda", max_length=64)
    firmware_version: str = Field(default="v2.1.0", max_length=32)
    project_id: str | None = None


class ApiKeyCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    scopes: list[str] = Field(
        default_factory=lambda: ["episodes:read", "ingest:write", "datasets:read"]
    )
    expires_in_days: int | None = Field(default=90, ge=1, le=730)


class ApiKeyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    org_id: str
    name: str
    key_prefix: str
    scopes: list[str]
    last_used_at: datetime | None = None
    expires_at: datetime | None = None
    revoked_at: datetime | None = None
    created_at: datetime


class ApiKeyCreatedResponse(BaseModel):
    api_key: ApiKeyOut
    plaintext_key: str


class PlanSpecOut(BaseModel):
    tier: PlanTier
    display_name: str
    price_cny_monthly: int
    price_label: str
    seat_limit: int
    storage_gb_limit: float
    ai_quota_monthly: int
    features: list[str]


class UsageQuotaSummary(BaseModel):
    billing_period: str
    seats_used: int
    seat_limit: int
    storage_gb_used: float
    storage_gb_limit: float
    ai_calls_used: int
    ai_quota_monthly: int
    devices_count: int
    episodes_count: int
    estimated_monthly_cny: int


class BillingSummaryResponse(BaseModel):
    organization: OrganizationOut
    usage: UsageQuotaSummary
    plans: list[PlanSpecOut]
    license_info: dict[str, Any] | None = None


class PlanChangeRequest(BaseModel):
    plan_tier: PlanTier


class LicenseActivateRequest(BaseModel):
    license_key: str = Field(..., min_length=16, max_length=4000)


class LicenseIssueDemoRequest(BaseModel):
    org_name: str = Field(default="Acme Robotics Enterprise", max_length=128)
    max_seats: int = Field(default=100, ge=5, le=10000)
    storage_gb: float = Field(default=50000.0, ge=100.0)
    valid_days: int = Field(default=365, ge=1, le=3650)


class CheckoutRequest(BaseModel):
    plan_tier: PlanTier
    payment_channel: str = Field(
        default="alipay", pattern=r"^(alipay|wechat_pay|stripe|bank_wire)$"
    )
    seats: int = Field(default=5, ge=1, le=1000)


class InvoiceOut(BaseModel):
    id: str
    invoice_no: str
    billing_period: str
    plan_tier: PlanTier
    payment_channel: str
    seats: int
    amount_cny: int
    status: str
    created_at: datetime


class OrgMemberOut(BaseModel):
    id: str
    user_id: str
    email: str
    username: str
    role: str
    org_role: str
    created_at: datetime


class OrgInviteCreate(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    role: str = Field(default="reviewer", pattern=r"^(admin|reviewer|algorithm)$")


class OrgInviteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    org_id: str
    email: str
    invite_role: str
    token: str
    expires_at: datetime
    accepted_at: datetime | None = None
    created_at: datetime


class MemberRoleUpdate(BaseModel):
    role: str = Field(..., pattern=r"^(admin|reviewer|algorithm)$")


class SsoConfigUpdate(BaseModel):
    enabled: bool = True
    provider: str = Field(
        default="feishu", pattern=r"^(feishu|dingtalk|okta|github|custom_oidc)$"
    )
    issuer_url: str = Field(..., min_length=8, max_length=512)
    client_id: str = Field(..., min_length=2, max_length=256)
    client_secret: str = Field(default="", max_length=256)
    redirect_uri: str = Field(default="http://localhost:5173/?sso=callback", max_length=512)
    allowed_domains: list[str] = Field(default_factory=list)


class SsoConfigOut(BaseModel):
    enabled: bool = False
    provider: str = "feishu"
    issuer_url: str = ""
    client_id: str = ""
    has_client_secret: bool = False
    redirect_uri: str = "http://localhost:5173/?sso=callback"
    allowed_domains: list[str] = Field(default_factory=list)


class AcceptInviteRequest(BaseModel):
    token: str = Field(..., min_length=12, max_length=128)
    username: str = Field(..., min_length=2, max_length=64)
    password: str = Field(..., min_length=8, max_length=128)


class SsoCallbackRequest(BaseModel):
    state: str = Field(..., min_length=10)
    code: str = Field(default="demo_auth_code")
    demo_email: str | None = None
    demo_username: str | None = None
