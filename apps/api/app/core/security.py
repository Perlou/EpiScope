import hashlib
from datetime import UTC, datetime, timedelta
from typing import Annotated

import bcrypt
import jwt
from fastapi import Depends, Header, HTTPException, Query, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.models.tenant import ApiKey, Organization, OrganizationMember
from app.models.user import User, UserRole

bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(plain_password: str) -> str:
    return bcrypt.hashpw(plain_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode("utf-8"), hashed_password.encode("utf-8"))
    except ValueError:
        return False


def create_access_token(user: User) -> str:
    s = get_settings()
    now = datetime.now(UTC)
    payload = {
        "sub": str(user.id),
        "email": user.email,
        "role": user.role.value,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=s.jwt_access_token_expire_minutes)).timestamp()),
    }
    return jwt.encode(payload, s.jwt_secret_key, algorithm=s.jwt_algorithm)


def decode_access_token(token: str) -> dict:
    s = get_settings()
    try:
        return jwt.decode(token, s.jwt_secret_key, algorithms=[s.jwt_algorithm])
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="登录凭证无效或已过期，请重新登录",
        ) from exc


async def _resolve_user_from_token(token: str, db: AsyncSession) -> User:
    payload = decode_access_token(token)
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效的令牌主体")
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在或已禁用")
    user._active_api_key_scopes = None  # type: ignore[attr-defined]
    user._active_api_key_org_id = None  # type: ignore[attr-defined]
    return user


async def _resolve_user_from_api_key(raw_key: str, db: AsyncSession) -> User:
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    res = await db.execute(select(ApiKey).where(ApiKey.key_hash == key_hash))
    api_key = res.scalar_one_or_none()
    if api_key is None or api_key.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="API Key 无效或已被吊销",
        )
    now = datetime.now(UTC)
    if api_key.expires_at is not None:
        exp = (
            api_key.expires_at.replace(tzinfo=UTC)
            if api_key.expires_at.tzinfo is None
            else api_key.expires_at
        )
        if now > exp:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="API Key 已过期，请重新签发",
            )

    user_res = await db.execute(select(User).where(User.id == api_key.user_id))
    user = user_res.scalar_one_or_none()
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="关联用户不存在或已禁用")

    api_key.last_used_at = now
    await db.commit()
    user._active_api_key_scopes = set(api_key.scopes or [])  # type: ignore[attr-defined]
    user._active_api_key_org_id = api_key.org_id  # type: ignore[attr-defined]
    return user


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    db: Annotated[AsyncSession, Depends(get_db)],
    x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None,
) -> User:
    if x_api_key and x_api_key.startswith("epi_"):
        return await _resolve_user_from_api_key(x_api_key, db)

    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="未提供身份认证令牌或 API Key",
        )
    raw = credentials.credentials
    if raw.startswith("epi_"):
        return await _resolve_user_from_api_key(raw, db)
    return await _resolve_user_from_token(raw, db)


async def get_current_user_media(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    db: Annotated[AsyncSession, Depends(get_db)],
    token: Annotated[str | None, Query()] = None,
) -> User:
    """Supports Authorization header OR ?token= query param for HTML5 <video> Range streaming."""
    raw_token = credentials.credentials if credentials and credentials.credentials else token
    if not raw_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="缺少媒体访问令牌")
    return await _resolve_user_from_token(raw_token, db)


def _check_api_key_scope(user: User, required_scope: str | None) -> None:
    if not required_scope:
        return
    scopes: set[str] | None = getattr(user, "_active_api_key_scopes", None)
    if scopes is None:
        return
    if "*" in scopes or required_scope in scopes:
        return
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"API Key 权限不足：当前密钥缺少必需的 scope '{required_scope}'",
    )


def require_scope(scope: str):
    async def _guard(current_user: Annotated[User, Depends(get_current_user)]) -> User:
        _check_api_key_scope(current_user, scope)
        return current_user

    return _guard


def require_roles(*allowed_roles: UserRole, scope: str | None = None):
    allowed = set(allowed_roles)

    async def _guard(current_user: Annotated[User, Depends(get_current_user)]) -> User:
        if current_user.role not in allowed:
            allowed_str = ", ".join(r.value for r in allowed)
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"权限不足：当前角色 '{current_user.role.value}' 无权执行此操作（需要: {allowed_str}）",
            )
        _check_api_key_scope(current_user, scope)
        return current_user

    return _guard


async def resolve_tenant_scope(db: AsyncSession, user: User) -> tuple[str | None, bool]:
    """
    Returns (org_id, include_legacy_unscoped).
    - Newly registered external orgs get strict isolation: (org_id, False).
    - Default 'acme-robotics' org sees its own + legacy unscoped seed rows: (org_id, True).
    - Users not yet assigned to any org (e.g. minimal unit test fixtures): (None, True).
    """
    key_org_id: str | None = getattr(user, "_active_api_key_org_id", None)
    if key_org_id:
        org = (
            await db.execute(select(Organization).where(Organization.id == key_org_id))
        ).scalar_one_or_none()
        if org is not None:
            return org.id, org.slug == "acme-robotics"
        return key_org_id, False

    stmt = (
        select(Organization)
        .join(OrganizationMember, OrganizationMember.org_id == Organization.id)
        .where(OrganizationMember.user_id == user.id)
        .order_by(Organization.created_at.asc())
        .limit(1)
    )
    org = (await db.execute(stmt)).scalar_one_or_none()
    if org is None:
        return None, True
    return org.id, org.slug == "acme-robotics"
