from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.models.tenant import PlanTier
from app.models.user import UserRole


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=128)
    username: str = Field(..., min_length=2, max_length=64)
    org_name: str = Field(..., min_length=2, max_length=128)
    plan_tier: PlanTier = PlanTier.FREE


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    email: str
    username: str
    role: UserRole
    is_active: bool
    created_at: datetime


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserOut
