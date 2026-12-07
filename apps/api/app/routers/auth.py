import re
import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import (
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)
from app.models.tenant import Organization, OrganizationMember, Project
from app.models.user import User, UserRole
from app.schemas.auth import LoginRequest, RegisterRequest, TokenResponse, UserOut
from app.schemas.enterprise import AcceptInviteRequest, SsoCallbackRequest
from app.services import quota_service, sso_team_service
from app.services.enterprise_service import PLAN_CATALOG

router = APIRouter(prefix="/auth", tags=["Auth"])


def _slugify(name: str) -> str:
    ascii_part = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    base = ascii_part[:28] if ascii_part else "org"
    return f"{base}-{secrets.token_hex(3)}"


@router.post("/login", response_model=TokenResponse)
async def login(
    body: LoginRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    result = await db.execute(select(User).where(User.email == body.email))
    user = result.scalar_one_or_none()
    if user is None or not verify_password(body.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="邮箱或密码错误",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="账号已被禁用",
        )

    token = create_access_token(user)
    return TokenResponse(access_token=token, user=UserOut.model_validate(user))


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
async def register(
    body: RegisterRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    existing = (
        await db.execute(select(User).where(User.email == body.email.lower()))
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="该邮箱已注册，请直接登录",
        )

    user = User(
        email=body.email.lower(),
        username=body.username.strip(),
        hashed_password=hash_password(body.password),
        role=UserRole.ADMIN,
        is_active=True,
    )
    db.add(user)
    await db.flush()

    spec = PLAN_CATALOG[body.plan_tier]
    org = Organization(
        name=body.org_name.strip(),
        slug=_slugify(body.org_name),
        plan_tier=body.plan_tier,
        seat_limit=spec.seat_limit,
        storage_gb_limit=spec.storage_gb_limit,
        ai_quota_monthly=spec.ai_quota_monthly,
    )
    db.add(org)
    await db.flush()

    db.add(OrganizationMember(org_id=org.id, user_id=user.id, org_role="owner"))
    db.add(
        Project(
            org_id=org.id,
            name="默认具身采集项目",
            slug="default-project",
            description=f"{org.name} 初始具身智能数据项目",
            default_robot_type="franka_panda",
        )
    )
    await db.commit()
    await db.refresh(user)

    token = create_access_token(user)
    return TokenResponse(access_token=token, user=UserOut.model_validate(user))


@router.get("/me", response_model=UserOut)
async def get_me(current_user: Annotated[User, Depends(get_current_user)]) -> UserOut:
    return UserOut.model_validate(current_user)


@router.get("/quota")
async def get_my_quota(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> dict:
    org = await quota_service.resolve_user_primary_org(db, current_user)
    snap = await quota_service.get_org_quota_snapshot(db, org)
    return snap.to_dict()


@router.post("/accept-invite", response_model=TokenResponse)
async def accept_invite(
    body: AcceptInviteRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    return await sso_team_service.accept_org_invite(db, body)


@router.get("/sso/authorize")
async def sso_authorize(
    org_slug: str,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, str]:
    return await sso_team_service.build_oidc_authorize_url(db, org_slug)


@router.post("/sso/callback", response_model=TokenResponse)
async def sso_callback(
    body: SsoCallbackRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TokenResponse:
    return await sso_team_service.handle_oidc_callback(db, body)
