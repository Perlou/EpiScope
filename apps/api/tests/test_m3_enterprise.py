import pytest


@pytest.mark.asyncio
async def test_org_projects_and_devices_lifecycle(test_ctx) -> None:
    client = test_ctx["client"]
    headers = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # 1. Bootstrap primary org
    org_res = await client.get("/api/v1/enterprise/orgs", headers=headers)
    assert org_res.status_code == 200
    primary = org_res.json()["primary"]
    assert primary["slug"] == "acme-robotics"

    # 2. Create project
    proj_res = await client.post(
        "/api/v1/enterprise/projects",
        headers=headers,
        json={
            "name": "人形灵巧手抓取",
            "slug": "humanoid-dexterous",
            "description": "多指灵巧手遥操作采集项目",
            "default_robot_type": "humanoid_hand",
        },
    )
    assert proj_res.status_code == 201
    proj_id = proj_res.json()["id"]

    # 3. Register device & send heartbeat
    dev_res = await client.post(
        "/api/v1/enterprise/devices",
        headers=headers,
        json={
            "serial_number": "DEX-RIG-99",
            "name": "灵巧手采集台 99",
            "robot_model": "humanoid_hand",
            "firmware_version": "v3.0.1",
            "project_id": proj_id,
        },
    )
    assert dev_res.status_code == 201
    dev_id = dev_res.json()["id"]
    assert dev_res.json()["status"] == "online"

    hb_res = await client.post(
        f"/api/v1/enterprise/devices/{dev_id}/heartbeat",
        headers=headers,
    )
    assert hb_res.status_code == 200
    assert hb_res.json()["last_seen_at"] is not None

    list_devs = await client.get("/api/v1/enterprise/devices", headers=headers)
    assert list_devs.status_code == 200
    assert any(d["serial_number"] == "DEX-RIG-99" for d in list_devs.json())


@pytest.mark.asyncio
async def test_scoped_api_key_authentication_and_revocation(test_ctx) -> None:
    client = test_ctx["client"]
    jwt_headers = {"Authorization": f"Bearer {test_ctx['tokens']['algorithm']}"}

    # Issue a Scoped API Key
    create_res = await client.post(
        "/api/v1/enterprise/api-keys",
        headers=jwt_headers,
        json={
            "name": "CI Training Pipeline Key",
            "scopes": ["episodes:read", "datasets:read"],
            "expires_in_days": 30,
        },
    )
    assert create_res.status_code == 201
    body = create_res.json()
    plaintext = body["plaintext_key"]
    key_id = body["api_key"]["id"]
    assert plaintext.startswith("epi_live_")

    # Authenticate via X-API-Key header
    ep_x = await client.get("/api/v1/episodes", headers={"X-API-Key": plaintext})
    assert ep_x.status_code == 200

    # Authenticate via Authorization: Bearer epi_live_...
    ep_b = await client.get(
        "/api/v1/episodes",
        headers={"Authorization": f"Bearer {plaintext}"},
    )
    assert ep_b.status_code == 200

    # Verify last_used_at was populated
    keys_res = await client.get("/api/v1/enterprise/api-keys", headers=jwt_headers)
    assert keys_res.status_code == 200
    matched = [k for k in keys_res.json() if k["id"] == key_id]
    assert len(matched) == 1
    assert matched[0]["last_used_at"] is not None

    # Revoke key and verify 401
    rev_res = await client.post(
        f"/api/v1/enterprise/api-keys/{key_id}/revoke",
        headers=jwt_headers,
    )
    assert rev_res.status_code == 200
    assert rev_res.json()["revoked_at"] is not None

    denied = await client.get("/api/v1/episodes", headers={"X-API-Key": plaintext})
    assert denied.status_code == 401


@pytest.mark.asyncio
async def test_billing_metering_plan_change_and_offline_license(test_ctx) -> None:
    client = test_ctx["client"]
    admin_headers = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}
    reviewer_headers = {"Authorization": f"Bearer {test_ctx['tokens']['reviewer']}"}

    # 1. Billing summary
    bill_res = await client.get("/api/v1/enterprise/billing/summary", headers=admin_headers)
    assert bill_res.status_code == 200
    bill = bill_res.json()
    assert len(bill["plans"]) == 4
    assert bill["usage"]["episodes_count"] >= 1
    assert bill["usage"]["seats_used"] >= 1

    # 2. Reviewer cannot change plan (RBAC 403)
    forbid = await client.post(
        "/api/v1/enterprise/billing/plan",
        headers=reviewer_headers,
        json={"plan_tier": "pro"},
    )
    assert forbid.status_code == 403

    # 3. Admin switches plan to PRO
    pro_res = await client.post(
        "/api/v1/enterprise/billing/plan",
        headers=admin_headers,
        json={"plan_tier": "pro"},
    )
    assert pro_res.status_code == 200
    assert pro_res.json()["organization"]["plan_tier"] == "pro"
    assert pro_res.json()["organization"]["seat_limit"] == 10

    # 4. Offline Enterprise License signing & activation
    issue_res = await client.post(
        "/api/v1/enterprise/license/issue-demo",
        headers=admin_headers,
        json={
            "org_name": "Acme Embodied AI Corp",
            "max_seats": 250,
            "storage_gb": 80000.0,
            "valid_days": 365,
        },
    )
    assert issue_res.status_code == 200
    lic_key = issue_res.json()["license_key"]
    assert lic_key.startswith("EPILIC2.")

    # Tampered license must be rejected (400)
    tampered = lic_key[:-3] + "XXX"
    bad_res = await client.post(
        "/api/v1/enterprise/license/activate",
        headers=admin_headers,
        json={"license_key": tampered},
    )
    assert bad_res.status_code == 400

    # Valid license activates Enterprise tier with custom seat/storage quotas
    act_res = await client.post(
        "/api/v1/enterprise/license/activate",
        headers=admin_headers,
        json={"license_key": lic_key},
    )
    assert act_res.status_code == 200
    act_body = act_res.json()
    assert act_body["billing"]["organization"]["plan_tier"] == "enterprise"
    assert act_body["billing"]["organization"]["seat_limit"] == 250
    assert act_body["billing"]["organization"]["has_license"] is True
    assert act_body["payload"]["org_name"] == "Acme Embodied AI Corp"
