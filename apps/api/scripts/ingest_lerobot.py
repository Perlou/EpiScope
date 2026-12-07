"""HuggingFace LeRobot v2 / v2.1 / v3.0 Real Dataset Importer CLI.

Downloads genuine robotics episodes from any HuggingFace LeRobot repository
(e.g. `lerobot/aloha_sim_insertion_human`, `lerobot/aloha_sim_transfer_cube_human`,
`lerobot/pusht`):
  1. Auto-discovers `meta/info.json` & `meta/tasks.jsonl` (FPS, robot_type, joint names, cameras)
  2. Supports BOTH LeRobot v2/v2.1 (per-episode files) AND LeRobot v3.0 (packed chunk/file Parquet + MP4 slicing)
  3. Supports `HF_ENDPOINT` + automatic `hf-mirror.com` fallback for reliable China access
  4. Transcodes AV1/H.264 videos to browser-universal short-GOP (`keyint=15`, `+faststart`) H.264 MP4
  5. Stamps tenant `org_id`, runs PyArrow precheck, and indexes frames for AI semantic search

Usage:
    cd apps/api && .venv/bin/python scripts/ingest_lerobot.py \
        --repo lerobot/aloha_sim_insertion_human --count 2
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import AsyncSessionLocal, engine
from app.core.storage import storage_client
from app.main import _ensure_additive_columns
from app.models import Base, Episode, User, UserRole
from app.schemas.episode import EpisodeIngestRequest
from app.services import quota_service
from app.services.episode_service import ingest_episode
from app.services.vision_service import index_episode_frames

DEFAULT_HF_ENDPOINTS = (
    "https://hf-mirror.com",
    "https://huggingface.co",
)


def parse_lerobot_meta(info: dict[str, Any], repo: str) -> dict[str, Any]:
    """Extracts FPS, robot type, joint names, camera keys, and v2/v3 path templates from info.json."""
    features = info.get("features") or {}
    fps = float(info.get("fps") or 30.0)
    robot_type = str(info.get("robot_type") or "").strip()
    codebase_version = str(info.get("codebase_version") or "v2.0")

    state_feat = features.get("observation.state") or {}
    state_names = state_feat.get("names")
    joint_names: list[str] = []
    if isinstance(state_names, list):
        joint_names = [str(n) for n in state_names]
    elif isinstance(state_names, dict):
        for val in state_names.values():
            if isinstance(val, list):
                joint_names.extend(str(n) for n in val)

    shape = state_feat.get("shape") or []
    dof = int(shape[0]) if isinstance(shape, list) and shape else len(joint_names)

    if not robot_type or robot_type.lower() == "aloha":
        lower_repo = repo.lower()
        if "aloha" in lower_repo or "aloha" in robot_type.lower() or dof >= 14:
            robot_type = "aloha_bimanual"
        elif not robot_type:
            robot_type = "franka_panda"

    is_aloha = "aloha" in robot_type.lower() or "aloha" in repo.lower() or dof >= 14
    urdf_key = (
        "/robots/aloha/aloha_bimanual.urdf" if is_aloha else "/robots/panda/panda_primitive.urdf"
    )

    camera_keys: list[str] = []
    for k, feat in features.items():
        if not isinstance(feat, dict):
            continue
        dtype = str(feat.get("dtype") or "")
        if dtype in ("video", "image") or k.startswith("observation.images."):
            camera_keys.append(k)

    data_path_tpl = str(
        info.get("data_path") or "data/chunk-{episode_chunk:03d}/episode_{episode_index:06d}.parquet"
    )
    video_path_tpl = str(
        info.get("video_path")
        or "videos/chunk-{episode_chunk:03d}/{video_key}/episode_{episode_index:06d}.mp4"
    )
    chunks_size = int(info.get("chunks_size") or 1000)
    is_v3 = "{file_index" in data_path_tpl or codebase_version.startswith("v3")

    return {
        "codebase_version": codebase_version,
        "is_v3": is_v3,
        "fps": fps,
        "robot_type": robot_type,
        "urdf_key": urdf_key,
        "joint_names": joint_names,
        "dof": dof,
        "camera_keys": camera_keys[:4],
        "data_path_tpl": data_path_tpl,
        "video_path_tpl": video_path_tpl,
        "chunks_size": chunks_size,
    }


def transcode_short_gop(
    input_mp4: Path,
    output_mp4: Path,
    *,
    start_sec: float | None = None,
    duration_sec: float | None = None,
) -> bool:
    """Slices (optional) and transcodes any codec (AV1/H.264) to browser-safe short-GOP MP4."""
    if shutil.which("ffmpeg") is None:
        return False
    cmd = ["ffmpeg", "-y", "-loglevel", "error"]
    if start_sec is not None and start_sec > 0:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(["-i", str(input_mp4)])
    if duration_sec is not None and duration_sec > 0:
        cmd.extend(["-t", f"{duration_sec:.3f}"])
    cmd.extend(
        [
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
    )
    subprocess.run(cmd, check=True, timeout=120)
    return True


def split_v3_parquet_episodes(
    packed_parquet_bytes: bytes,
    count: int,
    fps: float,
) -> list[tuple[int, bytes, float, float]]:
    """Splits a LeRobot v3 packed Parquet into [(ep_idx, pq_bytes, video_start_sec, duration_sec)]."""
    table = pq.read_table(BytesIO(packed_parquet_bytes))
    if "episode_index" not in table.column_names:
        dur = max(table.num_rows / max(fps, 1.0), 0.1)
        return [(0, packed_parquet_bytes, 0.0, dur)]

    ep_col = table["episode_index"].to_pylist()
    unique_eps: list[int] = []
    seen: set[int] = set()
    for val in ep_col:
        iv = int(val)
        if iv not in seen:
            seen.add(iv)
            unique_eps.append(iv)

    results: list[tuple[int, bytes, float, float]] = []
    cursor_sec = 0.0
    for ep_idx in unique_eps[:count]:
        mask = pc.equal(table["episode_index"], pa.scalar(ep_idx, type=table["episode_index"].type))
        sub = table.filter(mask)
        if sub.num_rows == 0:
            continue
        # Re-zero timestamp per episode for clean 0..duration timeline scrubbing
        if "timestamp" in sub.column_names:
            ts_list = [float(x) for x in sub["timestamp"].to_pylist()]
            t0 = ts_list[0]
            rel_ts = [round(t - t0, 6) for t in ts_list]
            dur = max(rel_ts[-1] - rel_ts[0], sub.num_rows / max(fps, 1.0))
            col_idx = sub.schema.get_field_index("timestamp")
            sub = sub.set_column(col_idx, "timestamp", pa.array(rel_ts, type=pa.float32()))
        else:
            dur = max(sub.num_rows / max(fps, 1.0), 0.1)

        buf = BytesIO()
        pq.write_table(sub, buf, compression="snappy")
        results.append((ep_idx, buf.getvalue(), cursor_sec, dur))
        cursor_sec += sub.num_rows / max(fps, 1.0)
    return results


async def _fetch_first_reachable(
    client: httpx.AsyncClient,
    endpoints: list[str],
    repo: str,
    rel_path: str,
) -> tuple[bytes | None, str]:
    for ep in endpoints:
        url = f"{ep.rstrip('/')}/datasets/{repo}/resolve/main/{rel_path.lstrip('/')}"
        try:
            r = await client.get(url)
            if r.status_code == 200:
                return r.content, ep
        except httpx.HTTPError:
            continue
    return None, endpoints[0]


async def ingest_from_hf(
    repo: str,
    count: int,
    *,
    robot_type_override: str | None = None,
    fps_override: float | None = None,
    hf_endpoint: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[str]:
    storage_client.ensure_bucket()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_additive_columns)

    endpoints: list[str] = []
    if hf_endpoint:
        endpoints.append(hf_endpoint)
    env_ep = os.environ.get("HF_ENDPOINT", "").strip()
    if env_ep and env_ep not in endpoints:
        endpoints.append(env_ep)
    for ep in DEFAULT_HF_ENDPOINTS:
        if ep not in endpoints:
            endpoints.append(ep)

    ingested_codes: list[str] = []

    async with AsyncSessionLocal() as db:
        admin = (
            await db.execute(select(User).where(User.role == UserRole.ADMIN).limit(1))
        ).scalar_one_or_none()
        if admin is None:
            raise RuntimeError("请先运行 `python scripts/seed.py` 初始化管理员账号。")
        primary_org = await quota_service.resolve_user_primary_org(db, admin)

        async with httpx.AsyncClient(
            follow_redirects=True,
            timeout=90.0,
            transport=transport,
            trust_env=False,
        ) as client:
            info_bytes, active_ep = await _fetch_first_reachable(
                client, endpoints, repo, "meta/info.json"
            )
            if info_bytes:
                info = json.loads(info_bytes.decode("utf-8"))
                endpoints = [active_ep] + [e for e in endpoints if e != active_ep]
            else:
                info = {}
            meta = parse_lerobot_meta(info, repo)

            task_title = repo
            tasks_bytes, _ = await _fetch_first_reachable(
                client, endpoints, repo, "meta/tasks.jsonl"
            )
            if tasks_bytes:
                lines = tasks_bytes.decode("utf-8", errors="ignore").splitlines()
                if lines and lines[0].strip():
                    try:
                        task_obj = json.loads(lines[0])
                        if task_obj.get("task"):
                            task_title = str(task_obj["task"])
                    except json.JSONDecodeError:
                        pass

            fps = fps_override or meta["fps"]
            robot_type = robot_type_override or meta["robot_type"]
            repo_short = repo.split("/")[-1].replace("_", "-")[:16].upper()
            cam_candidates = meta["camera_keys"] or ["observation.images.top"]

            if meta["is_v3"]:
                pq_rel = meta["data_path_tpl"].format(chunk_index=0, file_index=0)
                print(f"[ingest] 检测到 LeRobot {meta['codebase_version']}，拉取打包数据 {pq_rel} ...")
                packed_pq, _ = await _fetch_first_reachable(client, endpoints, repo, pq_rel)
                if not packed_pq:
                    raise RuntimeError(f"无法从 HuggingFace 拉取 {repo}/{pq_rel}")
                sliced = split_v3_parquet_episodes(packed_pq, count=count, fps=fps)

                # Download each camera packed video once to slice per episode
                with tempfile.TemporaryDirectory() as tmpdir:
                    packed_videos: dict[str, Path] = {}
                    for cam_key in cam_candidates:
                        short_cam = cam_key.split(".")[-1]
                        vid_rel = meta["video_path_tpl"].format(
                            video_key=cam_key, chunk_index=0, file_index=0
                        )
                        print(f"[ingest] 拉取打包视频 {vid_rel} ...")
                        vbytes, _ = await _fetch_first_reachable(client, endpoints, repo, vid_rel)
                        if vbytes:
                            vp = Path(tmpdir) / f"packed_{short_cam}.mp4"
                            vp.write_bytes(vbytes)
                            packed_videos[short_cam] = vp

                    for ep_idx, ep_pq_bytes, v_start, v_dur in sliced:
                        ep_code = f"HF-{repo_short}-{ep_idx:03d}"
                        existing = (
                            await db.execute(select(Episode).where(Episode.episode_code == ep_code))
                        ).scalar_one_or_none()
                        if existing is not None:
                            print(f"[ingest] 跳过已存在轨迹 {ep_code}")
                            ingested_codes.append(ep_code)
                            continue

                        parquet_key = f"episodes/{ep_code}/episode.parquet"
                        storage_client.put_bytes(
                            parquet_key, ep_pq_bytes, content_type="application/octet-stream"
                        )
                        video_keys: dict[str, str] = {}
                        for short_cam, packed_path in packed_videos.items():
                            out_mp4 = Path(tmpdir) / f"{ep_code}_{short_cam}.mp4"
                            if transcode_short_gop(
                                packed_path, out_mp4, start_sec=v_start, duration_sec=v_dur
                            ):
                                vkey = f"episodes/{ep_code}/{short_cam}.mp4"
                                storage_client.put_file(vkey, out_mp4, content_type="video/mp4")
                                video_keys[short_cam] = vkey

                        req = EpisodeIngestRequest(
                            episode_code=ep_code,
                            dataset_name=repo,
                            robot_type=robot_type,
                            task_name=f"[HF 真实公开数据集] {task_title} (#{ep_idx + 1})",
                            fps=fps,
                            parquet_key=parquet_key,
                            video_keys=video_keys,
                            urdf_key=meta["urdf_key"],
                            joint_names=meta["joint_names"],
                            metadata_json={
                                "source": "huggingface_lerobot",
                                "codebase_version": meta["codebase_version"],
                                "repo": repo,
                                "endpoint": active_ep,
                                "cameras": list(video_keys.keys()),
                            },
                            run_precheck=True,
                        )
                        ep = await ingest_episode(db, req, admin, org_id=primary_org.id)
                        await index_episode_frames(db, ep)
                        ingested_codes.append(ep.episode_code)
                        print(
                            f"[ingest] ✅ 已入库真实 HF 轨迹 {ep.episode_code} "
                            f"({ep.num_frames} 帧, {ep.fps}Hz, 相机={list(video_keys.keys())}, "
                            f"RMSE={ep.tracking_rmse:.4f})"
                        )
            else:
                for i in range(count):
                    ep_code = f"HF-{repo_short}-{i:03d}"
                    existing = (
                        await db.execute(select(Episode).where(Episode.episode_code == ep_code))
                    ).scalar_one_or_none()
                    if existing is not None:
                        print(f"[ingest] 跳过已存在轨迹 {ep_code}")
                        ingested_codes.append(ep_code)
                        continue

                    chunk_idx = i // max(meta["chunks_size"], 1)
                    pq_rel = meta["data_path_tpl"].format(episode_chunk=chunk_idx, episode_index=i)
                    print(f"[ingest] 正在拉取 {repo}/{pq_rel} ...")
                    pq_bytes, _ = await _fetch_first_reachable(client, endpoints, repo, pq_rel)
                    if not pq_bytes:
                        raise RuntimeError(
                            f"无法从 HuggingFace 拉取 {repo}/{pq_rel}（已尝试 {', '.join(endpoints)}）"
                        )

                    parquet_key = f"episodes/{ep_code}/episode.parquet"
                    storage_client.put_bytes(
                        parquet_key, pq_bytes, content_type="application/octet-stream"
                    )

                    video_keys = {}
                    for cam_key in cam_candidates:
                        short_cam = cam_key.split(".")[-1]
                        vid_rel = meta["video_path_tpl"].format(
                            episode_chunk=chunk_idx, video_key=cam_key, episode_index=i
                        )
                        vid_bytes, _ = await _fetch_first_reachable(
                            client, endpoints, repo, vid_rel
                        )
                        if vid_bytes:
                            with tempfile.TemporaryDirectory() as tmpdir:
                                raw_mp4 = Path(tmpdir) / "raw.mp4"
                                opt_mp4 = Path(tmpdir) / "faststart.mp4"
                                raw_mp4.write_bytes(vid_bytes)
                                final_path = (
                                    opt_mp4 if transcode_short_gop(raw_mp4, opt_mp4) else raw_mp4
                                )
                                vkey = f"episodes/{ep_code}/{short_cam}.mp4"
                                storage_client.put_file(vkey, final_path, content_type="video/mp4")
                                video_keys[short_cam] = vkey

                    req = EpisodeIngestRequest(
                        episode_code=ep_code,
                        dataset_name=repo,
                        robot_type=robot_type,
                        task_name=f"[HF 真实公开数据集] {task_title} (#{i + 1})",
                        fps=fps,
                        parquet_key=parquet_key,
                        video_keys=video_keys,
                        urdf_key=meta["urdf_key"],
                        joint_names=meta["joint_names"],
                        metadata_json={
                            "source": "huggingface_lerobot",
                            "codebase_version": meta["codebase_version"],
                            "repo": repo,
                            "endpoint": active_ep,
                            "cameras": list(video_keys.keys()),
                        },
                        run_precheck=True,
                    )
                    ep = await ingest_episode(db, req, admin, org_id=primary_org.id)
                    await index_episode_frames(db, ep)
                    ingested_codes.append(ep.episode_code)
                    print(
                        f"[ingest] ✅ 已入库真实 HF 轨迹 {ep.episode_code} "
                        f"({ep.num_frames} 帧, {ep.fps}Hz, 相机={list(video_keys.keys())}, "
                        f"RMSE={ep.tracking_rmse:.4f})"
                    )

    return ingested_codes


def main() -> None:
    parser = argparse.ArgumentParser(
        description="EpiScope 2.1 — 从 HuggingFace 拉取真实 LeRobot v2/v3 具身数据集入库"
    )
    parser.add_argument(
        "--repo",
        default="lerobot/aloha_sim_insertion_human",
        help="HuggingFace LeRobot 数据集仓库名（默认 lerobot/aloha_sim_insertion_human）",
    )
    parser.add_argument("--count", type=int, default=2, help="拉取轨迹条数（默认 2）")
    parser.add_argument("--robot-type", default=None, help="可选：覆盖自动识别的 robot_type")
    parser.add_argument("--fps", type=float, default=None, help="可选：覆盖自动识别的 FPS")
    parser.add_argument(
        "--hf-endpoint",
        default=None,
        help="可选：指定镜像站（如 https://hf-mirror.com）",
    )
    args = parser.parse_args()
    asyncio.run(
        ingest_from_hf(
            args.repo,
            args.count,
            robot_type_override=args.robot_type,
            fps_override=args.fps,
            hf_endpoint=args.hf_endpoint,
        )
    )


if __name__ == "__main__":
    main()
