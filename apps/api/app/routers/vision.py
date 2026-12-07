from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, resolve_tenant_scope
from app.models import User
from app.schemas.vision import (
    FrameIndexResponse,
    FrameSearchRequest,
    FrameSearchResponse,
    VlmQaJobOut,
    VlmQaRunRequest,
)
from app.services import episode_service, quota_service, vision_service

router = APIRouter(prefix="/vision", tags=["VLM Vision QA & Semantic Search"])


@router.post(
    "/episodes/{episode_id}/vlm-qa",
    response_model=VlmQaJobOut,
    status_code=status.HTTP_201_CREATED,
)
async def trigger_vlm_qa(
    episode_id: str,
    req: VlmQaRunRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> VlmQaJobOut:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    org, _ = await quota_service.enforce_ai_quota(db, current_user, feature="vlm_qa_job")
    job = await vision_service.run_vlm_qa_job(db, ep, current_user, req, org_id=org.id)
    return VlmQaJobOut.model_validate(job)


@router.get("/episodes/{episode_id}/vlm-qa", response_model=list[VlmQaJobOut])
async def list_episode_vlm_jobs(
    episode_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[VlmQaJobOut]:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    jobs = await vision_service.list_vlm_jobs(db, ep.id)
    return [VlmQaJobOut.model_validate(j) for j in jobs]


@router.post("/episodes/{episode_id}/index", response_model=FrameIndexResponse)
async def reindex_episode_frames(
    episode_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> FrameIndexResponse:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    count = await vision_service.index_episode_frames(db, ep)
    return FrameIndexResponse(episode_id=ep.id, indexed_count=count)


@router.post("/search", response_model=FrameSearchResponse)
async def search_visual_frames(
    req: FrameSearchRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> FrameSearchResponse:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    org, _ = await quota_service.enforce_ai_quota(db, current_user, feature="visual_search")
    res = await vision_service.search_frames(
        db, req, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    await quota_service.record_ai_usage(
        db,
        org.id,
        feature="visual_search",
        user_id=current_user.id,
        metadata={"query": req.query[:120], "hits": len(res.hits)},
    )
    return res
