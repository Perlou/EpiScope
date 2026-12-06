from typing import Any

from fastapi import APIRouter, Depends, Header, Query, Request, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, require_roles
from app.models import Organization, OrganizationMember, User, UserRole
from app.schemas.enterprise import (
    ApiKeyCreate,
    ApiKeyCreatedResponse,
    ApiKeyOut,
    BillingSummaryResponse,
    CheckoutRequest,
    DeviceCreate,
    DeviceOut,
    InvoiceOut,
    LicenseActivateRequest,
    LicenseIssueDemoRequest,
    MemberRoleUpdate,
    OrganizationCreate,
    OrganizationOut,
    OrgInviteCreate,
    OrgInviteOut,
    OrgMemberOut,
    PlanChangeRequest,
    ProjectCreate,
    ProjectOut,
    SsoConfigOut,
    SsoConfigUpdate,
)
from app.services import enterprise_service, sso_team_service

router = APIRouter(prefix="/enterprise", tags=["Enterprise & Billing"])


def _org_out(org: Organization) -> OrganizationOut:
    out = OrganizationOut.model_validate(org)
    out.has_license = bool(org.license_key)
    return out


@router.get("/orgs")
async def list_organizations(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    primary = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    stmt = (
        select(Organization)
        .join(OrganizationMember, OrganizationMember.org_id == Organization.id)
        .where(OrganizationMember.user_id == current_user.id)
        .order_by(Organization.created_at.asc())
    )
    orgs = list((await db.execute(stmt)).scalars().all())
    return {
        "primary": _org_out(primary),
        "items": [_org_out(o) for o in orgs],
    }


@router.post("/orgs", response_model=OrganizationOut, status_code=status.HTTP_201_CREATED)
async def create_organization(
    req: OrganizationCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> OrganizationOut:
    org = await enterprise_service.create_organization(db, req, current_user)
    return _org_out(org)


@router.get("/projects", response_model=list[ProjectOut])
async def list_projects(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[ProjectOut]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    items = await enterprise_service.list_projects(db, org.id)
    return [ProjectOut.model_validate(p) for p in items]


@router.post("/projects", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(
    req: ProjectCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM)),
) -> ProjectOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    proj = await enterprise_service.create_project(db, org.id, req)
    return ProjectOut.model_validate(proj)


@router.get("/devices", response_model=list[DeviceOut])
async def list_devices(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[DeviceOut]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    items = await enterprise_service.list_devices(db, org.id)
    return [DeviceOut.model_validate(d) for d in items]


@router.post("/devices", response_model=DeviceOut, status_code=status.HTTP_201_CREATED)
async def register_device(
    req: DeviceCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM)),
) -> DeviceOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    dev = await enterprise_service.register_device(db, org.id, req)
    return DeviceOut.model_validate(dev)


@router.post("/devices/{device_id}/heartbeat", response_model=DeviceOut)
async def device_heartbeat(
    device_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> DeviceOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    dev = await enterprise_service.record_device_heartbeat(db, device_id, org.id)
    return DeviceOut.model_validate(dev)


@router.get("/api-keys", response_model=list[ApiKeyOut])
async def list_api_keys(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[ApiKeyOut]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    items = await enterprise_service.list_api_keys(db, org.id)
    return [ApiKeyOut.model_validate(k) for k in items]


@router.post(
    "/api-keys", response_model=ApiKeyCreatedResponse, status_code=status.HTTP_201_CREATED
)
async def create_api_key(
    req: ApiKeyCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ApiKeyCreatedResponse:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    row, plaintext = await enterprise_service.create_api_key(db, org.id, current_user, req)
    return ApiKeyCreatedResponse(
        api_key=ApiKeyOut.model_validate(row),
        plaintext_key=plaintext,
    )


@router.post("/api-keys/{key_id}/revoke", response_model=ApiKeyOut)
async def revoke_api_key(
    key_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ApiKeyOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    row = await enterprise_service.revoke_api_key(db, key_id, org.id)
    return ApiKeyOut.model_validate(row)


@router.get("/billing/summary", response_model=BillingSummaryResponse)
async def billing_summary(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> BillingSummaryResponse:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await enterprise_service.get_billing_summary(db, org)


@router.post("/billing/plan", response_model=BillingSummaryResponse)
async def change_plan(
    req: PlanChangeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> BillingSummaryResponse:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    org = await enterprise_service.change_org_plan(db, org, req.plan_tier)
    return await enterprise_service.get_billing_summary(db, org)


@router.post("/license/issue-demo")
async def issue_demo_license(
    req: LicenseIssueDemoRequest,
    _current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> dict[str, Any]:
    token = enterprise_service.sign_enterprise_license(
        org_name=req.org_name,
        max_seats=req.max_seats,
        storage_gb=req.storage_gb,
        valid_days=req.valid_days,
    )
    payload = enterprise_service.verify_enterprise_license(token)
    return {"license_key": token, "payload": payload}


@router.post("/license/activate")
async def activate_license(
    req: LicenseActivateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> dict[str, Any]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    org, payload = await enterprise_service.activate_license(db, org, req.license_key)
    summary = await enterprise_service.get_billing_summary(db, org)
    return {"payload": payload, "billing": summary}


@router.get("/billing/invoices", response_model=list[InvoiceOut])
async def list_invoices(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[InvoiceOut]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await enterprise_service.list_invoices(db, org.id)


@router.post("/billing/checkout")
async def billing_checkout(
    req: CheckoutRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> dict[str, Any]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    invoice, summary = await enterprise_service.create_checkout_invoice(db, org, req)
    return {"invoice": invoice, "billing": summary}


@router.get("/audit-logs/export")
async def export_audit_logs(
    fmt: str = Query(default="csv", pattern=r"^(csv|json)$"),
    db: AsyncSession = Depends(get_db),
    _current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> Any:
    rows = await enterprise_service.export_audit_logs_rows(db)
    if fmt == "json":
        return {"count": len(rows), "items": rows}
    csv_text = enterprise_service.audit_rows_to_csv(rows)
    return Response(
        content="\ufeff" + csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="episcope_audit_logs.csv"'},
    )


@router.post("/webhooks/stripe")
async def stripe_webhook(
    request: Request,
    stripe_signature: str | None = Header(default=None, alias="Stripe-Signature"),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    raw_body = await request.body()
    return await enterprise_service.handle_stripe_webhook(db, raw_body, stripe_signature)


@router.get("/members")
async def list_members(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await sso_team_service.list_org_members_and_invites(db, org.id)


@router.post("/invites", response_model=OrgInviteOut, status_code=status.HTTP_201_CREATED)
async def create_invite(
    req: OrgInviteCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> OrgInviteOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    inv = await sso_team_service.create_org_invite(db, org, current_user, req)
    return OrgInviteOut.model_validate(inv)


@router.patch("/members/{member_id}/role", response_model=OrgMemberOut)
async def change_member_role(
    member_id: str,
    req: MemberRoleUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> OrgMemberOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await sso_team_service.update_member_role(db, org.id, member_id, req.role)


@router.delete("/members/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_member(
    member_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> Response:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    await sso_team_service.remove_org_member(db, org.id, member_id, current_user.id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/sso", response_model=SsoConfigOut)
async def get_sso(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> SsoConfigOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return sso_team_service.get_sso_config(org)


@router.put("/sso", response_model=SsoConfigOut)
async def update_sso(
    req: SsoConfigUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.ADMIN)),
) -> SsoConfigOut:
    org = await enterprise_service.get_or_bootstrap_primary_org(db, current_user)
    return await sso_team_service.update_sso_config(db, org, req)
