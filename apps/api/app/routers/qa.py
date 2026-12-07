from typing import Annotated

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, require_roles, resolve_tenant_scope
from app.models.user import User, UserRole
from app.schemas.episode import EpisodeOut
from app.schemas.qa import (
    AuditLogOut,
    BatchStatusTransitionRequest,
    BatchTransitionResponse,
    QAAnalyticsResponse,
    QAAnnotationCreate,
    QAAnnotationOut,
    QAAnnotationPatch,
    StatusTransitionRequest,
)
from app.services import qa_service

router = APIRouter(tags=["QA Workflow"])


@router.post("/episodes/{episode_id}/status", response_model=EpisodeOut)
async def transition_status(
    episode_id: str,
    body: StatusTransitionRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User, Depends(require_roles(UserRole.ADMIN, UserRole.REVIEWER, scope="qa:write"))
    ],
) -> EpisodeOut:
    ep = await qa_service.transition_episode_status(db, episode_id, body, actor)
    return EpisodeOut.model_validate(ep)


@router.get("/episodes/{episode_id}/annotations", response_model=list[QAAnnotationOut])
async def get_annotations(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(get_current_user)],
) -> list[QAAnnotationOut]:
    rows = await qa_service.list_annotations(db, episode_id)
    return [QAAnnotationOut.model_validate(r) for r in rows]


@router.post(
    "/episodes/{episode_id}/annotations",
    response_model=QAAnnotationOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_annotation(
    episode_id: str,
    body: QAAnnotationCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User, Depends(require_roles(UserRole.ADMIN, UserRole.REVIEWER, scope="qa:write"))
    ],
) -> QAAnnotationOut:
    ann = await qa_service.create_human_annotation(db, episode_id, body, actor)
    return QAAnnotationOut.model_validate(ann)


@router.patch("/annotations/{annotation_id}", response_model=QAAnnotationOut)
async def update_annotation(
    annotation_id: str,
    body: QAAnnotationPatch,
    db: Annotated[AsyncSession, Depends(get_db)],
    _actor: Annotated[User, Depends(require_roles(UserRole.ADMIN, UserRole.REVIEWER))],
) -> QAAnnotationOut:
    ann = await qa_service.patch_annotation(db, annotation_id, body)
    return QAAnnotationOut.model_validate(ann)


@router.get("/episodes/{episode_id}/audit-logs", response_model=list[AuditLogOut])
async def get_audit_logs(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(get_current_user)],
) -> list[AuditLogOut]:
    rows = await qa_service.list_audit_logs(db, episode_id)
    out: list[AuditLogOut] = []
    for log, username in rows:
        item = AuditLogOut.model_validate(log)
        item.actor_username = username
        out.append(item)
    return out


@router.get("/qa/analytics", response_model=QAAnalyticsResponse)
async def get_qa_analytics(
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user)],
) -> QAAnalyticsResponse:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    return await qa_service.get_qa_analytics(
        db, org_id=org_id, include_legacy=include_legacy
    )


@router.post("/qa/batch-transition", response_model=BatchTransitionResponse)
async def batch_transition_qa_status(
    body: BatchStatusTransitionRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[
        User, Depends(require_roles(UserRole.ADMIN, UserRole.REVIEWER, scope="qa:write"))
    ],
) -> BatchTransitionResponse:
    org_id, include_legacy = await resolve_tenant_scope(db, actor)
    return await qa_service.batch_transition_episodes(
        db,
        body,
        actor,
        org_id=org_id,
        include_legacy=include_legacy,
    )
