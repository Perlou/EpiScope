import pytest


@pytest.mark.asyncio
async def test_team_invite_accept_role_update_and_remove(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # Bootstrap org
    org_res = await client.get("/api/v1/enterprise/orgs", headers=admin_hdr)
    assert org_res.status_code == 200

    # 1. Admin creates an invite for a new QA engineer
    inv_res = await client.post(
        "/api/v1/enterprise/invites",
        headers=admin_hdr,
        json={"email": "new-qa@acme-robotics.ai", "role": "reviewer"},
    )
    assert inv_res.status_code == 201
    invite_token = inv_res.json()["token"]
    assert invite_token.startswith("epi_inv_")

    # 2. Teammate accepts invite -> gets JWT & joins org
    acc_res = await client.post(
        "/api/v1/auth/accept-invite",
        json={
            "token": invite_token,
            "username": "新质检同学",
            "password": "StrongPassword123!",
        },
    )
    assert acc_res.status_code == 200
    assert acc_res.json()["user"]["role"] == "reviewer"

    # 3. Admin lists members, promotes teammate to algorithm, then removes
    mem_list = await client.get("/api/v1/enterprise/members", headers=admin_hdr)
    assert mem_list.status_code == 200
    members = mem_list.json()["members"]
    target = [m for m in members if m["email"] == "new-qa@acme-robotics.ai"]
    assert len(target) == 1
    member_id = target[0]["id"]

    upd = await client.patch(
        f"/api/v1/enterprise/members/{member_id}/role",
        headers=admin_hdr,
        json={"role": "algorithm"},
    )
    assert upd.status_code == 200
    assert upd.json()["role"] == "algorithm"

    rm = await client.delete(f"/api/v1/enterprise/members/{member_id}", headers=admin_hdr)
    assert rm.status_code == 204


@pytest.mark.asyncio
async def test_enterprise_oidc_sso_config_authorize_and_callback(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    org_res = await client.get("/api/v1/enterprise/orgs", headers=admin_hdr)
    org_slug = org_res.json()["primary"]["slug"]

    # 1. Configure Feishu OIDC SSO with allowed domain restriction
    put_res = await client.put(
        "/api/v1/enterprise/sso",
        headers=admin_hdr,
        json={
            "enabled": True,
            "provider": "feishu",
            "issuer_url": "https://open.feishu.cn/open-apis/authen/v1",
            "client_id": "cli_acme_feishu_001",
            "client_secret": "feishu_secret_xyz",
            "redirect_uri": "http://localhost:5173/?sso=callback",
            "allowed_domains": ["acme.ai"],
        },
    )
    assert put_res.status_code == 200
    assert put_res.json()["has_client_secret"] is True

    # 2. Request OIDC Authorize URL (public)
    auth_res = await client.get(f"/api/v1/auth/sso/authorize?org_slug={org_slug}")
    assert auth_res.status_code == 200
    state = auth_res.json()["state"]
    assert "open.feishu.cn" in auth_res.json()["authorize_url"]

    # 3. Domain outside allowed_domains -> 403
    bad_cb = await client.post(
        "/api/v1/auth/sso/callback",
        json={"state": state, "code": "abc", "demo_email": "hacker@gmail.com"},
    )
    assert bad_cb.status_code == 403

    # 4. Allowed corporate email -> JIT provisioned & returns live JWT
    ok_cb = await client.post(
        "/api/v1/auth/sso/callback",
        json={
            "state": state,
            "code": "abc",
            "demo_email": "zhangsan@acme.ai",
            "demo_username": "张三(飞书SSO)",
        },
    )
    assert ok_cb.status_code == 200
    assert ok_cb.json()["user"]["email"] == "zhangsan@acme.ai"
    assert len(ok_cb.json()["access_token"]) > 20
