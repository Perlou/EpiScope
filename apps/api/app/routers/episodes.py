from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.security import require_roles, require_scope, resolve_tenant_scope
from app.core.storage import storage_client
from app.models.audit_log import AuditLog
from app.models.episode import QAStatus
from app.models.user import User, UserRole
from app.schemas.episode import (
    EpisodeIngestRequest,
    EpisodeListResponse,
    EpisodeOut,
    MediaUrlsResponse,
    TrainingManifestResponse,
)
from app.services import episode_service, media_service, precheck_service

router = APIRouter(prefix="/episodes", tags=["Episodes"])


@router.get("", response_model=EpisodeListResponse)
async def list_episodes(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(require_scope("episodes:read"))],
    dataset_name: str | None = None,
    robot_type: str | None = None,
    qa_status: QAStatus | None = None,
    has_anomalies: bool | None = None,
    min_drop_frames: int | None = Query(default=None, ge=0),
    min_tracking_rmse: float | None = Query(default=None, ge=0.0),
    q: str | None = None,
    sort_by: str = "created_at_desc",
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> EpisodeListResponse:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    rows, total = await episode_service.query_episodes(
        db,
        org_id=org_id,
        include_legacy_unscoped=include_legacy,
        dataset_name=dataset_name,
        robot_type=robot_type,
        qa_status=qa_status,
        has_anomalies=has_anomalies,
        min_drop_frames=min_drop_frames,
        min_tracking_rmse=min_tracking_rmse,
        q=q,
        sort_by=sort_by,
        page=page,
        page_size=page_size,
    )
    return EpisodeListResponse(
        items=[EpisodeOut.model_validate(r) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/export/manifest", response_model=TrainingManifestResponse)
async def export_training_manifest(
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(require_scope("datasets:read"))],
    qa_status: QAStatus = QAStatus.APPROVED,
    robot_type: str | None = None,
    dataset_name: str | None = None,
) -> TrainingManifestResponse:
    return await episode_service.export_training_manifest(
        db,
        qa_status=qa_status,
        robot_type=robot_type,
        dataset_name=dataset_name,
    )


@router.get("/{episode_id}", response_model=EpisodeOut)
async def get_episode(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(require_scope("episodes:read"))],
) -> EpisodeOut:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    return EpisodeOut.model_validate(ep)


@router.post("/ingest", response_model=EpisodeOut, status_code=status.HTTP_201_CREATED)
async def ingest_episode(
    body: EpisodeIngestRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User, Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM, scope="ingest:write"))
    ],
) -> EpisodeOut:
    org_id, _ = await resolve_tenant_scope(db, actor)
    ep = await episode_service.ingest_episode(db, body, actor, org_id=org_id)
    return EpisodeOut.model_validate(ep)


@router.post("/{episode_id}/precheck", response_model=EpisodeOut)
async def trigger_precheck(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User, Depends(require_roles(UserRole.ADMIN, UserRole.ALGORITHM, scope="ingest:write"))
    ],
) -> EpisodeOut:
    org_id, include_legacy = await resolve_tenant_scope(db, actor)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    try:
        await precheck_service.run_episode_precheck(db, ep)
    except FileNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Parquet 文件不存在: {ep.parquet_key}",
        ) from exc

    db.add(
        AuditLog(
            episode_id=ep.id,
            actor_id=actor.id,
            actor_role=actor.role,
            action="precheck_run",
            from_status=ep.qa_status,
            to_status=ep.qa_status,
            reason="手动重跑自动预检",
            payload_json=ep.precheck_summary,
        )
    )
    await db.commit()
    await db.refresh(ep)
    return EpisodeOut.model_validate(ep)


@router.get("/{episode_id}/media/urls", response_model=MediaUrlsResponse)
async def get_episode_media_urls(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(require_scope("episodes:read"))],
) -> MediaUrlsResponse:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")

    prefix = get_settings().api_v1_prefix
    parquet_proxy = f"{prefix}/media/stream/{ep.parquet_key.lstrip('/')}"
    parquet_presigned = await media_service.get_cached_presigned_url(ep.parquet_key)

    video_urls: dict[str, str] = {}
    video_presigned: dict[str, str] = {}
    for cam, obj_key in (ep.video_keys or {}).items():
        video_urls[cam] = f"{prefix}/media/stream/{obj_key.lstrip('/')}"
        presigned = await media_service.get_cached_presigned_url(obj_key)
        if presigned:
            video_presigned[cam] = presigned

    urdf_url = (
        ep.urdf_key
        if ep.urdf_key.startswith("/") or ep.urdf_key.startswith("http")
        else f"{prefix}/media/stream/{ep.urdf_key.lstrip('/')}"
    )

    return MediaUrlsResponse(
        episode_id=ep.id,
        parquet_url=parquet_proxy,
        parquet_presigned_url=parquet_presigned,
        video_urls=video_urls,
        video_presigned_urls=video_presigned,
        urdf_url=urdf_url,
        storage_backend=storage_client.backend,
    )
