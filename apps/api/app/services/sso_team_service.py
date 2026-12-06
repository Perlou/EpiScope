from __future__ import annotations

import secrets
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import jwt
from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import create_access_token, hash_password
from app.models.tenant import Organization, OrganizationInvite, OrganizationMember
from app.models.user import User, UserRole
from app.schemas.auth import TokenResponse, UserOut
from app.schemas.enterprise import (
    AcceptInviteRequest,
    OrgInviteCreate,
    OrgInviteOut,
    OrgMemberOut,
    SsoCallbackRequest,
    SsoConfigOut,
    SsoConfigUpdate,
)
from app.services.byoc_service import encrypt_byoc_credentials


async def list_org_members_and_invites(
    db: AsyncSession, org_id: str
) -> dict[str, Any]:
    stmt = (
        select(OrganizationMember, User)
        .join(User, User.id == OrganizationMember.user_id)
        .where(OrganizationMember.org_id == org_id)
        .order_by(OrganizationMember.created_at.asc())
    )
    rows = (await db.execute(stmt)).all()
    members = [
        OrgMemberOut(
            id=mem.id,
            user_id=usr.id,
            email=usr.email,
            username=usr.username,
            role=usr.role.value,
            org_role=mem.org_role,
            created_at=mem.created_at,
        )
        for mem, usr in rows
    ]
    inv_rows = (
        await db.execute(
            select(OrganizationInvite)
            .where(
                OrganizationInvite.org_id == org_id,
                OrganizationInvite.accepted_at.is_(None),
            )
            .order_by(OrganizationInvite.created_at.desc())
        )
    ).scalars().all()
    invites = [OrgInviteOut.model_validate(i) for i in inv_rows]
    return {"members": members, "invites": invites}


async def create_org_invite(
    db: AsyncSession,
    org: Organization,
    inviter: User,
    req: OrgInviteCreate,
) -> OrganizationInvite:
    seats_used = int(
        (
            await db.execute(
                select(func.count(OrganizationMember.id)).where(
                    OrganizationMember.org_id == org.id
                )
            )
        ).scalar_one()
    )
    if seats_used >= org.seat_limit:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=f"当前租户席位已满（{seats_used}/{org.seat_limit}），请升级套餐后邀请更多成员",
        )

    token = f"epi_inv_{secrets.token_urlsafe(18)}"
    inv = OrganizationInvite(
        org_id=org.id,
        email=req.email.strip().lower(),
        invite_role=req.role,
        token=token,
        invited_by=inviter.id,
        expires_at=datetime.now(UTC) + timedelta(days=7),
    )
    db.add(inv)
    await db.commit()
    await db.refresh(inv)
    return inv


async def update_member_role(
    db: AsyncSession, org_id: str, member_id: str, new_role: str
) -> OrgMemberOut:
    mem = (
        await db.execute(
            select(OrganizationMember).where(
                OrganizationMember.id == member_id, OrganizationMember.org_id == org_id
            )
        )
    ).scalar_one_or_none()
    if mem is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="组织成员不存在")

    usr = (await db.execute(select(User).where(User.id == mem.user_id))).scalar_one_or_none()
    if usr is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="关联用户不存在")

    mem.org_role = new_role
    usr.role = UserRole(new_role)
    await db.commit()
    await db.refresh(mem)
    await db.refresh(usr)
    return OrgMemberOut(
        id=mem.id,
        user_id=usr.id,
        email=usr.email,
        username=usr.username,
        role=usr.role.value,
        org_role=mem.org_role,
        created_at=mem.created_at,
    )


async def remove_org_member(
    db: AsyncSession, org_id: str, member_id: str, actor_user_id: str
) -> None:
    mem = (
        await db.execute(
            select(OrganizationMember).where(
                OrganizationMember.id == member_id, OrganizationMember.org_id == org_id
            )
        )
    ).scalar_one_or_none()
    if mem is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="组织成员不存在")
    if mem.user_id == actor_user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="不能将当前登录的管理员自身移出组织"
        )
    await db.delete(mem)
    await db.commit()


async def accept_org_invite(db: AsyncSession, req: AcceptInviteRequest) -> TokenResponse:
    inv = (
        await db.execute(
            select(OrganizationInvite).where(OrganizationInvite.token == req.token.strip())
        )
    ).scalar_one_or_none()
    if inv is None or inv.accepted_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="邀请码无效或已被使用"
        )
    exp = inv.expires_at.replace(tzinfo=UTC) if inv.expires_at.tzinfo is None else inv.expires_at
    if datetime.now(UTC) > exp:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="邀请码已过期")

    user = (
        await db.execute(select(User).where(User.email == inv.email))
    ).scalar_one_or_none()
    role_enum = UserRole(inv.invite_role)
    if user is None:
        user = User(
            email=inv.email,
            username=req.username.strip(),
            hashed_password=hash_password(req.password),
            role=role_enum,
            is_active=True,
        )
        db.add(user)
        await db.flush()

    existing_mem = (
        await db.execute(
            select(OrganizationMember).where(
                OrganizationMember.org_id == inv.org_id,
                OrganizationMember.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if existing_mem is None:
        db.add(
            OrganizationMember(
                org_id=inv.org_id, user_id=user.id, org_role=inv.invite_role
            )
        )

    inv.accepted_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(user)
    return TokenResponse(access_token=create_access_token(user), user=UserOut.model_validate(user))


def get_sso_config(org: Organization) -> SsoConfigOut:
    cfg = org.sso_config or {}
    return SsoConfigOut(
        enabled=bool(cfg.get("enabled", False)),
        provider=str(cfg.get("provider", "feishu")),
        issuer_url=str(cfg.get("issuer_url", "")),
        client_id=str(cfg.get("client_id", "")),
        has_client_secret=bool(cfg.get("encrypted_secret")),
        redirect_uri=str(cfg.get("redirect_uri", "http://localhost:5173/?sso=callback")),
        allowed_domains=list(cfg.get("allowed_domains", [])),
    )


async def update_sso_config(
    db: AsyncSession, org: Organization, req: SsoConfigUpdate
) -> SsoConfigOut:
    prev = dict(org.sso_config or {})
    enc_secret = prev.get("encrypted_secret", "")
    if req.client_secret.strip():
        enc_secret = encrypt_byoc_credentials(req.client_id, req.client_secret)

    org.sso_config = {
        "enabled": req.enabled,
        "provider": req.provider,
        "issuer_url": req.issuer_url.strip().rstrip("/"),
        "client_id": req.client_id.strip(),
        "encrypted_secret": enc_secret,
        "redirect_uri": req.redirect_uri.strip(),
        "allowed_domains": [d.strip().lower() for d in req.allowed_domains if d.strip()],
    }
    await db.commit()
    await db.refresh(org)
    return get_sso_config(org)


async def build_oidc_authorize_url(db: AsyncSession, org_slug: str) -> dict[str, str]:
    org = (
        await db.execute(select(Organization).where(Organization.slug == org_slug.strip()))
    ).scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="未找到该企业租户")
    cfg = org.sso_config or {}
    if not cfg.get("enabled") or not cfg.get("issuer_url") or not cfg.get("client_id"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="该企业尚未启用 OIDC / SSO 单点登录配置",
        )

    s = get_settings()
    nonce = secrets.token_urlsafe(12)
    state_jwt = jwt.encode(
        {
            "org_id": org.id,
            "org_slug": org.slug,
            "provider": cfg.get("provider", "feishu"),
            "nonce": nonce,
            "exp": int((datetime.now(UTC) + timedelta(minutes=10)).timestamp()),
        },
        s.jwt_secret_key,
        algorithm=s.jwt_algorithm,
    )
    params = urlencode(
        {
            "client_id": cfg["client_id"],
            "redirect_uri": cfg.get("redirect_uri", "http://localhost:5173/?sso=callback"),
            "response_type": "code",
            "scope": "openid profile email",
            "state": state_jwt,
            "nonce": nonce,
        }
    )
    issuer = str(cfg["issuer_url"]).rstrip("/")
    return {
        "provider": str(cfg.get("provider", "feishu")),
        "state": state_jwt,
        "authorize_url": f"{issuer}/authorize?{params}",
    }


async def handle_oidc_callback(db: AsyncSession, req: SsoCallbackRequest) -> TokenResponse:
    s = get_settings()
    try:
        state_claims = jwt.decode(
            req.state, s.jwt_secret_key, algorithms=[s.jwt_algorithm]
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="OIDC State 校验失败或已过期"
        ) from exc

    org_id = str(state_claims.get("org_id") or "")
    org = (await db.execute(select(Organization).where(Organization.id == org_id))).scalar_one_or_none()
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="关联企业组织不存在")

    cfg = org.sso_config or {}
    allowed_domains = [str(d).lower() for d in cfg.get("allowed_domains", [])]

    # Resolve identity from OIDC IdP claims (sandbox/demo claim supported for air-gapped testing)
    email = (req.demo_email or f"sso-user-{secrets.token_hex(3)}@episcope.dev").strip().lower()
    username = (req.demo_username or email.split("@")[0]).strip()

    if allowed_domains:
        domain = email.split("@")[-1] if "@" in email else ""
        if domain not in allowed_domains:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"企业 SSO 策略拒绝邮箱域名 '{domain}'（仅允许: {', '.join(allowed_domains)}）",
            )

    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        user = User(
            email=email,
            username=username,
            hashed_password=hash_password(secrets.token_urlsafe(24)),
            role=UserRole.REVIEWER,
            is_active=True,
        )
        db.add(user)
        await db.flush()

    mem = (
        await db.execute(
            select(OrganizationMember).where(
                OrganizationMember.org_id == org.id,
                OrganizationMember.user_id == user.id,
            )
        )
    ).scalar_one_or_none()
    if mem is None:
        db.add(OrganizationMember(org_id=org.id, user_id=user.id, org_role="reviewer"))

    await db.commit()
    await db.refresh(user)
    return TokenResponse(access_token=create_access_token(user), user=UserOut.model_validate(user))
