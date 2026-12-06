from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user
from app.models import User
from app.schemas.vision import (
    FrameIndexResponse,
    FrameSearchRequest,
    FrameSearchResponse,
    VlmQaJobOut,
    VlmQaRunRequest,
)
from app.services import episode_service, vision_service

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
    ep = await episode_service.get_episode_by_id_or_code(db, episode_id)
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    job = await vision_service.run_vlm_qa_job(db, ep, current_user, req)
    return VlmQaJobOut.model_validate(job)


@router.get("/episodes/{episode_id}/vlm-qa", response_model=list[VlmQaJobOut])
async def list_episode_vlm_jobs(
    episode_id: str,
    db: AsyncSession = Depends(get_db),
    _current_user: User = Depends(get_current_user),
) -> list[VlmQaJobOut]:
    ep = await episode_service.get_episode_by_id_or_code(db, episode_id)
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    jobs = await vision_service.list_vlm_jobs(db, ep.id)
    return [VlmQaJobOut.model_validate(j) for j in jobs]


@router.post("/episodes/{episode_id}/index", response_model=FrameIndexResponse)
async def reindex_episode_frames(
    episode_id: str,
    db: AsyncSession = Depends(get_db),
    _current_user: User = Depends(get_current_user),
) -> FrameIndexResponse:
    ep = await episode_service.get_episode_by_id_or_code(db, episode_id)
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")
    count = await vision_service.index_episode_frames(db, ep)
    return FrameIndexResponse(episode_id=ep.id, indexed_count=count)


@router.post("/search", response_model=FrameSearchResponse)
async def search_visual_frames(
    req: FrameSearchRequest,
    db: AsyncSession = Depends(get_db),
    _current_user: User = Depends(get_current_user),
) -> FrameSearchResponse:
    return await vision_service.search_frames(db, req)
