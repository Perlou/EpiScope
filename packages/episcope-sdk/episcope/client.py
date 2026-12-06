"""EpiScope Python SDK for Embodied AI training pipelines and edge teleop collectors.

Example:
    >>> from episcope import EpiScopeClient
    >>> client = EpiScopeClient("http://localhost:8000", email="algo@episcope.dev", password="EpiScope123!")
    >>> ds = client.load_dataset_version("<version_id>")
    >>> for item in ds.items:
    ...     pq_bytes = ds.download_parquet_bytes(item)
"""

from __future__ import annotations

import hashlib
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx


@dataclass(slots=True)
class DatasetSnapshot:
    client: EpiScopeClient
    version_id: str
    name: str
    version_tag: str
    manifest_sha256: str
    episode_count: int
    total_frames: int
    total_duration_sec: float
    items: list[dict[str, Any]]

    def download_parquet_bytes(self, item: dict[str, Any]) -> bytes:
        key = str(item["parquet_key"]).lstrip("/")
        resp = self.client._http.get(
            f"/api/v1/media/stream/{key}",
            headers=self.client._auth_headers(),
        )
        resp.raise_for_status()
        return resp.content

    def download_to_dir(self, output_dir: str | Path) -> list[Path]:
        out = Path(output_dir)
        out.mkdir(parents=True, exist_ok=True)
        paths: list[Path] = []
        for item in self.items:
            p = out / f"{item['episode_code']}.parquet"
            p.write_bytes(self.download_parquet_bytes(item))
            paths.append(p)
        return paths


class EpiScopeClient:
    """Synchronous Python client supporting multipart uploads, ingest job polling, and immutable dataset loading."""

    def __init__(
        self,
        base_url: str = "http://localhost:8000",
        *,
        token: str | None = None,
        email: str | None = None,
        password: str | None = None,
        timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._http = httpx.Client(base_url=self.base_url, timeout=timeout, transport=transport)
        self._token = token
        if not self._token and email and password:
            self.login(email, password)

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> EpiScopeClient:
        return self

    def __exit__(self, *_args: object) -> None:
        self.close()

    def _auth_headers(self) -> dict[str, str]:
        if not self._token:
            raise RuntimeError("尚未认证，请传入 token 或先调用 login(email, password)")
        return {"Authorization": f"Bearer {self._token}"}

    def login(self, email: str, password: str) -> str:
        r = self._http.post("/api/v1/auth/login", json={"email": email, "password": password})
        r.raise_for_status()
        self._token = str(r.json()["access_token"])
        return self._token

    def upload_episode_parquet(
        self,
        parquet_path: str | Path,
        *,
        episode_code: str | None = None,
        dataset_name: str = "episcope/sdk_upload",
        robot_type: str = "franka_panda",
        task_name: str = "SDK 上传轨迹",
        fps: float = 30.0,
        chunk_size: int = 2 * 1024 * 1024,
        wait: bool = True,
        poll_interval_sec: float = 0.25,
        timeout_sec: float = 60.0,
    ) -> dict[str, Any]:
        """Uploads a Parquet episode using SHA-256 deduplication + chunked multipart upload."""
        path = Path(parquet_path)
        raw = path.read_bytes()
        sha256 = hashlib.sha256(raw).hexdigest()

        init_resp = self._http.post(
            "/api/v1/uploads/multipart/init",
            headers=self._auth_headers(),
            json={
                "filename": path.name,
                "content_type": "application/octet-stream",
                "total_size": len(raw),
                "chunk_size": chunk_size,
                "sha256": sha256,
                "episode_code": episode_code,
                "dataset_name": dataset_name,
                "robot_type": robot_type,
                "task_name": task_name,
                "fps": fps,
            },
        )
        init_resp.raise_for_status()
        init_data = init_resp.json()
        upload_id = init_data["upload_id"]

        if not init_data.get("deduplicated"):
            uploaded_set = set(init_data.get("uploaded_part_numbers", []))
            total_parts = max(math.ceil(len(raw) / chunk_size), 1)
            for part_num in range(1, total_parts + 1):
                if part_num in uploaded_set:
                    continue
                start = (part_num - 1) * chunk_size
                end = min(start + chunk_size, len(raw))
                pr = self._http.put(
                    f"/api/v1/uploads/multipart/{upload_id}/parts/{part_num}",
                    headers={**self._auth_headers(), "Content-Type": "application/octet-stream"},
                    content=raw[start:end],
                )
                pr.raise_for_status()

        comp_resp = self._http.post(
            f"/api/v1/uploads/multipart/{upload_id}/complete",
            headers=self._auth_headers(),
        )
        comp_resp.raise_for_status()
        job = comp_resp.json()["job"]
        if not wait:
            return job
        return self.wait_for_ingest_job(
            job["id"], poll_interval_sec=poll_interval_sec, timeout_sec=timeout_sec
        )

    def wait_for_ingest_job(
        self,
        job_id: str,
        *,
        poll_interval_sec: float = 0.25,
        timeout_sec: float = 60.0,
    ) -> dict[str, Any]:
        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            r = self._http.get(f"/api/v1/ingest-jobs/{job_id}", headers=self._auth_headers())
            r.raise_for_status()
            job = r.json()
            if job["status"] in ("ready", "failed"):
                return job
            time.sleep(poll_interval_sec)
        raise TimeoutError(f"等待入湖任务超时: {job_id}")

    def list_dataset_versions(self) -> list[dict[str, Any]]:
        r = self._http.get("/api/v1/datasets/versions", headers=self._auth_headers())
        r.raise_for_status()
        return list(r.json())

    def create_dataset_version(
        self,
        name: str,
        version_tag: str,
        *,
        description: str = "",
        qa_status: str = "approved",
        robot_type: str | None = None,
        episode_ids: list[str] | None = None,
    ) -> DatasetSnapshot:
        r = self._http.post(
            "/api/v1/datasets/versions",
            headers=self._auth_headers(),
            json={
                "name": name,
                "version_tag": version_tag,
                "description": description,
                "qa_status": qa_status,
                "robot_type": robot_type,
                "episode_ids": episode_ids,
            },
        )
        r.raise_for_status()
        d = r.json()
        return DatasetSnapshot(
            client=self,
            version_id=d["id"],
            name=d["name"],
            version_tag=d["version_tag"],
            manifest_sha256=d["manifest_sha256"],
            episode_count=d["episode_count"],
            total_frames=d["total_frames"],
            total_duration_sec=d["total_duration_sec"],
            items=d["items"],
        )

    def load_dataset_version(self, version_id: str) -> DatasetSnapshot:
        r = self._http.get(f"/api/v1/datasets/versions/{version_id}", headers=self._auth_headers())
        r.raise_for_status()
        d = r.json()
        return DatasetSnapshot(
            client=self,
            version_id=d["id"],
            name=d["name"],
            version_tag=d["version_tag"],
            manifest_sha256=d["manifest_sha256"],
            episode_count=d["episode_count"],
            total_frames=d["total_frames"],
            total_duration_sec=d["total_duration_sec"],
            items=d["items"],
        )

    def search_frames(
        self, query: str, *, top_k: int = 5, episode_id: str | None = None
    ) -> dict[str, Any]:
        r = self._http.post(
            "/api/v1/vision/search",
            headers=self._auth_headers(),
            json={"query": query, "top_k": top_k, "episode_id": episode_id},
        )
        r.raise_for_status()
        return dict(r.json())
