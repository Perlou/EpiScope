from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import boto3
from botocore.client import Config
from botocore.exceptions import ClientError

from app.core.config import get_settings


@dataclass(slots=True)
class ObjectMeta:
    size: int
    content_type: str
    etag: str


def _guess_content_type(key: str) -> str:
    lower = key.lower()
    if lower.endswith(".mp4"):
        return "video/mp4"
    if lower.endswith(".parquet"):
        return "application/octet-stream"
    if lower.endswith(".urdf") or lower.endswith(".xml"):
        return "application/xml"
    if lower.endswith(".json"):
        return "application/json"
    return "application/octet-stream"


def _sanitize_key(object_key: str) -> str:
    cleaned = object_key.lstrip("/")
    if ".." in Path(cleaned).parts:
        raise ValueError(f"Unsafe object key: {object_key}")
    return cleaned


class ObjectStorageClient:
    """
    Unified object storage abstraction supporting:
    1. MinIO / S3 with dual endpoints (internal for backend IO, public for browser presigned URLs)
    2. Local filesystem backend for fast CI/pytest and zero-Docker local runs
    """

    def __init__(self) -> None:
        self._s3_internal: Any = None
        self._s3_public: Any = None

    @property
    def backend(self) -> str:
        return get_settings().storage_backend.lower()

    def _get_s3_internal(self) -> Any:
        if self._s3_internal is None:
            s = get_settings()
            self._s3_internal = boto3.client(
                "s3",
                endpoint_url=s.minio_internal_endpoint,
                aws_access_key_id=s.minio_root_user,
                aws_secret_access_key=s.minio_root_password,
                region_name=s.minio_region,
                config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
            )
        return self._s3_internal

    def _get_s3_public(self) -> Any:
        if self._s3_public is None:
            s = get_settings()
            self._s3_public = boto3.client(
                "s3",
                endpoint_url=s.minio_public_endpoint,
                aws_access_key_id=s.minio_root_user,
                aws_secret_access_key=s.minio_root_password,
                region_name=s.minio_region,
                config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
            )
        return self._s3_public

    def _local_path(self, object_key: str) -> Path:
        key = _sanitize_key(object_key)
        base = get_settings().resolved_local_storage_path
        full = (base / key).resolve()
        if not str(full).startswith(str(base)):
            raise ValueError(f"Path traversal blocked: {object_key}")
        return full

    def ensure_bucket(self) -> None:
        if self.backend == "local":
            get_settings().resolved_local_storage_path.mkdir(parents=True, exist_ok=True)
            return
        client = self._get_s3_internal()
        bucket = get_settings().minio_bucket
        try:
            client.head_bucket(Bucket=bucket)
        except ClientError:
            client.create_bucket(Bucket=bucket)

    def put_bytes(self, object_key: str, data: bytes, content_type: str | None = None) -> None:
        key = _sanitize_key(object_key)
        ct = content_type or _guess_content_type(key)
        if self.backend == "local":
            p = self._local_path(key)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)
            return
        self.ensure_bucket()
        self._get_s3_internal().put_object(
            Bucket=get_settings().minio_bucket,
            Key=key,
            Body=data,
            ContentType=ct,
        )

    def put_file(self, object_key: str, local_file: Path, content_type: str | None = None) -> None:
        self.put_bytes(object_key, local_file.read_bytes(), content_type=content_type)

    def get_bytes(self, object_key: str) -> bytes:
        key = _sanitize_key(object_key)
        if self.backend == "local":
            p = self._local_path(key)
            if not p.is_file():
                raise FileNotFoundError(key)
            return p.read_bytes()
        try:
            resp = self._get_s3_internal().get_object(
                Bucket=get_settings().minio_bucket, Key=key
            )
            return resp["Body"].read()
        except ClientError as exc:
            raise FileNotFoundError(key) from exc

    def head_object(self, object_key: str) -> ObjectMeta:
        key = _sanitize_key(object_key)
        if self.backend == "local":
            p = self._local_path(key)
            if not p.is_file():
                raise FileNotFoundError(key)
            stat = p.stat()
            etag = f'"{stat.st_size}-{int(stat.st_mtime_ns)}"'
            return ObjectMeta(size=stat.st_size, content_type=_guess_content_type(key), etag=etag)
        try:
            resp = self._get_s3_internal().head_object(
                Bucket=get_settings().minio_bucket, Key=key
            )
            return ObjectMeta(
                size=int(resp["ContentLength"]),
                content_type=resp.get("ContentType") or _guess_content_type(key),
                etag=resp.get("ETag", ""),
            )
        except ClientError as exc:
            raise FileNotFoundError(key) from exc

    def iter_range(
        self, object_key: str, start: int, end: int, chunk_size: int = 65536
    ) -> Iterator[bytes]:
        key = _sanitize_key(object_key)
        if self.backend == "local":
            p = self._local_path(key)
            if not p.is_file():
                raise FileNotFoundError(key)
            remaining = end - start + 1
            with p.open("rb") as f:
                f.seek(start)
                while remaining > 0:
                    data = f.read(min(chunk_size, remaining))
                    if not data:
                        break
                    remaining -= len(data)
                    yield data
            return

        resp = self._get_s3_internal().get_object(
            Bucket=get_settings().minio_bucket,
            Key=key,
            Range=f"bytes={start}-{end}",
        )
        body = resp["Body"]
        try:
            while True:
                chunk = body.read(chunk_size)
                if not chunk:
                    break
                yield chunk
        finally:
            body.close()

    def generate_presigned_url(self, object_key: str, expires_in: int = 900) -> str | None:
        if self.backend != "s3":
            return None
        key = _sanitize_key(object_key)
        return self._get_s3_public().generate_presigned_url(
            ClientMethod="get_object",
            Params={"Bucket": get_settings().minio_bucket, "Key": key},
            ExpiresIn=expires_in,
        )

    def health_check(self) -> dict[str, Any]:
        if self.backend == "local":
            return {"status": "ok", "mode": "local_fs"}
        try:
            self._get_s3_internal().head_bucket(Bucket=get_settings().minio_bucket)
            return {"status": "ok", "mode": "s3_minio"}
        except Exception as exc:
            return {"status": "error", "mode": "s3_minio", "detail": str(exc)}


storage_client = ObjectStorageClient()
