import hashlib
import math
import sys
from pathlib import Path

import pytest

from scripts.seed import build_lerobot_parquet_bytes


@pytest.mark.asyncio
async def test_multipart_upload_async_ingest_and_sha256_dedup(test_ctx):
    client = test_ctx["client"]
    token = test_ctx["tokens"]["algorithm"]
    hdr = {"Authorization": f"Bearer {token}"}

    pq_bytes = build_lerobot_parquet_bytes(
        fps=30.0,
        duration_sec=10.0,
        seed=909,
        anomalies={"drop": True, "spike_joint": 2, "err_joint": None},
    )
    sha = hashlib.sha256(pq_bytes).hexdigest()
    chunk_size = max(math.ceil(len(pq_bytes) / 3), 1024)

    # 1. Init 3-part upload
    r_init = await client.post(
        "/api/v1/uploads/multipart/init",
        headers=hdr,
        json={
            "filename": "real_teleop_01.parquet",
            "total_size": len(pq_bytes),
            "chunk_size": chunk_size,
            "sha256": sha,
            "episode_code": "EP-MP-001",
            "dataset_name": "test/multipart",
            "task_name": "分片上传测试轨迹",
            "fps": 30.0,
        },
    )
    assert r_init.status_code == 201
    init_data = r_init.json()
    assert init_data["deduplicated"] is False
    upload_id = init_data["upload_id"]
    total_parts = init_data["total_parts"]
    assert total_parts >= 2

    # 2. Upload each chunk
    for p in range(1, total_parts + 1):
        start = (p - 1) * chunk_size
        end = min(start + chunk_size, len(pq_bytes))
        r_part = await client.put(
            f"/api/v1/uploads/multipart/{upload_id}/parts/{p}",
            headers={**hdr, "Content-Type": "application/octet-stream"},
            content=pq_bytes[start:end],
        )
        assert r_part.status_code == 200
        assert r_part.json()["uploaded_count"] == p

    # 3. Complete upload -> triggers BackgroundTasks async ingest job
    r_comp = await client.post(
        f"/api/v1/uploads/multipart/{upload_id}/complete",
        headers=hdr,
    )
    assert r_comp.status_code == 200
    job_id = r_comp.json()["job"]["id"]

    # Check ingest job reached READY & created Episode with precheck metrics
    r_job = await client.get(f"/api/v1/ingest-jobs/{job_id}", headers=hdr)
    assert r_job.status_code == 200
    job_data = r_job.json()
    assert job_data["status"] == "ready"
    assert job_data["progress_pct"] == 100
    assert job_data["episode_id"] is not None

    r_ep = await client.get(f"/api/v1/episodes/{job_data['episode_id']}", headers=hdr)
    assert r_ep.status_code == 200
    assert r_ep.json()["drop_frame_count"] >= 1
    assert r_ep.json()["velocity_spike_count"] >= 1

    # 4. SHA-256 deduplication on identical file
    r_dedup = await client.post(
        "/api/v1/uploads/multipart/init",
        headers=hdr,
        json={
            "filename": "real_teleop_01_dup.parquet",
            "total_size": len(pq_bytes),
            "chunk_size": chunk_size,
            "sha256": sha,
            "episode_code": "EP-MP-002",
        },
    )
    assert r_dedup.status_code == 201
    assert r_dedup.json()["deduplicated"] is True


@pytest.mark.asyncio
async def test_timeline_events_and_immutable_dataset_versions_diff(test_ctx):
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}
    ep1_id = test_ctx["episode_id"]

    # 1. Create, list, and delete Timeline Event
    r_ev = await client.post(
        f"/api/v1/episodes/{ep1_id}/events",
        headers=admin_hdr,
        json={
            "label": "抓取阶段 (grasp)",
            "start_time_sec": 2.0,
            "end_time_sec": 6.5,
            "color": "#a78bfa",
            "note": "夹爪闭合成功",
        },
    )
    assert r_ev.status_code == 201
    ev_id = r_ev.json()["id"]

    r_list_ev = await client.get(f"/api/v1/episodes/{ep1_id}/events", headers=admin_hdr)
    assert r_list_ev.status_code == 200
    assert len(r_list_ev.json()) == 1

    r_del_ev = await client.delete(f"/api/v1/events/{ev_id}", headers=admin_hdr)
    assert r_del_ev.status_code == 204

    # 2. Freeze Dataset Version v1.0 with EP-TEST-1
    r_v1 = await client.post(
        "/api/v1/datasets/versions",
        headers=admin_hdr,
        json={
            "name": "pick-place-prod",
            "version_tag": "v1.0",
            "description": "首版基线",
            "episode_ids": [ep1_id],
        },
    )
    assert r_v1.status_code == 201
    v1_data = r_v1.json()
    assert v1_data["episode_count"] == 1
    assert len(v1_data["manifest_sha256"]) == 64

    # Duplicate version tag is rejected (409)
    r_dup = await client.post(
        "/api/v1/datasets/versions",
        headers=admin_hdr,
        json={"name": "pick-place-prod", "version_tag": "v1.0", "episode_ids": [ep1_id]},
    )
    assert r_dup.status_code == 409

    # Upload a 2nd episode and freeze v1.1 with both episodes, then diff v1.0 -> v1.1
    pq_bytes = build_lerobot_parquet_bytes(
        fps=30.0, duration_sec=6.0, seed=77, anomalies={"drop": False, "spike_joint": None, "err_joint": None}
    )
    r_init = await client.post(
        "/api/v1/uploads/multipart/init",
        headers=admin_hdr,
        json={"filename": "ep2.parquet", "total_size": len(pq_bytes), "episode_code": "EP-TEST-2"},
    )
    uid = r_init.json()["upload_id"]
    await client.put(
        f"/api/v1/uploads/multipart/{uid}/parts/1",
        headers={**admin_hdr, "Content-Type": "application/octet-stream"},
        content=pq_bytes,
    )
    r_comp = await client.post(f"/api/v1/uploads/multipart/{uid}/complete", headers=admin_hdr)
    job_id = r_comp.json()["job"]["id"]
    ep2_id = (await client.get(f"/api/v1/ingest-jobs/{job_id}", headers=admin_hdr)).json()["episode_id"]

    r_v2 = await client.post(
        "/api/v1/datasets/versions",
        headers=admin_hdr,
        json={
            "name": "pick-place-prod",
            "version_tag": "v1.1",
            "description": "新增 EP-TEST-2",
            "episode_ids": [ep1_id, ep2_id],
        },
    )
    assert r_v2.status_code == 201
    v2_id = r_v2.json()["id"]

    r_diff = await client.get(
        f"/api/v1/datasets/versions/diff?base_id={v1_data['id']}&target_id={v2_id}",
        headers=admin_hdr,
    )
    assert r_diff.status_code == 200
    diff = r_diff.json()
    assert diff["added_episodes"] == ["EP-TEST-2"]
    assert diff["removed_episodes"] == []
    assert diff["unchanged_count"] == 1
    assert diff["frame_delta"] > 0


def test_episcope_python_sdk_import_surface():
    sdk_dir = str(Path(__file__).resolve().parents[3] / "packages" / "episcope-sdk")
    if sdk_dir not in sys.path:
        sys.path.insert(0, sdk_dir)
    from episcope import DatasetSnapshot, EpiScopeClient

    assert EpiScopeClient is not None
    assert DatasetSnapshot is not None
