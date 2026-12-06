from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit_log import AuditLog
from app.models.episode import Episode, QAStatus
from app.models.user import User
from app.schemas.episode import (
    EpisodeIngestRequest,
    TrainingManifestItem,
    TrainingManifestResponse,
)
from app.services.precheck_service import run_episode_precheck


async def query_episodes(
    db: AsyncSession,
    *,
    org_id: str | None = None,
    include_legacy_unscoped: bool = True,
    dataset_name: str | None = None,
    robot_type: str | None = None,
    qa_status: QAStatus | None = None,
    has_anomalies: bool | None = None,
    min_drop_frames: int | None = None,
    min_tracking_rmse: float | None = None,
    q: str | None = None,
    sort_by: str = "created_at_desc",
    page: int = 1,
    page_size: int = 20,
) -> tuple[list[Episode], int]:
    stmt = select(Episode)
    count_stmt = select(func.count(Episode.id))

    filters = []
    if org_id is not None:
        if include_legacy_unscoped:
            filters.append(or_(Episode.org_id == org_id, Episode.org_id.is_(None)))
        else:
            filters.append(Episode.org_id == org_id)
    if dataset_name:
        filters.append(Episode.dataset_name == dataset_name)
    if robot_type:
        filters.append(Episode.robot_type == robot_type)
    if qa_status:
        filters.append(Episode.qa_status == qa_status)
    if has_anomalies is True:
        filters.append(
            or_(Episode.drop_frame_count > 0, Episode.velocity_spike_count > 0)
        )
    elif has_anomalies is False:
        filters.append(Episode.drop_frame_count == 0)
        filters.append(Episode.velocity_spike_count == 0)
    if min_drop_frames is not None:
        filters.append(Episode.drop_frame_count >= min_drop_frames)
    if min_tracking_rmse is not None:
        filters.append(Episode.tracking_rmse >= min_tracking_rmse)
    if q:
        like_pat = f"%{q.strip()}%"
        filters.append(
            or_(
                Episode.episode_code.ilike(like_pat),
                Episode.task_name.ilike(like_pat),
                Episode.dataset_name.ilike(like_pat),
            )
        )

    for cond in filters:
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    sort_map = {
        "created_at_desc": Episode.created_at.desc(),
        "drop_frame_count_desc": Episode.drop_frame_count.desc(),
        "tracking_rmse_desc": Episode.tracking_rmse.desc(),
        "duration_desc": Episode.duration_sec.desc(),
        "code_asc": Episode.episode_code.asc(),
    }
    stmt = stmt.order_by(sort_map.get(sort_by, Episode.created_at.desc()))

    total = int((await db.execute(count_stmt)).scalar_one())
    offset = (max(page, 1) - 1) * page_size
    rows = list((await db.execute(stmt.offset(offset).limit(page_size))).scalars().all())
    return rows, total


async def get_episode_by_id_or_code(
    db: AsyncSession,
    identifier: str,
    *,
    org_id: str | None = None,
    include_legacy_unscoped: bool = True,
) -> Episode | None:
    stmt = select(Episode).where(
        or_(Episode.id == identifier, Episode.episode_code == identifier)
    )
    if org_id is not None:
        if include_legacy_unscoped:
            stmt = stmt.where(or_(Episode.org_id == org_id, Episode.org_id.is_(None)))
        else:
            stmt = stmt.where(Episode.org_id == org_id)
    return (await db.execute(stmt)).scalar_one_or_none()


async def ingest_episode(
    db: AsyncSession,
    req: EpisodeIngestRequest,
    actor: User,
    *,
    org_id: str | None = None,
) -> Episode:
    existing = await get_episode_by_id_or_code(db, req.episode_code)
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Episode 编号已存在: {req.episode_code}",
        )

    episode = Episode(
        org_id=org_id,
        episode_code=req.episode_code,
        dataset_name=req.dataset_name,
        robot_type=req.robot_type,
        task_name=req.task_name,
        fps=req.fps,
        num_frames=0,
        duration_sec=0.0,
        parquet_key=req.parquet_key,
        video_keys=req.video_keys,
        urdf_key=req.urdf_key,
        joint_names=req.joint_names,
        qa_status=QAStatus.PENDING,
        metadata_json=req.metadata_json,
    )
    db.add(episode)
    await db.flush()

    if req.run_precheck:
        try:
            await run_episode_precheck(db, episode)
        except FileNotFoundError as exc:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Parquet 对象不存在，无法完成入库预检: {req.parquet_key}",
            ) from exc

    db.add(
        AuditLog(
            episode_id=episode.id,
            actor_id=actor.id,
            actor_role=actor.role,
            action="episode_ingest",
            from_status=None,
            to_status=QAStatus.PENDING,
            reason="Episode 入库注册并执行自动预检",
            payload_json={"parquet_key": req.parquet_key},
        )
    )
    await db.commit()
    await db.refresh(episode)
    return episode


async def export_training_manifest(
    db: AsyncSession,
    *,
    qa_status: QAStatus = QAStatus.APPROVED,
    robot_type: str | None = None,
    dataset_name: str | None = None,
) -> TrainingManifestResponse:
    rows, _ = await query_episodes(
        db,
        dataset_name=dataset_name,
        robot_type=robot_type,
        qa_status=qa_status,
        sort_by="code_asc",
        page=1,
        page_size=500,
    )
    items = [
        TrainingManifestItem(
            episode_id=ep.id,
            episode_code=ep.episode_code,
            dataset_name=ep.dataset_name,
            robot_type=ep.robot_type,
            task_name=ep.task_name,
            fps=ep.fps,
            num_frames=ep.num_frames,
            duration_sec=ep.duration_sec,
            parquet_key=ep.parquet_key,
            video_keys=ep.video_keys,
            tracking_rmse=ep.tracking_rmse,
        )
        for ep in rows
    ]
    return TrainingManifestResponse(
        generated_at=datetime.now(UTC),
        filter_qa_status=qa_status.value,
        total_episodes=len(items),
        total_frames=sum(i.num_frames for i in items),
        total_duration_sec=round(sum(i.duration_sec for i in items), 2),
        episodes=items,
    )
