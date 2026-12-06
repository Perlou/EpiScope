from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.redis import cache_client
from app.core.storage import storage_client

router = APIRouter(tags=["Health"])


@router.get("/health")
async def health_check(db: Annotated[AsyncSession, Depends(get_db)]) -> dict:
    db_status = "ok"
    try:
        await db.execute(text("SELECT 1"))
    except Exception as exc:
        db_status = f"error: {exc}"

    redis_info = await cache_client.health_check()
    storage_info = storage_client.health_check()

    overall = "ok" if db_status == "ok" and storage_info["status"] == "ok" else "degraded"
    return {
        "status": overall,
        "database": db_status,
        "cache": redis_info,
        "storage": storage_info,
    }
