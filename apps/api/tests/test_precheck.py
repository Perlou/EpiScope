import pytest

from app.services.precheck_service import analyze_parquet_bytes
from scripts.seed import PANDA_JOINTS, build_lerobot_parquet_bytes


def test_precheck_detects_drop_spike_and_tracking_error():
    pq_bytes = build_lerobot_parquet_bytes(
        fps=30.0,
        duration_sec=16.0,
        seed=42,
        anomalies={"drop": True, "spike_joint": 2, "err_joint": 4},
    )
    res = analyze_parquet_bytes(pq_bytes, fps=30.0, joint_names=PANDA_JOINTS)
    assert res.drop_frame_count >= 1
    assert res.velocity_spike_count >= 1
    assert res.tracking_error_count >= 1
    assert res.tracking_rmse > 0


def test_precheck_clean_episode_has_zero_anomalies():
    pq_bytes = build_lerobot_parquet_bytes(
        fps=30.0,
        duration_sec=12.0,
        seed=108,
        anomalies={"drop": False, "spike_joint": None, "err_joint": None},
    )
    res = analyze_parquet_bytes(pq_bytes, fps=30.0, joint_names=PANDA_JOINTS)
    assert res.drop_frame_count == 0
    assert res.velocity_spike_count == 0
    assert res.tracking_error_count == 0


@pytest.mark.asyncio
async def test_precheck_endpoint_rbac_and_execution(test_ctx):
    client = test_ctx["client"]
    tokens = test_ctx["tokens"]
    ep_id = test_ctx["episode_id"]

    # Reviewer cannot re-run precheck (403)
    r_forbid = await client.post(
        f"/api/v1/episodes/{ep_id}/precheck",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
    )
    assert r_forbid.status_code == 403

    # Algorithm can trigger precheck (200) and annotations populate
    r_ok = await client.post(
        f"/api/v1/episodes/{ep_id}/precheck",
        headers={"Authorization": f"Bearer {tokens['algorithm']}"},
    )
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["drop_frame_count"] >= 1
    assert body["velocity_spike_count"] >= 1

    r_anns = await client.get(
        f"/api/v1/episodes/{ep_id}/annotations",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
    )
    assert r_anns.status_code == 200
    assert len(r_anns.json()) >= 2
