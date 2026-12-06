import re

from fastapi import HTTPException, Response, status
from fastapi.responses import StreamingResponse

from app.core.redis import cache_client
from app.core.storage import ObjectMeta, storage_client

RANGE_PATTERN = re.compile(r"^bytes=(\d*)-(\d*)$")


def parse_byte_range(range_header: str, total_size: int) -> tuple[int, int]:
    """
    Strictly parses RFC 9110 single byte-range header:
    - bytes=0-1023
    - bytes=1024-
    - bytes=-4096 (suffix range used by hyparquet Parquet footer reads)
    Raises 416 Range Not Satisfiable on invalid/out-of-bounds range.
    """
    match = RANGE_PATTERN.match(range_header.strip())
    if not match or total_size <= 0:
        raise HTTPException(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            detail="无效的 Range 请求头",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    start_str, end_str = match.groups()
    if not start_str and not end_str:
        raise HTTPException(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            detail="空的字节区间",
            headers={"Content-Range": f"bytes */{total_size}"},
        )

    if not start_str:
        # Suffix range: last N bytes
        suffix_len = int(end_str)
        if suffix_len <= 0:
            raise HTTPException(
                status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
                detail="后缀字节数必须大于 0",
                headers={"Content-Range": f"bytes */{total_size}"},
            )
        start = max(total_size - suffix_len, 0)
        end = total_size - 1
    else:
        start = int(start_str)
        end = int(end_str) if end_str else total_size - 1
        if start >= total_size or start > end:
            raise HTTPException(
                status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
                detail="请求字节区间超出文件大小",
                headers={"Content-Range": f"bytes */{total_size}"},
            )
        end = min(end, total_size - 1)

    return start, end


def build_range_response(
    object_key: str,
    range_header: str | None,
    head_only: bool = False,
) -> Response:
    try:
        meta: ObjectMeta = storage_client.head_object(object_key)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"对象不存在: {object_key}",
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    base_headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=300",
    }
    if meta.etag:
        base_headers["ETag"] = meta.etag

    if head_only:
        return Response(
            status_code=status.HTTP_200_OK,
            media_type=meta.content_type,
            headers={**base_headers, "Content-Length": str(meta.size)},
        )

    if range_header:
        start, end = parse_byte_range(range_header, meta.size)
        content_length = end - start + 1
        headers = {
            **base_headers,
            "Content-Range": f"bytes {start}-{end}/{meta.size}",
            "Content-Length": str(content_length),
        }
        return StreamingResponse(
            storage_client.iter_range(object_key, start, end),
            status_code=status.HTTP_206_PARTIAL_CONTENT,
            media_type=meta.content_type,
            headers=headers,
        )

    headers = {
        **base_headers,
        "Content-Length": str(meta.size),
    }
    return StreamingResponse(
        storage_client.iter_range(object_key, 0, max(meta.size - 1, 0)),
        status_code=status.HTTP_200_OK,
        media_type=meta.content_type,
        headers=headers,
    )


async def get_cached_presigned_url(object_key: str, ttl_seconds: int = 900) -> str | None:
    if storage_client.backend != "s3":
        return None
    cache_key = f"episcope:presign:{object_key}"
    cached = await cache_client.get(cache_key)
    if cached:
        return cached
    url = storage_client.generate_presigned_url(object_key, expires_in=ttl_seconds)
    if url:
        await cache_client.setex(cache_key, max(ttl_seconds - 60, 60), url)
    return url
