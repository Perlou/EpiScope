from __future__ import annotations

from sqlalchemy import select

from app.models.tenant import Organization, UsageRecord
from app.services.quota_service import current_billing_period


async def test_ai_quota_metering_402_gate_and_plan_upgrade_unlock(test_ctx: dict) -> None:
    """Proves full loop: register Free org -> accurate 0 baseline -> Copilot/Search/VLM meter
    -> hitting ai_quota_monthly returns 402 -> upgrading to Pro immediately unlocks AI calls.
    """
    client = test_ctx["client"]
    session_factory = test_ctx["session_factory"]

    # 1. Self-serve register a brand-new isolated Free org (50 AI calls / 10 GB storage / 2 seats)
    r_reg = await client.post(
        "/api/v1/auth/register",
        json={
            "org_name": "Quota Test Robotics",
            "username": "quota_founder",
            "email": "founder@quotatest.dev",
            "password": "Password123!",
            "plan_tier": "free",
        },
    )
    assert r_reg.status_code == 201
    hdr = {"Authorization": f"Bearer {r_reg.json()['access_token']}"}

    # 2. Brand-new org MUST see 0 episodes, 0 AI calls, 0 storage (no cross-tenant leakage!)
    r_q0 = await client.get("/api/v1/auth/quota", headers=hdr)
    assert r_q0.status_code == 200
    q0 = r_q0.json()
    assert q0["plan_tier"] == "free"
    assert q0["episodes_count"] == 0
    assert q0["ai_calls_used"] == 0
    assert q0["ai_quota_monthly"] == 50
    assert q0["ai_calls_remaining"] == 50
    assert q0["storage_gb_used"] == 0.0

    # Billing summary must match /auth/quota 100%
    r_bill0 = await client.get("/api/v1/enterprise/billing/summary", headers=hdr)
    assert r_bill0.status_code == 200
    assert r_bill0.json()["usage"]["episodes_count"] == 0
    assert r_bill0.json()["usage"]["ai_calls_used"] == 0

    # 3. Call EpiCopilot once + Visual Search once -> ai_calls_used MUST increment to 2
    r_chat = await client.post(
        "/api/v1/agent/chat",
        headers=hdr,
        json={"message": "列出当前组织异常轨迹", "episode_id": None, "history": []},
    )
    assert r_chat.status_code == 200

    r_search = await client.post(
        "/api/v1/vision/search",
        headers=hdr,
        json={"query": "抓取失败", "top_k": 3},
    )
    assert r_search.status_code == 200
    # Cross-tenant isolation: isolated org with 0 episodes MUST get 0 search hits!
    assert r_search.json()["hits"] == []

    r_q2 = await client.get("/api/v1/auth/quota", headers=hdr)
    assert r_q2.status_code == 200
    assert r_q2.json()["ai_calls_used"] == 2
    assert r_q2.json()["ai_calls_remaining"] == 48

    # 4. Lower org ai_quota_monthly to 2 (exhausted) -> Copilot & Search MUST fail with HTTP 402!
    org_id = q0["org_id"]
    async with session_factory() as db:
        org = (await db.execute(select(Organization).where(Organization.id == org_id))).scalar_one()
        org.ai_quota_monthly = 2
        await db.commit()

    r_blocked_chat = await client.post(
        "/api/v1/agent/chat",
        headers=hdr,
        json={"message": "超额调用应被拦截", "episode_id": None, "history": []},
    )
    assert r_blocked_chat.status_code == 402
    assert r_blocked_chat.headers.get("x-quota-exceeded") == "ai_quota_monthly"
    assert "AI 额度已用尽" in r_blocked_chat.json()["detail"]

    r_blocked_search = await client.post(
        "/api/v1/vision/search",
        headers=hdr,
        json={"query": "夹爪打滑", "top_k": 3},
    )
    assert r_blocked_search.status_code == 402

    # 5. Upgrade plan to Pro (500 AI calls/mo) -> AI endpoints IMMEDIATELY unlock!
    r_up = await client.post(
        "/api/v1/enterprise/billing/plan",
        headers=hdr,
        json={"plan_tier": "pro"},
    )
    assert r_up.status_code == 200
    assert r_up.json()["usage"]["ai_quota_monthly"] == 500

    r_unlocked = await client.post(
        "/api/v1/vision/search",
        headers=hdr,
        json={"query": "夹爪打滑", "top_k": 3},
    )
    assert r_unlocked.status_code == 200
    r_q3 = await client.get("/api/v1/auth/quota", headers=hdr)
    assert r_q3.json()["ai_calls_used"] == 3


async def test_storage_quota_402_gate_and_cross_tenant_qa_vision_isolation(
    test_ctx: dict,
) -> None:
    """Proves storage quota blocks oversized multipart init with 402, and cross-tenant QA & Vision
    endpoints strictly return 404.
    """
    client = test_ctx["client"]
    tokens = test_ctx["tokens"]
    admin_hdr = {"Authorization": f"Bearer {tokens['admin']}"}

    # Grab an episode owned by Acme (org A)
    r_eps = await client.get("/api/v1/episodes", headers=admin_hdr)
    assert r_eps.status_code == 200
    acme_ep_id = r_eps.json()["items"][0]["id"]

    # Register Org B (Free plan: 10 GB storage limit)
    r_reg = await client.post(
        "/api/v1/auth/register",
        json={
            "org_name": "Tenant B Storage Test",
            "username": "tenant_b_admin",
            "email": "admin@tenantb.dev",
            "password": "Password123!",
            "plan_tier": "free",
        },
    )
    assert r_reg.status_code == 201
    b_hdr = {"Authorization": f"Bearer {r_reg.json()['access_token']}"}

    # 1. Cross-tenant QA status, annotations, audit logs, and VLM QA MUST return 404
    r_qa_status = await client.post(
        f"/api/v1/episodes/{acme_ep_id}/status",
        headers=b_hdr,
        json={"target_status": "in_review"},
    )
    assert r_qa_status.status_code == 404

    r_qa_ann = await client.get(f"/api/v1/episodes/{acme_ep_id}/annotations", headers=b_hdr)
    assert r_qa_ann.status_code == 404

    r_vlm = await client.post(
        f"/api/v1/vision/episodes/{acme_ep_id}/vlm-qa",
        headers=b_hdr,
        json={"sample_fps": 1.0, "auto_create_annotations": False},
    )
    assert r_vlm.status_code == 404

    # 2. Oversized upload (> 10 GB Free storage quota) MUST be rejected with HTTP 402
    r_big_upload = await client.post(
        "/api/v1/uploads/multipart/init",
        headers=b_hdr,
        json={
            "filename": "huge_12gb_recording.parquet",
            "total_size": 12 * 1024 * 1024 * 1024,  # 12 GB > 10 GB Free limit
            "chunk_size": 4 * 1024 * 1024,
            "episode_code": "EP-HUGE-01",
            "dataset_name": "b/dataset",
            "robot_type": "franka_panda",
            "task_name": "超额存储拦截测试",
            "fps": 30.0,
        },
    )
    assert r_big_upload.status_code == 402
    assert r_big_upload.headers.get("x-quota-exceeded") == "storage_gb_limit"
    assert "云存储额度不足" in r_big_upload.json()["detail"]

    # Sanity check billing period helper format
    assert len(current_billing_period()) == 7
    assert UsageRecord.__tablename__ == "usage_records"
