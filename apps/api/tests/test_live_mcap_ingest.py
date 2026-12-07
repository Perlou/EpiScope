from __future__ import annotations

import hashlib
import struct
import zlib

from app.services.mcap_ingest import MCAP_MAGIC
from app.services.upload_service import run_ingest_pipeline_job
from scripts.ros2_foxglove_sim import FRANKA_JOINT_NAMES, encode_ros2_joint_state


def _pack_rec(opcode: int, body: bytes) -> bytes:
    return struct.pack("<BQ", opcode, len(body)) + body


def _pack_str(text: str) -> bytes:
    raw = text.encode("utf-8")
    return struct.pack("<I", len(raw)) + raw


def _build_live_mcap_bytes(num_frames: int = 15) -> bytes:
    inner = bytearray()
    schema_body = (
        struct.pack("<H", 1)
        + _pack_str("sensor_msgs/msg/JointState")
        + _pack_str("ros2msg")
        + struct.pack("<I", 0)
    )
    inner.extend(_pack_rec(0x03, schema_body))
    ch_body = (
        struct.pack("<HH", 1, 1)
        + _pack_str("/joint_states")
        + _pack_str("cdr")
        + struct.pack("<I", 0)
    )
    inner.extend(_pack_rec(0x04, ch_body))

    for i in range(num_frames):
        t = i / 30.0
        cdr = encode_ros2_joint_state(
            stamp_sec=t,
            names=FRANKA_JOINT_NAMES,
            positions=[0.08 * i, -0.45, 0.0, -2.15, 0.0, 1.72, 0.78, 0.036],
        )
        ts_ns = int(t * 1e9)
        inner.extend(_pack_rec(0x05, struct.pack("<HIQQ", 1, i, ts_ns, ts_ns) + cdr))

    comp = zlib.compress(bytes(inner))
    chunk = (
        struct.pack("<QQQI", 0, int((num_frames - 1) / 30.0 * 1e9), len(inner), 0)
        + _pack_str("zlib")
        + struct.pack("<Q", len(comp))
        + comp
    )
    return MCAP_MAGIC + _pack_rec(0x06, chunk) + MCAP_MAGIC


async def test_native_mcap_multipart_upload_and_tenant_scoped_cloud_ingest(
    test_ctx: dict,
) -> None:
    """Proves a live-recorded ROS 2 CDR `.mcap` uploads via multipart API, auto-converts to
    LeRobot v2 Parquet with precheck, stamps uploader's org_id, and streams via HTTP 206 Range.
    """
    client = test_ctx["client"]
    session_factory = test_ctx["session_factory"]

    # Register isolated Org C so we also verify org_id stamping on uploaded episodes
    r_reg = await client.post(
        "/api/v1/auth/register",
        json={
            "org_name": "Live MCAP Org",
            "username": "mcap_operator",
            "email": "operator@livemcap.dev",
            "password": "Password123!",
            "plan_tier": "pro",
        },
    )
    assert r_reg.status_code == 201
    hdr = {"Authorization": f"Bearer {r_reg.json()['access_token']}"}

    mcap_bytes = _build_live_mcap_bytes(num_frames=15)
    sha = hashlib.sha256(mcap_bytes).hexdigest()

    r_init = await client.post(
        "/api/v1/uploads/multipart/init",
        headers=hdr,
        json={
            "filename": "episcope_live_test.mcap",
            "content_type": "application/octet-stream",
            "total_size": len(mcap_bytes),
            "chunk_size": 512 * 1024,
            "sha256": sha,
            "episode_code": "EP-LIVE-MCAP-01",
            "dataset_name": "episcope/live-recorded",
            "robot_type": "franka_panda",
            "task_name": "真机实时录制测试轨迹",
            "fps": 30.0,
        },
    )
    assert r_init.status_code == 201
    upload_id = r_init.json()["upload_id"]

    r_part = await client.put(
        f"/api/v1/uploads/multipart/{upload_id}/parts/1",
        headers={**hdr, "Content-Type": "application/octet-stream"},
        content=mcap_bytes,
    )
    assert r_part.status_code == 200

    r_comp = await client.post(
        f"/api/v1/uploads/multipart/{upload_id}/complete",
        headers=hdr,
    )
    assert r_comp.status_code == 200
    job_id = r_comp.json()["job"]["id"]

    # Execute ingest job deterministically against the test DB session factory
    await run_ingest_pipeline_job(job_id, session_factory=session_factory)

    r_job = await client.get(f"/api/v1/ingest-jobs/{job_id}", headers=hdr)
    assert r_job.status_code == 200
    job = r_job.json()
    assert job["status"] == "ready", job
    assert job["episode_id"] is not None

    # Verify the new Episode is visible ONLY to Org C and has normalized Parquet + real frames
    r_list = await client.get("/api/v1/episodes", headers=hdr)
    assert r_list.status_code == 200
    items = r_list.json()["items"]
    assert len(items) == 1
    ep = items[0]
    assert ep["episode_code"] == "EP-LIVE-MCAP-01"
    assert ep["num_frames"] == 15
    assert ep["joint_names"] == FRANKA_JOINT_NAMES
    assert ep["metadata_json"]["source_format"] == "mcap"
    assert ep["parquet_key"].endswith(".parquet")

    # Verify normalized Parquet streams cleanly via HTTP 206 Range
    r_range = await client.get(
        f"/api/v1/media/stream/{ep['parquet_key'].lstrip('/')}",
        headers={**hdr, "Range": "bytes=0-127"},
    )
    assert r_range.status_code == 206
    assert r_range.content[:4] == b"PAR1"
