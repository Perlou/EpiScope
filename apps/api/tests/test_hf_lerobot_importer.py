from __future__ import annotations

from io import BytesIO

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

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
