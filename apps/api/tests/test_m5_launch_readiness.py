import hashlib
import hmac
import json
import sys
import time
from pathlib import Path

import pytest

from app.core.config import get_settings


@pytest.mark.asyncio
async def test_self_serve_registration_creates_isolated_org(test_ctx) -> None:
    client = test_ctx["client"]

    # 1. Register a brand-new external SaaS customer
    reg_res = await client.post(
        "/api/v1/auth/register",
        json={
            "email": "founder@starrobot.ai",
            "password": "StrongPassword123!",
            "username": "星辰机器人创始人",
            "org_name": "StarRobot Embodied Labs",
            "plan_tier": "pro",
        },
    )
    assert reg_res.status_code == 201
    body = reg_res.json()
    assert body["user"]["role"] == "admin"
    new_hdr = {"Authorization": f"Bearer {body['access_token']}"}

    # 2. Verify their primary org is their own newly created org
    org_res = await client.get("/api/v1/enterprise/orgs", headers=new_hdr)
    assert org_res.status_code == 200
    assert org_res.json()["primary"]["name"] == "StarRobot Embodied Labs"
    assert org_res.json()["primary"]["plan_tier"] == "pro"

    # 3. Duplicate email must fail with 409
    dup_res = await client.post(
        "/api/v1/auth/register",
        json={
            "email": "founder@starrobot.ai",
            "password": "StrongPassword123!",
            "username": "重复账号",
            "org_name": "Other Corp",
        },
    )
    assert dup_res.status_code == 409


@pytest.mark.asyncio
async def test_commercial_checkout_invoices_and_audit_export(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}
    reviewer_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['reviewer']}"}

    # 1. Admin checks out Team plan (8 seats via Alipay)
    chk_res = await client.post(
        "/api/v1/enterprise/billing/checkout",
        headers=admin_hdr,
        json={"plan_tier": "team", "payment_channel": "alipay", "seats": 8},
    )
    assert chk_res.status_code == 200
    chk_body = chk_res.json()
    inv = chk_body["invoice"]
    assert inv["invoice_no"].startswith("INV-")
    assert inv["amount_cny"] == 499 * 8
    assert inv["status"] == "paid"
    assert chk_body["billing"]["organization"]["plan_tier"] == "team"

    # 2. List invoices contains the new paid invoice
    list_inv = await client.get("/api/v1/enterprise/billing/invoices", headers=admin_hdr)
    assert list_inv.status_code == 200
    assert any(i["invoice_no"] == inv["invoice_no"] for i in list_inv.json())

    # 3. Compliance audit log export (CSV + JSON) + RBAC check
    forbid = await client.get(
        "/api/v1/enterprise/audit-logs/export?fmt=csv", headers=reviewer_hdr
    )
    assert forbid.status_code == 403

    csv_res = await client.get(
        "/api/v1/enterprise/audit-logs/export?fmt=csv", headers=admin_hdr
    )
    assert csv_res.status_code == 200
    assert "text/csv" in csv_res.headers["content-type"]
    assert "episode_code" in csv_res.text

    json_res = await client.get(
        "/api/v1/enterprise/audit-logs/export?fmt=json", headers=admin_hdr
    )
    assert json_res.status_code == 200
    assert "items" in json_res.json()


@pytest.mark.asyncio
async def test_stripe_webhook_hmac_verification_and_idempotency(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # Ensure primary org exists
    org_res = await client.get("/api/v1/enterprise/orgs", headers=admin_hdr)
    org_slug = org_res.json()["primary"]["slug"]

    payload_dict = {
        "id": "evt_test_stripe_001",
        "type": "checkout.session.completed",
        "data": {
            "object": {
                "amount_total": 499000,
                "metadata": {"org_slug": org_slug, "plan_tier": "team", "seats": 10},
            }
        },
    }
    raw_bytes = json.dumps(payload_dict).encode("utf-8")
    ts = str(int(time.time()))
    secret = get_settings().stripe_webhook_secret.encode("utf-8")
    sig = hmac.new(secret, f"{ts}.".encode("ascii") + raw_bytes, hashlib.sha256).hexdigest()

    # 1. Invalid signature must be rejected (400)
    bad = await client.post(
        "/api/v1/enterprise/webhooks/stripe",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "Stripe-Signature": f"t={ts},v1=deadbeef"},
    )
    assert bad.status_code == 400

    # 2. Valid HMAC signature settles invoice & upgrades org
    ok = await client.post(
        "/api/v1/enterprise/webhooks/stripe",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "Stripe-Signature": f"t={ts},v1={sig}"},
    )
    assert ok.status_code == 200
    body = ok.json()
    assert body["received"] is True
    assert body["idempotent_replay"] is False
    assert body["invoice_no"].startswith("INV-")

    # 3. Replay of same event_id must be idempotent
    replay = await client.post(
        "/api/v1/enterprise/webhooks/stripe",
        content=raw_bytes,
        headers={"Content-Type": "application/json", "Stripe-Signature": f"t={ts},v1={sig}"},
    )
    assert replay.status_code == 200
    assert replay.json()["idempotent_replay"] is True
    assert replay.json()["invoice_no"] == body["invoice_no"]


def test_episcope_sdk_cli_parser() -> None:
    sdk_root = Path(__file__).resolve().parents[3] / "packages" / "episcope-sdk"
    if str(sdk_root) not in sys.path:
        sys.path.insert(0, str(sdk_root))
    from episcope.cli import build_parser

    parser = build_parser()
    args = parser.parse_args(["search", "夹爪滑脱", "--top-k", "3"])
    assert args.command == "search"
    assert args.query == "夹爪滑脱"
    assert args.top_k == 3
