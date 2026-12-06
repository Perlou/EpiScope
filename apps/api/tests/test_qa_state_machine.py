import pytest


@pytest.mark.asyncio
async def test_rbac_and_qa_state_machine_full_lifecycle(test_ctx):
    client = test_ctx["client"]
    tokens = test_ctx["tokens"]
    ep_id = test_ctx["episode_id"]

    def hdr(role: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {tokens[role]}"}

    # 1. Algorithm role CANNOT transition QA status (403 Forbidden)
    r_algo = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("algorithm"),
        json={"target_status": "in_review", "expected_current_status": "pending"},
    )
    assert r_algo.status_code == 403

    # 2. Invalid skip transition: pending -> approved directly is rejected (400)
    r_skip = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "approved", "expected_current_status": "pending"},
    )
    assert r_skip.status_code == 400

    # 3. Reviewer claims pending -> in_review
    r_claim = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "in_review", "expected_current_status": "pending"},
    )
    assert r_claim.status_code == 200
    assert r_claim.json()["qa_status"] == "in_review"

    # 4. Optimistic lock conflict: stale expected_current_status='pending' -> 409 Conflict
    r_conflict = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "approved", "expected_current_status": "pending"},
    )
    assert r_conflict.status_code == 409

    # 5. Reject without reason or tags -> 422 Unprocessable Entity
    r_no_reason = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "rejected", "expected_current_status": "in_review", "reason": ""},
    )
    assert r_no_reason.status_code == 422

    # 6. Reviewer rejects with structured tags & reason
    r_reject = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={
            "target_status": "rejected",
            "expected_current_status": "in_review",
            "reason": "检测到明显掉帧与跟踪误差",
            "rejection_tags": ["frame_drop", "tracking_drift"],
        },
    )
    assert r_reject.status_code == 200
    assert r_reject.json()["qa_status"] == "rejected"

    # 7. Re-review (rejected -> in_review) -> approve
    r_reopen = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "in_review", "expected_current_status": "rejected"},
    )
    assert r_reopen.status_code == 200

    r_approve = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "approved", "expected_current_status": "in_review"},
    )
    assert r_approve.status_code == 200
    assert r_approve.json()["qa_status"] == "approved"

    # 8. Reviewer CANNOT revoke an approved episode (403); only Admin can
    r_rev_revoke = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={
            "target_status": "in_review",
            "expected_current_status": "approved",
            "reason": "误操作",
        },
    )
    assert r_rev_revoke.status_code == 403

    r_adm_revoke = await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("admin"),
        json={
            "target_status": "in_review",
            "expected_current_status": "approved",
            "reason": "管理员抽检撤回重审",
        },
    )
    assert r_adm_revoke.status_code == 200
    assert r_adm_revoke.json()["qa_status"] == "in_review"

    # 9. Verify audit trail recorded every transition
    r_logs = await client.get(f"/api/v1/episodes/{ep_id}/audit-logs", headers=hdr("algorithm"))
    assert r_logs.status_code == 200
    assert len(r_logs.json()) == 5


@pytest.mark.asyncio
async def test_human_annotation_and_manifest_export(test_ctx):
    client = test_ctx["client"]
    tokens = test_ctx["tokens"]
    ep_id = test_ctx["episode_id"]
    def hdr(role: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {tokens[role]}"}

    # Algorithm cannot create human annotation
    r_forbid = await client.post(
        f"/api/v1/episodes/{ep_id}/annotations",
        headers=hdr("algorithm"),
        json={
            "start_time_sec": 4.2,
            "end_time_sec": 4.5,
            "frame_index": 126,
            "category": "frame_drop",
            "severity": "critical",
            "comment": "algo try",
        },
    )
    assert r_forbid.status_code == 403

    # Reviewer creates and resolves annotation
    r_create = await client.post(
        f"/api/v1/episodes/{ep_id}/annotations",
        headers=hdr("reviewer"),
        json={
            "start_time_sec": 8.6,
            "end_time_sec": 8.8,
            "frame_index": 258,
            "category": "velocity_spike",
            "severity": "critical",
            "joint_name": "panda_joint3",
            "comment": "确认 J3 突变异常",
        },
    )
    assert r_create.status_code == 201
    ann_id = r_create.json()["id"]

    r_patch = await client.patch(
        f"/api/v1/annotations/{ann_id}",
        headers=hdr("reviewer"),
        json={"is_resolved": True},
    )
    assert r_patch.status_code == 200
    assert r_patch.json()["is_resolved"] is True

    # Approve and export training manifest
    await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "in_review"},
    )
    await client.post(
        f"/api/v1/episodes/{ep_id}/status",
        headers=hdr("reviewer"),
        json={"target_status": "approved"},
    )
    r_manifest = await client.get(
        "/api/v1/episodes/export/manifest?qa_status=approved",
        headers=hdr("algorithm"),
    )
    assert r_manifest.status_code == 200
    assert r_manifest.json()["total_episodes"] == 1
