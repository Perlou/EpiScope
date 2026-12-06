from __future__ import annotations

import hashlib
import json

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dataset import DatasetVersion, DatasetVersionItem, TimelineEvent
from app.models.episode import Episode
from app.models.user import User
from app.schemas.pipeline import (
    DatasetVersionCreate,
    DatasetVersionDiffResponse,
    DatasetVersionOut,
    TimelineEventCreate,
)
from app.services import episode_service


async def list_events(db: AsyncSession, episode_id: str) -> list[TimelineEvent]:
    stmt = (
        select(TimelineEvent)
        .where(TimelineEvent.episode_id == episode_id)
        .order_by(TimelineEvent.start_time_sec.asc())
    )
    return list((await db.execute(stmt)).scalars().all())


async def create_event(
    db: AsyncSession,
    episode_id: str,
    req: TimelineEventCreate,
    actor: User,
) -> TimelineEvent:
    ep = await episode_service.get_episode_by_id_or_code(db, episode_id)
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")

    ev = TimelineEvent(
        episode_id=ep.id,
        author_id=actor.id,
        label=req.label.strip(),
        start_time_sec=req.start_time_sec,
        end_time_sec=min(req.end_time_sec, max(ep.duration_sec, req.end_time_sec)),
        color=req.color,
        note=req.note.strip(),
        metadata_json=req.metadata_json,
    )
    db.add(ev)
    await db.commit()
    await db.refresh(ev)
    return ev


async def delete_event(db: AsyncSession, event_id: str) -> None:
    ev = (await db.execute(select(TimelineEvent).where(TimelineEvent.id == event_id))).scalar_one_or_none()
    if ev is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="事件片段不存在")
    await db.delete(ev)
    await db.commit()


async def create_dataset_version(
    db: AsyncSession,
    req: DatasetVersionCreate,
    actor: User,
) -> tuple[DatasetVersion, list[DatasetVersionItem]]:
    dup = (
        await db.execute(
            select(DatasetVersion).where(
                DatasetVersion.name == req.name.strip(),
                DatasetVersion.version_tag == req.version_tag.strip(),
            )
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"数据集版本已存在: {req.name}@{req.version_tag}",
        )

    episodes: list[Episode]
    if req.episode_ids:
        res = await db.execute(
            select(Episode)
            .where(Episode.id.in_(req.episode_ids))
            .order_by(Episode.episode_code.asc())
        )
        episodes = list(res.scalars().all())
    else:
        episodes, _ = await episode_service.query_episodes(
            db,
            dataset_name=req.dataset_name,
            robot_type=req.robot_type,
            qa_status=req.qa_status,
            sort_by="code_asc",
            page=1,
            page_size=500,
        )

    if not episodes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="当前筛选条件下没有可冻结的 Episode（请确认已有对应状态的轨迹）",
        )

    manifest_fingerprint_src = [
        {
            "id": ep.id,
            "code": ep.episode_code,
            "parquet_key": ep.parquet_key,
            "num_frames": ep.num_frames,
        }
        for ep in episodes
    ]
    manifest_sha256 = hashlib.sha256(
        json.dumps(manifest_fingerprint_src, sort_keys=True).encode("utf-8")
    ).hexdigest()

    version = DatasetVersion(
        name=req.name.strip(),
        version_tag=req.version_tag.strip(),
        description=req.description.strip(),
        created_by=actor.id,
        is_frozen=True,
        manifest_sha256=manifest_sha256,
        episode_count=len(episodes),
        total_frames=sum(e.num_frames for e in episodes),
        total_duration_sec=round(sum(e.duration_sec for e in episodes), 2),
        filter_snapshot={
            "qa_status": req.qa_status.value if req.qa_status else None,
            "dataset_name": req.dataset_name,
            "robot_type": req.robot_type,
            "explicit_count": len(req.episode_ids) if req.episode_ids else None,
        },
    )
    db.add(version)
    await db.flush()

    items: list[DatasetVersionItem] = []
    for ep in episodes:
        item = DatasetVersionItem(
            version_id=version.id,
            episode_id=ep.id,
            episode_code=ep.episode_code,
            parquet_key=ep.parquet_key,
            video_keys=ep.video_keys,
            num_frames=ep.num_frames,
            duration_sec=ep.duration_sec,
            tracking_rmse=ep.tracking_rmse,
        )
        db.add(item)
        items.append(item)

    await db.commit()
    await db.refresh(version)
    return version, items


async def list_dataset_versions(db: AsyncSession) -> list[DatasetVersion]:
    res = await db.execute(select(DatasetVersion).order_by(DatasetVersion.created_at.desc()))
    return list(res.scalars().all())


async def get_dataset_version_detail(
    db: AsyncSession, version_id: str
) -> tuple[DatasetVersion, list[DatasetVersionItem]]:
    ver = (
        await db.execute(select(DatasetVersion).where(DatasetVersion.id == version_id))
    ).scalar_one_or_none()
    if ver is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="数据集版本不存在")
    items = list(
        (
            await db.execute(
                select(DatasetVersionItem)
                .where(DatasetVersionItem.version_id == ver.id)
                .order_by(DatasetVersionItem.episode_code.asc())
            )
        )
        .scalars()
        .all()
    )
    return ver, items


async def diff_dataset_versions(
    db: AsyncSession, base_id: str, target_id: str
) -> DatasetVersionDiffResponse:
    base_ver, base_items = await get_dataset_version_detail(db, base_id)
    target_ver, target_items = await get_dataset_version_detail(db, target_id)

    base_codes = {i.episode_code for i in base_items}
    target_codes = {i.episode_code for i in target_items}

    added = sorted(target_codes - base_codes)
    removed = sorted(base_codes - target_codes)
    unchanged = len(base_codes & target_codes)

    return DatasetVersionDiffResponse(
        base_version=DatasetVersionOut.model_validate(base_ver),
        target_version=DatasetVersionOut.model_validate(target_ver),
        added_episodes=added,
        removed_episodes=removed,
        unchanged_count=unchanged,
        frame_delta=target_ver.total_frames - base_ver.total_frames,
        duration_delta_sec=round(target_ver.total_duration_sec - base_ver.total_duration_sec, 2),
    )
