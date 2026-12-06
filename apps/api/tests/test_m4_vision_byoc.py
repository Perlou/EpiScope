import pytest


@pytest.mark.asyncio
async def test_vlm_semantic_qa_and_frame_vector_search(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}
    ep_id = test_ctx["episode_id"]

    # 0. Run CPU precheck first so VLM contact-sheet targets anomaly candidate windows
    pre_res = await client.post(f"/api/v1/episodes/{ep_id}/precheck", headers=admin_hdr)
    assert pre_res.status_code == 200

    # 1. Run VLM semantic QA on anomaly episode
    vlm_res = await client.post(
        f"/api/v1/vision/episodes/{ep_id}/vlm-qa",
        headers=admin_hdr,
        json={"sample_fps": 1.0, "auto_create_annotations": True},
    )
    assert vlm_res.status_code == 201
    job = vlm_res.json()
    assert job["status"] == "completed"
    assert job["keyframes_sampled"] >= 4
    assert job["estimated_cost_cny"] < 0.05
    assert len(job["detected_issues"]) >= 1

    # 2. List VLM QA jobs for episode
    list_res = await client.get(f"/api/v1/vision/episodes/{ep_id}/vlm-qa", headers=admin_hdr)
    assert list_res.status_code == 200
    assert any(j["id"] == job["id"] for j in list_res.json())

    # 3. Natural language semantic frame search (Chinese query)
    search_res = await client.post(
        "/api/v1/vision/search",
        headers=admin_hdr,
        json={"query": "关节速度突变碰撞风险", "top_k": 5},
    )
    assert search_res.status_code == 200
    body = search_res.json()
    assert body["total_indexed_frames"] >= 3
    assert len(body["hits"]) >= 1
    top_hit = body["hits"][0]
    assert top_hit["similarity_score"] > 0.3
    assert top_hit["episode_id"] == ep_id


@pytest.mark.asyncio
async def test_byoc_storage_lifecycle_and_rbac(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}
    reviewer_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['reviewer']}"}

    # Reviewer cannot register BYOC bucket (RBAC 403)
    forbid = await client.post(
        "/api/v1/byoc/buckets",
        headers=reviewer_hdr,
        json={
            "name": "非法挂载测试",
            "provider": "aws_s3",
            "bucket_name": "forbid-bucket-01",
            "region": "us-west-2",
            "endpoint_url": "https://s3.us-west-2.amazonaws.com",
            "access_key": "AKIA1234567890",
            "secret_key": "supersecretkey123",
        },
    )
    assert forbid.status_code == 403

    # Admin registers AWS S3 BYOC bucket
    create_res = await client.post(
        "/api/v1/byoc/buckets",
        headers=admin_hdr,
        json={
            "name": "AWS S3 北美数采私有桶",
            "provider": "aws_s3",
            "bucket_name": "acme-us-robotics-data",
            "region": "us-west-2",
            "endpoint_url": "https://s3.us-west-2.amazonaws.com",
            "path_prefix": "lerobot/v2/",
            "access_key": "AKIAEXAMPLE1234",
            "secret_key": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        },
    )
    assert create_res.status_code == 201
    bucket = create_res.json()
    bucket_id = bucket["id"]
    # Access key must be masked, secret key never returned
    assert "••••" in bucket["access_key_masked"]
    assert "secret_key" not in bucket

    # Test connectivity & capabilities
    test_res = await client.post(
        f"/api/v1/byoc/buckets/{bucket_id}/test",
        headers=admin_hdr,
    )
    assert test_res.status_code == 200
    assert test_res.json()["ok"] is True
    assert test_res.json()["bucket"]["last_test_status"] == "healthy"
    assert len(test_res.json()["capabilities"]) >= 3

    # Activate as primary BYOC bucket
    act_res = await client.post(
        f"/api/v1/byoc/buckets/{bucket_id}/activate",
        headers=admin_hdr,
    )
    assert act_res.status_code == 200
    assert act_res.json()["is_active"] is True

    # Delete bucket
    del_res = await client.delete(f"/api/v1/byoc/buckets/{bucket_id}", headers=admin_hdr)
    assert del_res.status_code == 204
