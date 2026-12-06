import time
from typing import Any

from redis.asyncio import Redis

from app.core.config import get_settings


class CacheClient:
    """Async Redis wrapper with automatic in-memory TTL fallback for local/test runs."""

    def __init__(self) -> None:
        self._redis: Redis | None = None
        self._fallback_store: dict[str, tuple[float, str]] = {}
        self._redis_available: bool | None = None

    async def _get_redis(self) -> Redis | None:
        if self._redis_available is False:
            return None
        if self._redis is None:
            try:
                client = Redis.from_url(
                    get_settings().redis_url,
                    encoding="utf-8",
                    decode_responses=True,
                    socket_connect_timeout=0.5,
                    socket_timeout=0.5,
                )
                await client.ping()
                self._redis = client
                self._redis_available = True
            except Exception:
                self._redis_available = False
                return None
        return self._redis

    async def get(self, key: str) -> str | None:
        r = await self._get_redis()
        if r is not None:
            try:
                return await r.get(key)
            except Exception:
                pass
        entry = self._fallback_store.get(key)
        if not entry:
            return None
        expires_at, val = entry
        if time.time() > expires_at:
            self._fallback_store.pop(key, None)
            return None
        return val

    async def setex(self, key: str, ttl_seconds: int, value: str) -> None:
        r = await self._get_redis()
        if r is not None:
            try:
                await r.setex(key, ttl_seconds, value)
                return
            except Exception:
                pass
        self._fallback_store[key] = (time.time() + ttl_seconds, value)

    async def health_check(self) -> dict[str, Any]:
        r = await self._get_redis()
        if r is not None:
            try:
                await r.ping()
                return {"status": "ok", "mode": "redis"}
            except Exception:
                pass
        return {"status": "degraded", "mode": "in_memory_fallback"}

    async def close(self) -> None:
        if self._redis is not None:
            await self._redis.aclose()
            self._redis = None


cache_client = CacheClient()
