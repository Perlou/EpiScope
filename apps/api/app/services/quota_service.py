"""Unified multi-tenant Quota Metering & Enforcement Engine (AI calls, Storage GB, Seats).

Single source of truth shared by:
- EpiCopilot (`/api/v1/agent/chat`)
- VLM Vision QA (`/api/v1/vision/episodes/{id}/vlm-qa`)
- Visual Semantic Search (`/api/v1/vision/search`)
- Multipart Upload (`/api/v1/uploads/multipart/init`)
- Enterprise Billing Summary (`/api/v1/enterprise/billing/summary`)
- Auth Session Quota (`/api/v1/auth/me` & `/api/v1/auth/quota`)
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.episode import Episode
from app.models.tenant import Device, Organization, OrganizationMember, UsageRecord
from app.models.upload import UploadSession, UploadStatus
from app.models.user import User

AI_METRIC_TYPES = ("ai_copilot", "vlm_qa_job", "visual_search")


def current_billing_period() -> str:
    return datetime.now(UTC).strftime("%Y-%m")


@dataclass(slots=True)
class OrgQuotaSnapshot:
    org_id: str
    org_name: str
    org_slug: str
    plan_tier: str
    billing_period: str
    seats_used: int
    seat_limit: int
    storage_bytes_used: int
    storage_gb_used: float
    storage_gb_limit: float
    ai_calls_used: int
    ai_quota_monthly: int
    devices_count: int
    episodes_count: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "org_id": self.org_id,
            "org_name": self.org_name,
            "org_slug": self.org_slug,
            "plan_tier": self.plan_tier,
            "billing_period": self.billing_period,
            "seats_used": self.seats_used,
            "seat_limit": self.seat_limit,
            "storage_gb_used": self.storage_gb_used,
            "storage_gb_limit": self.storage_gb_limit,
            "ai_calls_used": self.ai_calls_used,
            "ai_quota_monthly": self.ai_quota_monthly,
            "ai_calls_remaining": max(self.ai_quota_monthly - self.ai_calls_used, 0),
            "devices_count": self.devices_count,
            "episodes_count": self.episodes_count,
        }


async def is_default_legacy_org(db: AsyncSession, org: Organization) -> bool:
    """True only for the default seeded Acme org so legacy unscoped seed rows count accurately."""
    return org.slug == "acme-robotics"


async def get_org_quota_snapshot(
    db: AsyncSession,
    org: Organization,
    *,
    period: str | None = None,
) -> OrgQuotaSnapshot:
    billing_period = period or current_billing_period()
    include_legacy = await is_default_legacy_org(db, org)

    member_user_ids = list(
        (
            await db.execute(
                select(OrganizationMember.user_id).where(OrganizationMember.org_id == org.id)
            )
        )
        .scalars()
        .all()
    )
    seats_used = len(member_user_ids)

    devices_count = int(
        (
            await db.execute(select(func.count(Device.id)).where(Device.org_id == org.id))
        ).scalar_one()
    )

    ep_filter = (
        or_(Episode.org_id == org.id, Episode.org_id.is_(None))
        if include_legacy
        else (Episode.org_id == org.id)
    )
    episodes_count = int(
        (await db.execute(select(func.count(Episode.id)).where(ep_filter))).scalar_one()
    )

    ai_calls_used = int(
        (
            await db.execute(
                select(func.count(UsageRecord.id)).where(
                    UsageRecord.org_id == org.id,
                    UsageRecord.billing_period == billing_period,
                    UsageRecord.metric_type.in_(AI_METRIC_TYPES),
                )
            )
        ).scalar_one()
    )

    uploaded_bytes = 0
    if member_user_ids:
        uploaded_bytes = int(
            (
                await db.execute(
                    select(func.coalesce(func.sum(UploadSession.total_size), 0)).where(
                        UploadSession.status == UploadStatus.COMPLETED,
                        UploadSession.user_id.in_(member_user_ids),
                    )
                )
            ).scalar_one()
        )

    storage_bytes_total = uploaded_bytes + episodes_count * 1_800_000
    storage_gb_used = round(storage_bytes_total / (1024**3), 4)

    return OrgQuotaSnapshot(
        org_id=org.id,
        org_name=org.name,
        org_slug=org.slug,
        plan_tier=org.plan_tier.value,
        billing_period=billing_period,
        seats_used=seats_used,
        seat_limit=org.seat_limit,
        storage_bytes_used=storage_bytes_total,
        storage_gb_used=storage_gb_used,
        storage_gb_limit=org.storage_gb_limit,
        ai_calls_used=ai_calls_used,
        ai_quota_monthly=org.ai_quota_monthly,
        devices_count=devices_count,
        episodes_count=episodes_count,
    )


async def resolve_user_primary_org(db: AsyncSession, user: User) -> Organization:
    from app.services import enterprise_service

    return await enterprise_service.get_or_bootstrap_primary_org(db, user)


async def enforce_ai_quota(
    db: AsyncSession,
    user: User,
    *,
    feature: str,
) -> tuple[Organization, OrgQuotaSnapshot]:
    """Blocks AI invocation with HTTP 402 Payment Required when monthly org AI quota is exhausted."""
    org = await resolve_user_primary_org(db, user)
    snap = await get_org_quota_snapshot(db, org)
    if snap.ai_calls_used >= snap.ai_quota_monthly:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=(
                f"本月 AI 额度已用尽（{snap.ai_calls_used}/{snap.ai_quota_monthly} 次，"
                f"当前套餐 {org.plan_tier.value}，功能 {feature}），请前往「企业中心 → 套餐计费」升级套餐"
            ),
            headers={"X-Quota-Exceeded": "ai_quota_monthly"},
        )
    return org, snap


async def record_ai_usage(
    db: AsyncSession,
    org_id: str,
    *,
    feature: str,
    user_id: str,
    metadata: dict[str, Any] | None = None,
    commit: bool = True,
) -> UsageRecord:
    """Persists a metered AI call UsageRecord scoped to org_id & current YYYY-MM billing period."""
    rec = UsageRecord(
        org_id=org_id,
        metric_type=feature,
        quantity=1.0,
        billing_period=current_billing_period(),
        metadata_json={"user_id": user_id, **(metadata or {})},
    )
    db.add(rec)
    if commit:
        await db.commit()
    return rec


async def enforce_storage_quota(
    db: AsyncSession,
    user: User,
    *,
    incoming_bytes: int,
) -> tuple[Organization, OrgQuotaSnapshot]:
    """Blocks oversized uploads with HTTP 402 Payment Required when org storage limit would be exceeded."""
    org = await resolve_user_primary_org(db, user)
    snap = await get_org_quota_snapshot(db, org)
    projected_gb = (snap.storage_bytes_used + max(incoming_bytes, 0)) / (1024**3)
    if projected_gb > snap.storage_gb_limit:
        incoming_gb = incoming_bytes / (1024**3)
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=(
                f"组织云存储额度不足（已用 {snap.storage_gb_used:.3f} GB + 本次 "
                f"{incoming_gb:.3f} GB > 套餐上限 {snap.storage_gb_limit} GB），"
                "请升级套餐或挂载 BYOC 自有云存储桶"
            ),
            headers={"X-Quota-Exceeded": "storage_gb_limit"},
        )
    return org, snap
