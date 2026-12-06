"""Command-line interface for EpiScope 2.0 (`episcope upload | pull | search | versions`)."""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Sequence

from episcope.client import EpiScopeClient


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="episcope",
        description="EpiScope 2.0 Embodied AI Data Platform CLI (Edge Upload / Dataset Pull / Semantic Search)",
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("EPISCOPE_BASE_URL", "http://127.0.0.1:8001"),
        help="EpiScope API base URL (default: env EPISCOPE_BASE_URL or http://127.0.0.1:8001)",
    )
    parser.add_argument(
        "--api-key",
        default=os.environ.get("EPISCOPE_API_KEY", ""),
        help="Scoped API Key (epi_live_...) or JWT token",
    )

    sub = parser.add_subparsers(dest="command", required=True)

    p_up = sub.add_parser("upload", help="Multipart upload a Parquet recording & run async ingest")
    p_up.add_argument("path", help="Local .parquet file path")
    p_up.add_argument("--episode-code", default=None, help="Optional Episode code")
    p_up.add_argument("--dataset", default="cli/edge-upload", help="Target dataset name")
    p_up.add_argument("--task", default="边缘机台自动上传轨迹", help="Task description")
    p_up.add_argument("--fps", type=float, default=30.0, help="Recording FPS")

    p_pull = sub.add_parser("pull", help="Pull an immutable dataset version to a local directory")
    p_pull.add_argument("version_id", help="Dataset version UUID")
    p_pull.add_argument("--out", default="./episcope_dataset", help="Output directory")

    p_search = sub.add_parser("search", help="Natural language semantic frame search")
    p_search.add_argument("query", help="Search query (Chinese or English)")
    p_search.add_argument("--top-k", type=int, default=5, help="Max results")

    sub.add_parser("versions", help="List frozen dataset versions")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    client = EpiScopeClient(args.base_url, token=args.api_key or None)
    try:
        if args.command == "upload":
            job = client.upload_episode_parquet(
                args.path,
                episode_code=args.episode_code,
                dataset_name=args.dataset,
                task_name=args.task,
                fps=args.fps,
            )
            print(json.dumps(job, ensure_ascii=False, indent=2))
            return 0

        if args.command == "pull":
            ds = client.load_dataset_version(args.version_id)
            paths = ds.download_to_dir(args.out)
            print(f"[episcope] 已拉取 {len(paths)} 条轨迹至 {args.out} (SHA256: {ds.manifest_sha256[:16]})")
            return 0

        if args.command == "search":
            res = client.search_frames(args.query, top_k=args.top_k)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0

        if args.command == "versions":
            vers = client.list_dataset_versions()
            print(json.dumps(vers, ensure_ascii=False, indent=2))
            return 0
    finally:
        client.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
