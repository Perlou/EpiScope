import shutil

import pytest

from app.core.storage import storage_client
from scripts.seed import generate_short_gop_mp4_bytes


@pytest.mark.asyncio
async def test_timeline_thumbnail_sprite_generation(test_ctx) -> None:
    if shutil.which("ffmpeg") is None:
        pytest.skip("ffmpeg not installed in environment")

    client = test_ctx["client"]
    token = test_ctx["tokens"]["admin"]
    ep_id = test_ctx["episode_id"]

    # Attach a genuine short-GOP MP4 video to the test episode via ingest/storage
    mp4 = generate_short_gop_mp4_bytes(
        duration_sec=3.0, fps=15.0, camera_name="top", episode_code="EP-SPRITE"
    )
    assert mp4 is not None
    storage_client.put_bytes("episodes/EP-SPRITE/top.mp4", mp4, content_type="video/mp4")

    ing = await client.post(
        "/api/v1/episodes/ingest",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "episode_code": "EP-SPRITE-01",
            "dataset_name": "test/sprite",
            "robot_type": "franka_panda",
            "task_name": "时间轴雪碧图测试",
            "fps": 15.0,
            "parquet_key": "episodes/EP-TEST-1/episode.parquet",
            "video_keys": {"top": "episodes/EP-SPRITE/top.mp4"},
            "urdf_key": "/robots/panda/panda_primitive.urdf",
            "run_precheck": False,
        },
    )
    assert ing.status_code == 201
    sprite_ep_id = ing.json()["id"]
    assert ep_id != sprite_ep_id

    # Fetch generated 5x4 JPEG timeline sprite using ?token= query param
    res = await client.get(f"/api/v1/media/episodes/{sprite_ep_id}/sprite.jpg?token={token}")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/jpeg"
    assert res.headers["x-sprite-cols"] == "5"
    assert res.headers["x-sprite-rows"] == "4"
    assert res.content[:2] == b"\xff\xd8"  # Valid JPEG SOI header
