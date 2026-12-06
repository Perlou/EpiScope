"""HuggingFace LeRobot v2 Dataset Ingester CLI.

Downloads sample episodes from a HuggingFace LeRobot v2 repository
(default: lerobot/aloha_sim_insertion_human), enforces short-GOP faststart MP4 encoding
for <16ms browser Range scrubbing, uploads assets to EpiScope object storage,
and registers them into PostgreSQL with automated precheck.

Usage:
    python scripts/ingest_lerobot.py --repo lerobot/aloha_sim_insertion_human --count 2
"""

from __future__ import annotations

import argparse
import asyncio
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import httpx
from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import AsyncSessionLocal, engine
from app.core.storage import storage_client
from app.models import Base, User, UserRole
from app.schemas.episode import EpisodeIngestRequest
from app.services.episode_service import ingest_episode


def transcode_short_gop(input_mp4: Path, output_mp4: Path) -> bool:
    if shutil.which("ffmpeg") is None:
        return False
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(input_mp4),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-g",
        "15",
        "-keyint_min",
        "15",
        "-sc_threshold",
        "0",
        "-movflags",
        "+faststart",
        str(output_mp4),
    ]
    subprocess.run(cmd, check=True, timeout=60)
    return True


async def ingest_from_hf(repo: str, count: int, robot_type: str, fps: float) -> None:
    storage_client.ensure_bucket()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async with AsyncSessionLocal() as db:
        admin = (
            await db.execute(select(User).where(User.role == UserRole.ADMIN).limit(1))
        ).scalar_one_or_none()
        if admin is None:
            raise RuntimeError("请先运行 `python scripts/seed.py` 初始化管理员账号。")

        base_url = f"https://huggingface.co/datasets/{repo}/resolve/main"
        async with httpx.AsyncClient(follow_redirects=True, timeout=60.0) as client:
            for i in range(count):
                ep_num = f"{i:06d}"
                ep_code = f"HF-{repo.split('/')[-1][:12].upper()}-{i:03d}"
                pq_url = f"{base_url}/data/chunk-000/episode_{ep_num}.parquet"
                print(f"[ingest] 正在拉取 {pq_url} ...")
                resp = await client.get(pq_url)
                resp.raise_for_status()

                parquet_key = f"episodes/{ep_code}/episode.parquet"
                storage_client.put_bytes(parquet_key, resp.content)

                video_keys: dict[str, str] = {}
                vid_url = f"{base_url}/videos/chunk-000/observation.images.top/episode_{ep_num}.mp4"
                vres = await client.get(vid_url)
                if vres.status_code == 200:
                    with tempfile.TemporaryDirectory() as tmpdir:
                        raw_mp4 = Path(tmpdir) / "raw.mp4"
                        opt_mp4 = Path(tmpdir) / "faststart.mp4"
                        raw_mp4.write_bytes(vres.content)
                        final_path = (
                            opt_mp4 if transcode_short_gop(raw_mp4, opt_mp4) else raw_mp4
                        )
                        vkey = f"episodes/{ep_code}/top.mp4"
                        storage_client.put_file(vkey, final_path, content_type="video/mp4")
                        video_keys["top"] = vkey

                req = EpisodeIngestRequest(
                    episode_code=ep_code,
                    dataset_name=repo,
                    robot_type=robot_type,
                    task_name=f"{repo} #{i}",
                    fps=fps,
                    parquet_key=parquet_key,
                    video_keys=video_keys,
                    urdf_key="/robots/panda/panda_primitive.urdf",
                    metadata_json={"source": "huggingface_lerobot", "repo": repo},
                    run_precheck=True,
                )
                ep = await ingest_episode(db, req, admin)
                print(
                    f"[ingest] 已入库 {ep.episode_code} ({ep.num_frames} 帧, "
                    f"掉帧={ep.drop_frame_count}, RMSE={ep.tracking_rmse})"
                )


def main() -> None:
    parser = argparse.ArgumentParser(description="Import HuggingFace LeRobot v2 episodes")
    parser.add_argument("--repo", default="lerobot/aloha_sim_insertion_human")
    parser.add_argument("--count", type=int, default=2)
    parser.add_argument("--robot-type", default="aloha_vx300s")
    parser.add_argument("--fps", type=float, default=50.0)
    args = parser.parse_args()
    asyncio.run(ingest_from_hf(args.repo, args.count, args.robot_type, args.fps))


if __name__ == "__main__":
    main()
