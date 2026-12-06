import pytest


@pytest.mark.asyncio
async def test_http_range_206_prefix_suffix_and_416(test_ctx):
    client = test_ctx["client"]
    token = test_ctx["tokens"]["algorithm"]
    raw_bytes: bytes = test_ctx["parquet_bytes"]
    total = len(raw_bytes)
    url = "/api/v1/media/stream/episodes/EP-TEST-1/episode.parquet"

    # 1. HEAD probe returns exact Content-Length & Accept-Ranges
    r_head = await client.head(url, headers={"Authorization": f"Bearer {token}"})
    assert r_head.status_code == 200
    assert r_head.headers["accept-ranges"] == "bytes"
    assert int(r_head.headers["content-length"]) == total

    # 2. Explicit range bytes=0-63 -> 206 Partial Content
    r_prefix = await client.get(
        url,
        headers={"Authorization": f"Bearer {token}", "Range": "bytes=0-63"},
    )
    assert r_prefix.status_code == 206
    assert r_prefix.headers["content-range"] == f"bytes 0-63/{total}"
    assert r_prefix.content == raw_bytes[:64]
    assert r_prefix.content[:4] == b"PAR1"  # Parquet magic header

    # 3. Suffix range bytes=-8 (hyparquet footer magic check) using ?token= query param
    r_suffix = await client.get(
        f"{url}?token={token}",
        headers={"Range": "bytes=-8"},
    )
    assert r_suffix.status_code == 206
    assert r_suffix.content == raw_bytes[-8:]
    assert r_suffix.content[-4:] == b"PAR1"  # Parquet magic footer

    # 4. Out-of-bounds range -> 416 Range Not Satisfiable
    r_oob = await client.get(
        url,
        headers={"Authorization": f"Bearer {token}", "Range": f"bytes={total + 10}-{total + 20}"},
    )
    assert r_oob.status_code == 416
    assert r_oob.headers["content-range"] == f"bytes */{total}"
