from __future__ import annotations

import base64
import csv
import hashlib
import hmac
import io
import json
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.agent_trace import AgentTrace
from app.models.audit_log import AuditLog
from app.models.episode import Episode
from app.models.tenant import (
    ApiKey,
    Device,
    DeviceStatus,
    Organization,
    OrganizationMember,
    PlanTier,
    Project,
    UsageRecord,
)
from app.models.upload import UploadSession, UploadStatus
from app.models.user import User
from app.schemas.enterprise import (
    ApiKeyCreate,
    BillingSummaryResponse,
    CheckoutRequest,
    DeviceCreate,
    InvoiceOut,
    OrganizationCreate,
    OrganizationOut,
    PlanSpecOut,
    ProjectCreate,
    UsageQuotaSummary,
)

PLAN_CATALOG: dict[PlanTier, PlanSpecOut] = {
    PlanTier.FREE: PlanSpecOut(
        tier=PlanTier.FREE,
        display_name="Free 个人探索版",
        price_cny_monthly=0,
        price_label="¥0 / 月",
        seat_limit=2,
        storage_gb_limit=10.0,
        ai_quota_monthly=50,
        features=[
            "无限次浏览器本地拖拽直开 MCAP / Parquet / URDF",
            "10 GB 云端存储 · 2 席位",
            "50 次/月 EpiCopilot AI 质检",
        ],
    ),
    PlanTier.PRO: PlanSpecOut(
        tier=PlanTier.PRO,
        display_name="Pro 研发专业版",
        price_cny_monthly=199,
        price_label="¥199 / 席位 / 月",
        seat_limit=10,
        storage_gb_limit=100.0,
        ai_quota_monthly=500,
        features=[
            "100 GB 云存储 · 10 席位 · 无限项目",
            "不可变数据集版本化与 Python SDK",
            "500 次/月 AI 质检 + 共享 Layout 布局",
        ],
    ),
    PlanTier.TEAM: PlanSpecOut(
        tier=PlanTier.TEAM,
        display_name="Team 数采团队版",
        price_cny_monthly=499,
        price_label="¥499 / 席位 / 月",
        seat_limit=50,
        storage_gb_limit=1024.0,
        ai_quota_monthly=5000,
        features=[
            "1 TB 云存储 · 50 席位 · 无限机台接入",
            "RBAC 精细权限 + 不可变审计日志 + API Keys",
            "BYOC 自有 S3/OSS 桶挂载 + 5,000 次/月 AI 质检",
        ],
    ),
    PlanTier.ENTERPRISE: PlanSpecOut(
        tier=PlanTier.ENTERPRISE,
        display_name="Enterprise 私有化企业版",
        price_cny_monthly=20800,
        price_label="¥250,000+ / 年",
        seat_limit=500,
        storage_gb_limit=50000.0,
        ai_quota_monthly=100000,
        features=[
            "K8s / Docker 全量离线私有化部署（License 授权）",
            "企业 SSO（飞书 / 钉钉 / Okta / SAML）",
            "VLM 视觉质检集群 + 99.9% SLA 专属支持",
        ],
    ),
}


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _get_ed25519_private_key() -> Ed25519PrivateKey:
    settings = get_settings()
    if settings.license_ed25519_private_key_b64:
        seed = _b64url_decode(settings.license_ed25519_private_key_b64)
        return Ed25519PrivateKey.from_private_bytes(seed[:32])
    # Deterministic dev keypair derived from secret when explicit private key env is omitted
    dev_seed = hashlib.sha256(
        (settings.jwt_secret_key + "::ed25519-license-seed").encode("utf-8")
    ).digest()
    return Ed25519PrivateKey.from_private_bytes(dev_seed)


def _get_ed25519_public_key() -> Ed25519PublicKey:
    settings = get_settings()
    if settings.license_ed25519_public_key_b64:
        raw = _b64url_decode(settings.license_ed25519_public_key_b64)
        return Ed25519PublicKey.from_public_bytes(raw[:32])
    return _get_ed25519_private_key().public_key()


def get_license_public_key_b64() -> str:
    raw = _get_ed25519_public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return _b64url_encode(raw)


def sign_enterprise_license(
    *,
    org_name: str,
    max_seats: int,
    storage_gb: float,
    valid_days: int = 365,
) -> str:
    """Signs a tamper-proof offline Enterprise License token using Ed25519: EPILIC2.<payload>.<ed25519_sig>."""
    now = datetime.now(UTC)
    payload = {
        "alg": "Ed25519",
        "org_name": org_name,
        "plan": "enterprise",
        "max_seats": max_seats,
        "storage_gb": storage_gb,
        "features": ["byoc_storage", "oidc_sso", "vlm_qa", "unlimited_fleets"],
        "issued_at": now.isoformat(),
        "expires_at": (now + timedelta(days=valid_days)).isoformat(),
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":"), sort_keys=True).encode())
    priv = _get_ed25519_private_key()
    sig = priv.sign(payload_b64.encode("ascii"))
    return f"EPILIC2.{payload_b64}.{_b64url_encode(sig)}"


def verify_enterprise_license(license_key: str) -> dict[str, Any]:
    """Verifies an offline Enterprise License using ONLY the Ed25519 public key (no private key needed)."""
    parts = license_key.strip().split(".")
    if len(parts) != 3 or parts[0] != "EPILIC2":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="License 格式非法（必须为 Ed25519 格式 EPILIC2.<payload>.<signature>）",
        )
    _, payload_b64, sig_b64 = parts
    try:
        sig_bytes = _b64url_decode(sig_b64)
        pub = _get_ed25519_public_key()
        pub.verify(sig_bytes, payload_b64.encode("ascii"))
    except (InvalidSignature, ValueError, Exception) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ed25519 非对称公钥验签失败：License 已被篡改或签发源不匹配",
        ) from exc

    try:
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="License 载荷解析失败"
        ) from exc

    exp_str = payload.get("expires_at")
    if exp_str:
        exp_dt = datetime.fromisoformat(exp_str)
        if exp_dt.tzinfo is None:
            exp_dt = exp_dt.replace(tzinfo=UTC)
        if datetime.now(UTC) > exp_dt:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"License 已于 {exp_str[:10]} 过期，请联系商务续期",
            )
    payload["public_key_fp"] = get_license_public_key_b64()[:16]
    return payload


async def get_or_bootstrap_primary_org(db: AsyncSession, user: User) -> Organization:
    # Return user's membership org, or first existing org, or auto-create a default workspace org
    stmt = (
        select(Organization)
        .join(OrganizationMember, OrganizationMember.org_id == Organization.id)
        .where(OrganizationMember.user_id == user.id)
        .order_by(Organization.created_at.asc())
        .limit(1)
    )
    org = (await db.execute(stmt)).scalar_one_or_none()
    if org is not None:
        return org

    any_org = (
        await db.execute(select(Organization).order_by(Organization.created_at.asc()).limit(1))
    ).scalar_one_or_none()
    if any_org is not None:
        db.add(OrganizationMember(org_id=any_org.id, user_id=user.id, org_role=user.role.value))
        await db.commit()
        return any_org

    spec = PLAN_CATALOG[PlanTier.TEAM]
    org = Organization(
        name="Acme Robotics Inc.",
        slug="acme-robotics",
        plan_tier=PlanTier.TEAM,
        seat_limit=spec.seat_limit,
        storage_gb_limit=spec.storage_gb_limit,
        ai_quota_monthly=spec.ai_quota_monthly,
    )
    db.add(org)
    await db.flush()
    db.add(OrganizationMember(org_id=org.id, user_id=user.id, org_role="owner"))
    await db.commit()
    await db.refresh(org)
    return org


async def create_organization(
    db: AsyncSession, req: OrganizationCreate, owner: User
) -> Organization:
    dup = (
        await db.execute(select(Organization).where(Organization.slug == req.slug))
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"租户标识已存在: {req.slug}")

    spec = PLAN_CATALOG[req.plan_tier]
    org = Organization(
        name=req.name.strip(),
        slug=req.slug.strip(),
        plan_tier=req.plan_tier,
        seat_limit=spec.seat_limit,
        storage_gb_limit=spec.storage_gb_limit,
        ai_quota_monthly=spec.ai_quota_monthly,
    )
    db.add(org)
    await db.flush()
    db.add(OrganizationMember(org_id=org.id, user_id=owner.id, org_role="owner"))
    db.add(
        Project(
            org_id=org.id,
            name="默认具身项目",
            slug="default-project",
            description="系统初始化的默认机器人数据项目",
        )
    )
    await db.commit()
    await db.refresh(org)
    return org


async def list_projects(db: AsyncSession, org_id: str) -> list[Project]:
    res = await db.execute(
        select(Project).where(Project.org_id == org_id).order_by(Project.created_at.desc())
    )
    return list(res.scalars().all())


async def create_project(db: AsyncSession, org_id: str, req: ProjectCreate) -> Project:
    dup = (
        await db.execute(
            select(Project).where(Project.org_id == org_id, Project.slug == req.slug)
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"项目标识已存在: {req.slug}")

    proj = Project(
        org_id=org_id,
        name=req.name.strip(),
        slug=req.slug.strip(),
        description=req.description.strip(),
        default_robot_type=req.default_robot_type.strip(),
    )
    db.add(proj)
    await db.commit()
    await db.refresh(proj)
    return proj


async def list_devices(db: AsyncSession, org_id: str) -> list[Device]:
    res = await db.execute(
        select(Device).where(Device.org_id == org_id).order_by(Device.created_at.desc())
    )
    return list(res.scalars().all())


async def register_device(db: AsyncSession, org_id: str, req: DeviceCreate) -> Device:
    dup = (
        await db.execute(
            select(Device).where(
                Device.org_id == org_id, Device.serial_number == req.serial_number.strip()
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"机台序列号已注册: {req.serial_number}",
        )

    dev = Device(
        org_id=org_id,
        project_id=req.project_id,
        serial_number=req.serial_number.strip(),
        name=req.name.strip(),
        robot_model=req.robot_model.strip(),
        firmware_version=req.firmware_version.strip(),
        status=DeviceStatus.ONLINE,
        last_seen_at=datetime.now(UTC),
    )
    db.add(dev)
    await db.commit()
    await db.refresh(dev)
    return dev


async def record_device_heartbeat(db: AsyncSession, device_id: str, org_id: str) -> Device:
    dev = (
        await db.execute(select(Device).where(Device.id == device_id, Device.org_id == org_id))
    ).scalar_one_or_none()
    if dev is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="机台不存在")
    dev.status = DeviceStatus.ONLINE
    dev.last_seen_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(dev)
    return dev


async def create_api_key(
    db: AsyncSession, org_id: str, user: User, req: ApiKeyCreate
) -> tuple[ApiKey, str]:
    raw_secret = f"epi_live_{secrets.token_hex(20)}"
    key_prefix = raw_secret[:16]
    key_hash = hashlib.sha256(raw_secret.encode("utf-8")).hexdigest()
    expires_at = (
        datetime.now(UTC) + timedelta(days=req.expires_in_days) if req.expires_in_days else None
    )

    row = ApiKey(
        org_id=org_id,
        user_id=user.id,
        name=req.name.strip(),
        key_prefix=key_prefix,
        key_hash=key_hash,
        scopes=req.scopes,
        expires_at=expires_at,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row, raw_secret


async def list_api_keys(db: AsyncSession, org_id: str) -> list[ApiKey]:
    res = await db.execute(
        select(ApiKey).where(ApiKey.org_id == org_id).order_by(ApiKey.created_at.desc())
    )
    return list(res.scalars().all())


async def revoke_api_key(db: AsyncSession, key_id: str, org_id: str) -> ApiKey:
    row = (
        await db.execute(select(ApiKey).where(ApiKey.id == key_id, ApiKey.org_id == org_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="API Key 不存在")
    row.revoked_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(row)
    return row


async def get_billing_summary(db: AsyncSession, org: Organization) -> BillingSummaryResponse:
    period = datetime.now(UTC).strftime("%Y-%m")

    seats_used = int(
        (
            await db.execute(
                select(func.count(OrganizationMember.id)).where(
                    OrganizationMember.org_id == org.id
                )
            )
        ).scalar_one()
    )
    devices_count = int(
        (
            await db.execute(select(func.count(Device.id)).where(Device.org_id == org.id))
        ).scalar_one()
    )
    episodes_count = int((await db.execute(select(func.count(Episode.id)))).scalar_one())
    ai_calls_used = int((await db.execute(select(func.count(AgentTrace.id)))).scalar_one())

    uploaded_bytes = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(UploadSession.total_size), 0)).where(
                    UploadSession.status == UploadStatus.COMPLETED
                )
            )
        ).scalar_one()
    )
    # Include baseline storage estimate for seeded episodes (~1.8 MB/episode) + uploaded bytes
    storage_bytes_total = uploaded_bytes + episodes_count * 1_800_000
    storage_gb_used = round(storage_bytes_total / (1024**3), 3)

    spec = PLAN_CATALOG[org.plan_tier]
    if org.plan_tier == PlanTier.ENTERPRISE:
        est_cny = spec.price_cny_monthly
    else:
        overage_gb = max(storage_gb_used - org.storage_gb_limit, 0.0)
        est_cny = int(spec.price_cny_monthly * max(seats_used, 1) + overage_gb * 0.6)

    license_info: dict[str, Any] | None = None
    if org.license_key:
        try:
            license_info = verify_enterprise_license(org.license_key)
        except HTTPException:
            license_info = {"error": "license_invalid_or_expired"}

    org_out = OrganizationOut.model_validate(org)
    org_out.has_license = bool(org.license_key)

    return BillingSummaryResponse(
        organization=org_out,
        usage=UsageQuotaSummary(
            billing_period=period,
            seats_used=seats_used,
            seat_limit=org.seat_limit,
            storage_gb_used=storage_gb_used,
            storage_gb_limit=org.storage_gb_limit,
            ai_calls_used=ai_calls_used,
            ai_quota_monthly=org.ai_quota_monthly,
            devices_count=devices_count,
            episodes_count=episodes_count,
            estimated_monthly_cny=est_cny,
        ),
        plans=list(PLAN_CATALOG.values()),
        license_info=license_info,
    )


async def change_org_plan(db: AsyncSession, org: Organization, target_tier: PlanTier) -> Organization:
    spec = PLAN_CATALOG[target_tier]
    org.plan_tier = target_tier
    org.seat_limit = spec.seat_limit
    org.storage_gb_limit = spec.storage_gb_limit
    org.ai_quota_monthly = spec.ai_quota_monthly
    db.add(
        UsageRecord(
            org_id=org.id,
            metric_type="plan_change",
            quantity=float(spec.price_cny_monthly),
            billing_period=datetime.now(UTC).strftime("%Y-%m"),
            metadata_json={"target_tier": target_tier.value},
        )
    )
    await db.commit()
    await db.refresh(org)
    return org


async def activate_license(
    db: AsyncSession, org: Organization, license_key: str
) -> tuple[Organization, dict[str, Any]]:
    payload = verify_enterprise_license(license_key)
    org.license_key = license_key.strip()
    org.plan_tier = PlanTier.ENTERPRISE
    org.seat_limit = int(payload.get("max_seats", 500))
    org.storage_gb_limit = float(payload.get("storage_gb", 50000.0))
    org.ai_quota_monthly = 100000
    await db.commit()
    await db.refresh(org)
    return org, payload


async def create_checkout_invoice(
    db: AsyncSession, org: Organization, req: CheckoutRequest
) -> tuple[InvoiceOut, BillingSummaryResponse]:
    spec = PLAN_CATALOG[req.plan_tier]
    period = datetime.now(UTC).strftime("%Y-%m")
    seats = max(req.seats, 1)
    amount_cny = (
        spec.price_cny_monthly
        if req.plan_tier in (PlanTier.FREE, PlanTier.ENTERPRISE)
        else spec.price_cny_monthly * seats
    )
    invoice_no = f"INV-{period.replace('-', '')}-{secrets.token_hex(3).upper()}"

    org.plan_tier = req.plan_tier
    org.seat_limit = max(spec.seat_limit, seats)
    org.storage_gb_limit = spec.storage_gb_limit
    org.ai_quota_monthly = spec.ai_quota_monthly

    rec = UsageRecord(
        org_id=org.id,
        metric_type="invoice",
        quantity=float(amount_cny),
        billing_period=period,
        metadata_json={
            "invoice_no": invoice_no,
            "plan_tier": req.plan_tier.value,
            "payment_channel": req.payment_channel,
            "seats": seats,
            "status": "paid",
        },
    )
    db.add(rec)
    await db.commit()
    await db.refresh(org)
    await db.refresh(rec)

    inv = InvoiceOut(
        id=rec.id,
        invoice_no=invoice_no,
        billing_period=period,
        plan_tier=req.plan_tier,
        payment_channel=req.payment_channel,
        seats=seats,
        amount_cny=amount_cny,
        status="paid",
        created_at=rec.created_at,
    )
    summary = await get_billing_summary(db, org)
    return inv, summary


async def list_invoices(db: AsyncSession, org_id: str) -> list[InvoiceOut]:
    res = await db.execute(
        select(UsageRecord)
        .where(UsageRecord.org_id == org_id, UsageRecord.metric_type == "invoice")
        .order_by(UsageRecord.created_at.desc())
        .limit(50)
    )
    out: list[InvoiceOut] = []
    for rec in res.scalars().all():
        meta = rec.metadata_json or {}
        tier_raw = str(meta.get("plan_tier", "team"))
        try:
            tier = PlanTier(tier_raw)
        except ValueError:
            tier = PlanTier.TEAM
        out.append(
            InvoiceOut(
                id=rec.id,
                invoice_no=str(meta.get("invoice_no", f"INV-{rec.id[:8].upper()}")),
                billing_period=rec.billing_period,
                plan_tier=tier,
                payment_channel=str(meta.get("payment_channel", "alipay")),
                seats=int(meta.get("seats", 1)),
                amount_cny=int(round(rec.quantity)),
                status=str(meta.get("status", "paid")),
                created_at=rec.created_at,
            )
        )
    return out


async def export_audit_logs_rows(db: AsyncSession) -> list[dict[str, Any]]:
    stmt = (
        select(AuditLog, Episode.episode_code, User.email)
        .join(Episode, Episode.id == AuditLog.episode_id)
        .outerjoin(User, User.id == AuditLog.actor_id)
        .order_by(AuditLog.created_at.desc())
        .limit(500)
    )
    rows = (await db.execute(stmt)).all()
    items: list[dict[str, Any]] = []
    for log, ep_code, email in rows:
        items.append(
            {
                "id": log.id,
                "created_at": log.created_at.isoformat(),
                "episode_code": ep_code,
                "actor_email": email or "system",
                "actor_role": log.actor_role.value,
                "action": log.action,
                "from_status": log.from_status.value if log.from_status else "",
                "to_status": log.to_status.value if log.to_status else "",
                "reason": log.reason,
            }
        )
    return items


def audit_rows_to_csv(rows: list[dict[str, Any]]) -> str:
    buf = io.StringIO()
    fieldnames = [
        "id",
        "created_at",
        "episode_code",
        "actor_email",
        "actor_role",
        "action",
        "from_status",
        "to_status",
        "reason",
    ]
    writer = csv.DictWriter(buf, fieldnames=fieldnames)
    writer.writeheader()
    for r in rows:
        writer.writerow(r)
    return buf.getvalue()


def verify_stripe_signature(payload: bytes, sig_header: str | None) -> None:
    """Verifies Stripe-Signature header (`t=<ts>,v1=<hmac_sha256>`) using constant-time digest."""
    if not sig_header:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="缺少 Stripe-Signature 签名头",
        )
    parts: dict[str, str] = {}
    for item in sig_header.split(","):
        if "=" in item:
            k, v = item.strip().split("=", 1)
            parts[k] = v
    ts = parts.get("t")
    v1 = parts.get("v1")
    if not ts or not v1:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Stripe-Signature 格式非法",
        )
    secret = get_settings().stripe_webhook_secret.encode("utf-8")
    signed_payload = f"{ts}.".encode("ascii") + payload
    expected = hmac.new(secret, signed_payload, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, v1):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Stripe Webhook 签名验签失败",
        )


async def handle_stripe_webhook(
    db: AsyncSession, payload: bytes, sig_header: str | None
) -> dict[str, Any]:
    verify_stripe_signature(payload, sig_header)
    try:
        event = json.loads(payload.decode("utf-8"))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Webhook JSON 解析失败"
        ) from exc

    event_id = str(event.get("id") or "")
    event_type = str(event.get("type") or "")
    data_obj = (event.get("data") or {}).get("object") or {}

    if not event_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="缺少事件 ID")

    # Idempotency check across previously processed Stripe events
    existing_recs = (
        await db.execute(select(UsageRecord).where(UsageRecord.metric_type == "invoice"))
    ).scalars().all()
    for rec in existing_recs:
        if (rec.metadata_json or {}).get("stripe_event_id") == event_id:
            return {
                "received": True,
                "idempotent_replay": True,
                "event_id": event_id,
                "invoice_no": (rec.metadata_json or {}).get("invoice_no"),
            }

    if event_type in ("checkout.session.completed", "invoice.paid"):
        meta = data_obj.get("metadata") or {}
        org_slug = str(meta.get("org_slug") or "acme-robotics")
        tier_raw = str(meta.get("plan_tier") or "team")
        seats = max(int(meta.get("seats", 5)), 1)
        try:
            plan_tier = PlanTier(tier_raw)
        except ValueError:
            plan_tier = PlanTier.TEAM

        org = (
            await db.execute(select(Organization).where(Organization.slug == org_slug))
        ).scalar_one_or_none()
        if org is None:
            org = (
                await db.execute(select(Organization).order_by(Organization.created_at.asc()).limit(1))
            ).scalar_one_or_none()

        if org is not None:
            spec = PLAN_CATALOG[plan_tier]
            period = datetime.now(UTC).strftime("%Y-%m")
            amount_cny = int(
                data_obj.get("amount_total", spec.price_cny_monthly * seats * 100) // 100
            )
            invoice_no = f"INV-{period.replace('-', '')}-{secrets.token_hex(3).upper()}"
            org.plan_tier = plan_tier
            org.seat_limit = max(spec.seat_limit, seats)
            org.storage_gb_limit = spec.storage_gb_limit
            org.ai_quota_monthly = spec.ai_quota_monthly
            db.add(
                UsageRecord(
                    org_id=org.id,
                    metric_type="invoice",
                    quantity=float(amount_cny),
                    billing_period=period,
                    metadata_json={
                        "invoice_no": invoice_no,
                        "stripe_event_id": event_id,
                        "plan_tier": plan_tier.value,
                        "payment_channel": "stripe",
                        "seats": seats,
                        "status": "paid",
                    },
                )
            )
            await db.commit()
            return {
                "received": True,
                "idempotent_replay": False,
                "event_id": event_id,
                "org_slug": org.slug,
                "plan_tier": plan_tier.value,
                "invoice_no": invoice_no,
            }

    return {"received": True, "idempotent_replay": False, "event_id": event_id}
