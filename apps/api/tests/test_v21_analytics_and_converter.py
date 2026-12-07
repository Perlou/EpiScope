from __future__ import annotations

import json
import struct
import sys
import types
import zlib
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import pytest

from scripts.ros2_foxglove_sim import FRANKA_JOINT_NAMES, encode_ros2_joint_state

SDK_ROOT = Path(__file__).resolve().parents[3] / "packages" / "episcope-sdk"
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))

from episcope.cli import main as sdk_cli_main  # noqa: E402
from episcope.converter import (  # noqa: E402
    MCAP_MAGIC,
    convert_hdf5_to_parquet,
    convert_to_parquet,
)


def _pack_mcap_record(opcode: int, body: bytes) -> bytes:
    return struct.pack("<BQ", opcode, len(body)) + body


def _pack_mcap_str(text: str) -> bytes:
    raw = text.encode("utf-8")
    return struct.pack("<I", len(raw)) + raw


def _build_real_cdr_mcap(path: Path, num_frames: int = 12) -> None:
    """Writes a real MCAP v0 file with a zlib-compressed Chunk containing ROS 2 CDR JointState."""
    inner = bytearray()
    # Schema (0x03): id=1, name=sensor_msgs/msg/JointState, encoding=ros2msg, data=""
    schema_body = (
        struct.pack("<H", 1)
        + _pack_mcap_str("sensor_msgs/msg/JointState")
        + _pack_mcap_str("ros2msg")
        + struct.pack("<I", 0)
    )
    inner.extend(_pack_mcap_record(0x03, schema_body))

    # Channel (0x04): id=1, schema_id=1, topic=/joint_states, encoding=cdr, metadata={}
    ch_body = (
        struct.pack("<HH", 1, 1)
        + _pack_mcap_str("/joint_states")
        + _pack_mcap_str("cdr")
        + struct.pack("<I", 0)
    )
    inner.extend(_pack_mcap_record(0x04, ch_body))

    # Messages (0x05): ROS 2 CDR JointState frames
    for i in range(num_frames):
        t = i / 30.0
        cdr = encode_ros2_joint_state(
            stamp_sec=t,
            names=FRANKA_JOINT_NAMES,
            positions=[0.1 * i, -0.4, 0.0, -2.1, 0.0, 1.7, 0.8, 0.03],
        )
        ts_ns = int(t * 1e9)
        msg_body = struct.pack("<HIQQ", 1, i, ts_ns, ts_ns) + cdr
        inner.extend(_pack_mcap_record(0x05, msg_body))

    compressed = zlib.compress(bytes(inner))
    chunk_body = (
        struct.pack("<QQQI", 0, int((num_frames - 1) / 30.0 * 1e9), len(inner), 0)
        + _pack_mcap_str("zlib")
        + struct.pack("<Q", len(compressed))
        + compressed
    )
    path.write_bytes(MCAP_MAGIC + _pack_mcap_record(0x06, chunk_body) + MCAP_MAGIC)


async def test_qa_analytics_and_batch_transition_with_rbac_and_tenant_isolation(
    test_ctx: dict,
) -> None:
    client = test_ctx["client"]
    tokens = test_ctx["tokens"]
    admin_hdr = {"Authorization": f"Bearer {tokens['admin']}"}
    reviewer_hdr = {"Authorization": f"Bearer {tokens['reviewer']}"}
    algo_hdr = {"Authorization": f"Bearer {tokens['algorithm']}"}

    r_list = await client.get("/api/v1/episodes", headers=admin_hdr)
    assert r_list.status_code == 200
    episodes = r_list.json()["items"]
    assert len(episodes) >= 1

    # Add a second episode and a critical annotation so analytics exercises full aggregation
    ep0 = episodes[0]
    r_ep2 = await client.post(
        "/api/v1/episodes/ingest",
        headers=admin_hdr,
        json={
            "episode_code": "EP-BATCH-2",
            "dataset_name": ep0["dataset_name"],
            "robot_type": "aloha_bimanual",
            "task_name": "批量质检测试双臂轨迹",
            "fps": 30.0,
            "parquet_key": ep0["parquet_key"],
            "run_precheck": False,
        },
    )
    assert r_ep2.status_code == 201
    ep2_id = r_ep2.json()["id"]

    r_ann = await client.post(
        f"/api/v1/episodes/{ep0['id']}/annotations",
        headers=reviewer_hdr,
        json={
            "start_time_sec": 1.0,
            "end_time_sec": 1.5,
            "frame_index": 30,
            "category": "collision",
            "severity": "critical",
            "comment": "夹爪干涉风险",
        },
    )
    assert r_ann.status_code == 201

    # 1. Baseline QA Analytics
    r_stats = await client.get("/api/v1/qa/analytics", headers=admin_hdr)
    assert r_stats.status_code == 200
    stats = r_stats.json()
    assert stats["total_episodes"] >= 2
    assert stats["total_frames"] > 0
    assert len(stats["by_robot_type"]) >= 2
    assert len(stats["by_dataset"]) >= 1
    assert any(
        c["category"] == "collision" and c["error_count"] >= 1
        for c in stats["anomaly_by_category"]
    )

    # 2. Algorithm role cannot call batch-transition (RBAC 403)
    target_ids = [ep0["id"], ep2_id]
    r_forbid = await client.post(
        "/api/v1/qa/batch-transition",
        headers=algo_hdr,
        json={"episode_ids": target_ids, "target_status": "approved"},
    )
    assert r_forbid.status_code == 403

    # 3. Reviewer 1-click batch approve pending episodes (auto_claim_pending=True)
    r_batch = await client.post(
        "/api/v1/qa/batch-transition",
        headers=reviewer_hdr,
        json={
            "episode_ids": target_ids,
            "target_status": "approved",
            "reason": "批量抽检合格",
            "auto_claim_pending": True,
        },
    )
    assert r_batch.status_code == 200
    bdata = r_batch.json()
    assert bdata["requested"] == 2
    assert bdata["succeeded"] == 2
    assert bdata["failed"] == 0

    # 4. Analytics reflects updated approved count & recent_decisions audit trail
    r_stats2 = await client.get("/api/v1/qa/analytics", headers=admin_hdr)
    assert r_stats2.status_code == 200
    stats2 = r_stats2.json()
    assert stats2["status_counts"]["approved"] >= 2
    assert stats2["approval_rate_pct"] > 0
    assert len(stats2["recent_decisions"]) >= 2

    # 5. Newly registered isolated tenant sees 0 episodes & cannot batch-mutate Acme episodes
    r_reg = await client.post(
        "/api/v1/auth/register",
        json={
            "org_name": "Isolated QA Org",
            "username": "qa_iso_admin",
            "email": "qa_iso@example.com",
            "password": "Password123!",
        },
    )
    assert r_reg.status_code == 201
    iso_hdr = {"Authorization": f"Bearer {r_reg.json()['access_token']}"}

    r_iso_stats = await client.get("/api/v1/qa/analytics", headers=iso_hdr)
    assert r_iso_stats.status_code == 200
    assert r_iso_stats.json()["total_episodes"] == 0

    r_iso_batch = await client.post(
        "/api/v1/qa/batch-transition",
        headers=iso_hdr,
        json={
            "episode_ids": target_ids,
            "target_status": "rejected",
            "reason": "越权尝试",
        },
    )
    assert r_iso_batch.status_code == 200
    assert r_iso_batch.json()["succeeded"] == 0
    assert r_iso_batch.json()["failed"] == 2


def test_sdk_multiformat_converter_mcap_cdr_npz_hdf5_and_cli(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # 1. ROS 2 CDR .mcap (inside zlib Chunk) -> canonical LeRobot v2 Parquet
    mcap_file = tmp_path / "franka_live.mcap"
    _build_real_cdr_mcap(mcap_file, num_frames=12)
    mcap_out = tmp_path / "franka_live.parquet"

    res_mcap = convert_to_parquet(mcap_file, mcap_out)
    assert res_mcap.source_format == "mcap"
    assert res_mcap.num_frames == 12
    assert res_mcap.dof == 8
    assert res_mcap.joint_names == FRANKA_JOINT_NAMES
    table = pq.read_table(mcap_out)
    assert table.column_names == [
        "timestamp",
        "frame_index",
        "episode_index",
        "observation.state",
        "action",
    ]
    assert table.num_rows == 12

    # 2. NumPy .npz -> Parquet via `episcope convert` CLI
    npz_file = tmp_path / "lab_dump.npz"
    np.savez(
        npz_file,
        qpos=np.zeros((10, 14), dtype=np.float32),
        action=np.ones((10, 14), dtype=np.float32),
    )
    npz_out = tmp_path / "lab_dump.parquet"
    rc = sdk_cli_main(["convert", str(npz_file), "--out", str(npz_out), "--fps", "50"])
    assert rc == 0
    cli_out = json.loads(capsys.readouterr().out)
    assert cli_out["conversion"]["num_frames"] == 10
    assert cli_out["conversion"]["dof"] == 14
    assert cli_out["conversion"]["fps"] == 50.0
    assert pq.read_table(npz_out).num_rows == 10

    # 3. ALOHA .hdf5 converter verified using an in-memory mock h5py module
    class _FakeH5File:
        def __init__(self, *_a: object, **_kw: object) -> None:
            self.attrs = {"fps": 50.0}
            self._data = {
                "observations/qpos": np.full((8, 14), 0.25, dtype=np.float32),
                "action": np.full((8, 14), 0.30, dtype=np.float32),
            }

        def __enter__(self) -> _FakeH5File:
            return self

        def __exit__(self, *_a: object) -> None:
            return None

        def __contains__(self, key: str) -> bool:
            return key in self._data

        def __getitem__(self, key: str) -> np.ndarray:
            return self._data[key]

    fake_h5py = types.SimpleNamespace(File=_FakeH5File)
    monkeypatch.setitem(sys.modules, "h5py", fake_h5py)
    h5_out = tmp_path / "aloha_episode.parquet"
    res_h5 = convert_hdf5_to_parquet(tmp_path / "episode_0.hdf5", h5_out)
    assert res_h5.source_format == "hdf5"
    assert res_h5.num_frames == 8
    assert res_h5.dof == 14
    assert res_h5.fps == 50.0
    assert pq.read_table(h5_out).num_rows == 8
