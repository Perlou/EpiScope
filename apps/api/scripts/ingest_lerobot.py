"""HuggingFace LeRobot v2 / v2.1 / v3.0 Real Dataset Importer CLI.

Thin CLI wrapper around `app.services.hf_import_service`.

Usage:
    cd apps/api && .venv/bin/python scripts/ingest_lerobot.py \
        --repo lerobot/aloha_sim_insertion_human --count 2
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from pathlib import Path

import httpx
from sqlalchemy import select

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import AsyncSessionLocal, engine
from app.main import _ensure_additive_columns
from app.models import Base, User, UserRole
from app.services.hf_import_service import (
    DEFAULT_HF_ENDPOINTS,
    import_hf_dataset,
    parse_lerobot_meta,
    split_v3_parquet_episodes,
    transcode_short_gop,
)

__all__ = [
    "DEFAULT_HF_ENDPOINTS",
    "ingest_from_hf",
    "parse_lerobot_meta",
    "split_v3_parquet_episodes",
    "transcode_short_gop",
]


async def ingest_from_hf(
    repo: str,
    count: int,
    *,
    robot_type_override: str | None = None,
    fps_override: float | None = None,
    hf_endpoint: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[str]:
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_additive_columns)

    async with AsyncSessionLocal() as db:
        admin = (
            await db.execute(select(User).where(User.role == UserRole.ADMIN).limit(1))
        ).scalar_one_or_none()
        if admin is None:
            raise RuntimeError("请先运行 `python scripts/seed.py` 初始化管理员账号。")

        res = await import_hf_dataset(
            db,
            admin,
            repo,
            count=count,
            robot_type_override=robot_type_override,
            fps_override=fps_override,
            hf_endpoint=hf_endpoint,
            transport=transport,
            enforce_quota=False,
        )
        all_codes = [*res["imported_codes"], *res["skipped_codes"]]
        print(
            f"[ingest] ✅ 仓库 {res['repo']} ({res['codebase_version']} / {res['robot_type']})："
            f"新入库 {len(res['imported_codes'])} 条，跳过已存在 {len(res['skipped_codes'])} 条 -> {all_codes}"
        )
        return all_codes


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
