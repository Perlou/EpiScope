"""Standalone Async Ingest Worker Daemon for EpiScope 2.0 (`python -m app.worker`).

Drains queued `IngestJob` records from Redis (`episcope:ingest_queue`) or PostgreSQL/SQLite
fallback polling so heavy Parquet normalization, ffmpeg short-GOP transcoding, and prechecks
run isolated from API pods and survive API restarts.
"""

from __future__ import annotations

import asyncio
import logging
import signal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import AsyncSessionLocal
from app.models.upload import IngestJob, IngestJobStatus
from app.services.upload_service import run_ingest_pipeline_job

logger = logging.getLogger("episcope.worker")


async def drain_queued_ingest_jobs_once(db: AsyncSession, limit: int = 10) -> int:
    """Processes up to `limit` queued ingest jobs once and returns count processed."""
    res = await db.execute(
        select(IngestJob)
        .where(IngestJob.status == IngestJobStatus.QUEUED)
        .order_by(IngestJob.created_at.asc())
        .limit(limit)
    )
    jobs = list(res.scalars().all())
    processed = 0
    for job in jobs:
        try:
            await run_ingest_pipeline_job(job.id)
            processed += 1
        except Exception as exc:
            logger.exception("Ingest job %s failed: %s", job.id, exc)
    return processed


async def worker_loop(poll_interval_sec: float = 1.5) -> None:
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    logger.info("EpiScope 2.0 Async Compute Worker started (poll=%.1fs)", poll_interval_sec)
    while not stop_event.is_set():
        async with AsyncSessionLocal() as db:
            count = await drain_queued_ingest_jobs_once(db)
            if count > 0:
                logger.info("Processed %d queued ingest job(s)", count)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=poll_interval_sec)
        except TimeoutError:
            continue
    logger.info("EpiScope 2.0 Async Compute Worker stopped cleanly.")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(worker_loop())
