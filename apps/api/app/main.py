import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect, text

from app.core.config import get_settings
from app.core.database import engine
from app.core.redis import cache_client
from app.core.storage import storage_client
from app.models import Base
from app.routers import (
    agent,
    auth,
    byoc,
    datasets,
    enterprise,
    episodes,
    events,
    health,
    media,
    qa,
    traces,
    uploads,
    vision,
)


def _ensure_additive_columns(sync_conn) -> None:
    """Safely adds additive v2.0 security columns on existing SQLite/Postgres local DBs."""
    insp = inspect(sync_conn)
    tables = set(insp.get_table_names())
    additions = [
        ("episodes", "org_id", "VARCHAR(36)"),
        ("dataset_versions", "org_id", "VARCHAR(36)"),
        ("byoc_storage_configs", "encrypted_credentials", "TEXT"),
    ]
    for tbl, col, ddl in additions:
        if tbl in tables:
            cols = {c["name"] for c in insp.get_columns(tbl)}
            if col not in cols:
                sync_conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN {col} {ddl}"))


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    storage_client.ensure_bucket()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_additive_columns)
    yield
    await cache_client.close()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title=settings.app_name,
        version="1.0.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "Content-Range",
            "Accept-Ranges",
            "Content-Length",
            "ETag",
            "X-Process-Time-Ms",
        ],
    )

    @app.middleware("http")
    async def add_process_time_header(request: Request, call_next):
        t0 = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - t0) * 1000
        response.headers["X-Process-Time-Ms"] = f"{elapsed_ms:.1f}"
        return response

    prefix = settings.api_v1_prefix
    app.include_router(health.router, prefix=prefix)
    app.include_router(auth.router, prefix=prefix)
    app.include_router(episodes.router, prefix=prefix)
    app.include_router(media.router, prefix=prefix)
    app.include_router(qa.router, prefix=prefix)
    app.include_router(agent.router, prefix=prefix)
    app.include_router(traces.router, prefix=prefix)
    app.include_router(uploads.router, prefix=prefix)
    app.include_router(events.router, prefix=prefix)
    app.include_router(datasets.router, prefix=prefix)
    app.include_router(enterprise.router, prefix=prefix)
    app.include_router(vision.router, prefix=prefix)
    app.include_router(byoc.router, prefix=prefix)
    return app


app = create_app()
