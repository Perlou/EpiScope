import pytest

from app.core.config import get_settings
from app.services.enterprise_service import (
    get_license_public_key_b64,
    sign_enterprise_license,
    verify_enterprise_license,
)


@pytest.mark.asyncio
async def test_strict_multitenant_episode_isolation(test_ctx) -> None:
    client = test_ctx["client"]
    acme_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # Bootstrap Acme Robotics org so admin belongs to acme-robotics
    org_res = await client.get("/api/v1/enterprise/orgs", headers=acme_hdr)
    assert org_res.status_code == 200

    # Acme sees seeded EP-TEST-1
    acme_eps = await client.get("/api/v1/episodes", headers=acme_hdr)
    assert acme_eps.status_code == 200
    assert acme_eps.json()["total"] >= 1

    # Register isolated new customer org: StarRobot
    reg = await client.post(
        "/api/v1/auth/register",
        json={
            "email": "cto@isolated-star.ai",
            "password": "StrongPassword123!",
            "username": "StarCTO",
            "org_name": "Isolated Star Robotics",
            "plan_tier": "team",
        },
    )
    assert reg.status_code == 201
    star_hdr = {"Authorization": f"Bearer {reg.json()['access_token']}"}

    # StarRobot MUST see 0 episodes (zero cross-tenant leakage)
    star_list = await client.get("/api/v1/episodes", headers=star_hdr)
    assert star_list.status_code == 200
    assert star_list.json()["total"] == 0

    # Direct access to Acme's EP-TEST-1 by ID or code MUST return 404
    leak_attempt = await client.get(
        f"/api/v1/episodes/{test_ctx['episode_id']}", headers=star_hdr
    )
    assert leak_attempt.status_code == 404

    # StarRobot ingests its own episode -> visible to StarRobot, invisible to Acme
    ingest = await client.post(
        "/api/v1/episodes/ingest",
        headers=star_hdr,
        json={
            "episode_code": "EP-STAR-001",
            "dataset_name": "star/bimanual",
            "robot_type": "aloha_bimanual",
            "task_name": "StarRobot 私有轨迹",
            "fps": 30.0,
            "parquet_key": "episodes/EP-TEST-1/episode.parquet",
            "urdf_key": "/robots/aloha/aloha_bimanual.urdf",
            "run_precheck": False,
        },
    )
    assert ingest.status_code == 201
    star_ep_id = ingest.json()["id"]

    star_list_after = await client.get("/api/v1/episodes", headers=star_hdr)
    assert star_list_after.json()["total"] == 1
    assert star_list_after.json()["items"][0]["episode_code"] == "EP-STAR-001"

    acme_cross = await client.get(f"/api/v1/episodes/{star_ep_id}", headers=acme_hdr)
    assert acme_cross.status_code == 404


@pytest.mark.asyncio
async def test_enforced_scoped_api_key_permissions(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # Admin issues a READ-ONLY API key (only episodes:read, NO qa:write or ingest:write)
    key_res = await client.post(
        "/api/v1/enterprise/api-keys",
        headers=admin_hdr,
        json={
            "name": "Read-Only Monitoring Key",
            "scopes": ["episodes:read"],
            "expires_in_days": 30,
        },
    )
    assert key_res.status_code == 201
    ro_key = key_res.json()["plaintext_key"]
    ro_hdr = {"X-API-Key": ro_key}

    # Allowed: GET /episodes (episodes:read)
    ok_read = await client.get("/api/v1/episodes", headers=ro_hdr)
    assert ok_read.status_code == 200

    # Blocked: POST /episodes/{id}/status (requires qa:write) -> 403
    blocked_qa = await client.post(
        f"/api/v1/episodes/{test_ctx['episode_id']}/status",
        headers=ro_hdr,
        json={"target_status": "in_review", "reason": "should fail scope check"},
    )
    assert blocked_qa.status_code == 403
    assert "qa:write" in blocked_qa.json()["detail"]

    # Blocked: POST /uploads/multipart/init (requires ingest:write) -> 403
    blocked_up = await client.post(
        "/api/v1/uploads/multipart/init",
        headers=ro_hdr,
        json={
            "filename": "test.parquet",
            "total_size": 1024,
            "chunk_size": 1024,
        },
    )
    assert blocked_up.status_code == 403
    assert "ingest:write" in blocked_up.json()["detail"]


def test_ed25519_asymmetric_public_key_only_verification(monkeypatch: pytest.MonkeyPatch) -> None:
    # 1. Sign token using issuer's Ed25519 private key
    token = sign_enterprise_license(
        org_name="OnPrem AirGapped Robotics Ltd",
        max_seats=500,
        storage_gb=100000.0,
        valid_days=365,
    )
    assert token.startswith("EPILIC2.")
    pub_b64 = get_license_public_key_b64()

    # 2. Simulate customer air-gapped node having ONLY public key + completely different jwt_secret_key
    monkeypatch.setenv("JWT_SECRET_KEY", "completely-different-customer-secret-xyz")
    monkeypatch.setenv("LICENSE_ED25519_PUBLIC_KEY_B64", pub_b64)
    monkeypatch.setenv("LICENSE_ED25519_PRIVATE_KEY_B64", "")
    get_settings.cache_clear()

    payload = verify_enterprise_license(token)
    assert payload["alg"] == "Ed25519"
    assert payload["org_name"] == "OnPrem AirGapped Robotics Ltd"
    assert payload["max_seats"] == 500
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_byoc_fernet_encrypted_sigv4_presigned_url(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    create_res = await client.post(
        "/api/v1/byoc/buckets",
        headers=admin_hdr,
        json={
            "name": "BYOC SigV4 测试桶",
            "provider": "aliyun_oss",
            "bucket_name": "customer-vpc-robotics",
            "region": "cn-hangzhou",
            "endpoint_url": "https://oss-cn-hangzhou.aliyuncs.com",
            "path_prefix": "lerobot/",
            "access_key": "LTAI5tTestKey12345",
            "secret_key": "SuperSecretKeyForSigV4UnitTests98765",
        },
    )
    assert create_res.status_code == 201
    bucket_id = create_res.json()["id"]

    # Generate real AWS SigV4 presigned GET URL using decrypted Fernet credentials
    presign_res = await client.post(
        f"/api/v1/byoc/buckets/{bucket_id}/presign?object_key=ep_001.parquet&expires_in=600",
        headers=admin_hdr,
    )
    assert presign_res.status_code == 200
    url = presign_res.json()["presigned_url"]
    assert "customer-vpc-robotics" in url
    assert "lerobot/ep_001.parquet" in url
    assert "X-Amz-Algorithm=AWS4-HMAC-SHA256" in url
    assert "X-Amz-Signature=" in url
