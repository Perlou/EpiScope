from __future__ import annotations

import json
from io import BytesIO
from typing import Any

import httpx
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from app.services import hf_import_service
from scripts.ingest_lerobot import parse_lerobot_meta, split_v3_parquet_episodes


def test_parse_lerobot_v3_and_v2_metadata() -> None:
    v3_info = {
        "codebase_version": "v3.0",
        "robot_type": "aloha",
        "fps": 50,
        "chunks_size": 1000,
        "data_path": "data/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet",
        "video_path": "videos/{video_key}/chunk-{chunk_index:03d}/file-{file_index:03d}.mp4",
        "features": {
            "observation.images.top": {"dtype": "video", "shape": [480, 640, 3]},
            "observation.state": {
                "dtype": "float32",
                "shape": [14],
                "names": {
                    "motors": [f"m{i}" for i in range(14)],
                },
            },
        },
    }
    meta_v3 = parse_lerobot_meta(v3_info, "lerobot/aloha_sim_insertion_human")
    assert meta_v3["is_v3"] is True
    assert meta_v3["fps"] == 50.0
    assert meta_v3["robot_type"] == "aloha_bimanual"
    assert meta_v3["urdf_key"] == "/robots/aloha/aloha_bimanual.urdf"
    assert len(meta_v3["joint_names"]) == 14
    assert meta_v3["camera_keys"] == ["observation.images.top"]

    v2_info = {
        "codebase_version": "v2.0",
        "robot_type": "franka_panda",
        "fps": 30,
        "features": {
            "observation.state": {"dtype": "float32", "shape": [8], "names": [f"j{i}" for i in range(8)]}
        },
    }
    meta_v2 = parse_lerobot_meta(v2_info, "org/franka_pick")
    assert meta_v2["is_v3"] is False
    assert meta_v2["urdf_key"] == "/robots/panda/panda_primitive.urdf"

    # Extended built-in URDF auto-routing: SO-100, UR5e, Unitree G1
    so100_meta = parse_lerobot_meta(
        {"fps": 30, "robot_type": "so100", "features": {"observation.state": {"shape": [6]}}},
        "lerobot/svla_so100_pickplace",
    )
    assert so100_meta["robot_type"] == "so100"
    assert so100_meta["urdf_key"] == "/robots/so100/so100_arm.urdf"

    ur5e_meta = parse_lerobot_meta(
        {"fps": 30, "robot_type": "ur5e", "features": {"observation.state": {"shape": [7]}}},
        "acme/ur5e_bin_pick",
    )
    assert ur5e_meta["robot_type"] == "ur5e"
    assert ur5e_meta["urdf_key"] == "/robots/ur5e/ur5e_gripper.urdf"

    g1_meta = parse_lerobot_meta(
        {"fps": 50, "robot_type": "unitree_g1", "features": {"observation.state": {"shape": [17]}}},
        "unitree/g1_box_handover",
    )
    assert g1_meta["robot_type"] == "unitree_g1"
    assert g1_meta["urdf_key"] == "/robots/g1/unitree_g1_upper.urdf"


def test_split_v3_packed_parquet_rezeros_timestamps_and_tracks_video_offsets() -> None:
    # Pack 2 episodes (10 frames each @ 50Hz => 0.2s per episode) into a single v3 Parquet
    ep_indices = [0] * 10 + [1] * 10
    timestamps = [i / 50.0 for i in range(10)] + [10.0 + i / 50.0 for i in range(10)]
    states = [[float(i)] * 14 for i in range(20)]
    actions = [[float(i) + 0.1] * 14 for i in range(20)]

    tbl = pa.table(
        {
            "episode_index": pa.array(ep_indices, type=pa.int64()),
            "frame_index": pa.array(list(range(10)) * 2, type=pa.int64()),
            "timestamp": pa.array(np.asarray(timestamps, dtype=np.float32), type=pa.float32()),
            "observation.state": pa.array(states, type=pa.list_(pa.float32())),
            "action": pa.array(actions, type=pa.list_(pa.float32())),
        }
    )
    buf = BytesIO()
    pq.write_table(tbl, buf)

    sliced = split_v3_parquet_episodes(buf.getvalue(), count=2, fps=50.0)
    assert len(sliced) == 2

    ep0_idx, ep0_bytes, ep0_vstart, ep0_dur = sliced[0]
    ep1_idx, ep1_bytes, ep1_vstart, ep1_dur = sliced[1]
    assert ep0_idx == 0 and ep1_idx == 1
    assert ep0_vstart == 0.0
    assert abs(ep1_vstart - 0.2) < 1e-4
    assert ep0_dur >= 0.18 and ep1_dur >= 0.18

    t1 = pq.read_table(BytesIO(ep1_bytes))
    assert t1.num_rows == 10
    # Episode 1 timestamps must be re-zeroed to 0.0
    assert abs(float(t1["timestamp"][0].as_py())) < 1e-6


@pytest.mark.asyncio
async def test_hf_presets_and_api_import_endpoint(
    test_ctx: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    client = test_ctx["client"]
    admin_headers = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # 1. Fetch curated HuggingFace presets
    presets_resp = await client.get("/api/v1/uploads/hf-presets", headers=admin_headers)
    assert presets_resp.status_code == 200
    presets = presets_resp.json()
    assert len(presets) >= 4
    assert any(p["repo"] == "lerobot/aloha_sim_insertion_human" for p in presets)

    # 2. Invalid repo slug rejected with 400
    bad_resp = await client.post(
        "/api/v1/uploads/import-huggingface",
        json={"repo": "../evil/path", "count": 1},
        headers=admin_headers,
    )
    assert bad_resp.status_code == 400

    # 3. Build mocked HuggingFace LeRobot v3.0 HTTP server (meta/info.json + packed 2-ep Parquet)
    ep_indices = [0] * 12 + [1] * 12
    timestamps = [i / 50.0 for i in range(12)] + [5.0 + i / 50.0 for i in range(12)]
    states = [[0.01 * i] * 14 for i in range(24)]
    actions = [[0.01 * i + 0.02] * 14 for i in range(24)]
    tbl = pa.table(
        {
            "episode_index": pa.array(ep_indices, type=pa.int64()),
            "frame_index": pa.array(list(range(12)) * 2, type=pa.int64()),
            "timestamp": pa.array(np.asarray(timestamps, dtype=np.float32), type=pa.float32()),
            "observation.state": pa.array(states, type=pa.list_(pa.float32())),
            "action": pa.array(actions, type=pa.list_(pa.float32())),
        }
    )
    pq_buf = BytesIO()
    pq.write_table(tbl, pq_buf)
    packed_bytes = pq_buf.getvalue()

    info_json = {
        "codebase_version": "v3.0",
        "robot_type": "aloha",
        "fps": 50,
        "chunks_size": 1000,
        "data_path": "data/chunk-{chunk_index:03d}/file-{file_index:03d}.parquet",
        "video_path": "videos/{video_key}/chunk-{chunk_index:03d}/file-{file_index:03d}.mp4",
        "features": {
            "observation.state": {
                "dtype": "float32",
                "shape": [14],
                "names": [
                    "left_waist",
                    "left_shoulder",
                    "left_elbow",
                    "left_forearm_roll",
                    "left_wrist_angle",
                    "left_wrist_rotate",
                    "left_gripper",
                    "right_waist",
                    "right_shoulder",
                    "right_elbow",
                    "right_forearm_roll",
                    "right_wrist_angle",
                    "right_wrist_rotate",
                    "right_gripper",
                ],
            }
        },
    }

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("meta/info.json"):
            return httpx.Response(200, content=json.dumps(info_json).encode("utf-8"))
        if url.endswith("meta/tasks.jsonl"):
            return httpx.Response(200, content=b'{"task": "bimanual insertion mock"}\n')
        if url.endswith("data/chunk-000/file-000.parquet"):
            return httpx.Response(200, content=packed_bytes)
        return httpx.Response(404)

    mock_transport = httpx.MockTransport(handler)
    orig_import = hf_import_service.import_hf_dataset

    async def patched_import(*args: Any, **kwargs: Any) -> dict[str, Any]:
        kwargs["transport"] = mock_transport
        return await orig_import(*args, **kwargs)

    monkeypatch.setattr(hf_import_service, "import_hf_dataset", patched_import)

    # First import -> 2 new ALOHA 14-DoF episodes
    imp_resp = await client.post(
        "/api/v1/uploads/import-huggingface",
        json={"repo": "lerobot/aloha_sim_insertion_human", "count": 2},
        headers=admin_headers,
    )
    assert imp_resp.status_code == 200, imp_resp.text
    payload = imp_resp.json()
    assert payload["codebase_version"] == "v3.0"
    assert payload["robot_type"] == "aloha_bimanual"
    assert len(payload["imported_codes"]) == 2
    assert payload["skipped_codes"] == []
    assert payload["primary_episode_id"] is not None

    # Presets now reflect live imported_count == 2 for this org
    presets_after = (await client.get("/api/v1/uploads/hf-presets", headers=admin_headers)).json()
    aloha_preset = next(p for p in presets_after if p["repo"] == "lerobot/aloha_sim_insertion_human")
    assert aloha_preset["imported_count"] == 2

    # Second import -> idempotently skipped with 0 duplicates
    imp_again = await client.post(
        "/api/v1/uploads/import-huggingface",
        json={"repo": "lerobot/aloha_sim_insertion_human", "count": 2},
        headers=admin_headers,
    )
    assert imp_again.status_code == 200
    assert imp_again.json()["imported_codes"] == []
    assert len(imp_again.json()["skipped_codes"]) == 2
