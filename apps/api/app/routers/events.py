from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user, require_roles
from app.models.user import User, UserRole
from app.schemas.pipeline import TimelineEventCreate, TimelineEventOut
from app.services import dataset_service

router = APIRouter(tags=["Timeline Events"])


@router.get("/episodes/{episode_id}/events", response_model=list[TimelineEventOut])
async def get_episode_events(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _user: Annotated[User, Depends(get_current_user)],
) -> list[TimelineEventOut]:
    rows = await dataset_service.list_events(db, episode_id)
    return [TimelineEventOut.model_validate(r) for r in rows]


@router.post(
    "/episodes/{episode_id}/events",
    response_model=TimelineEventOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_episode_event(
    episode_id: str,
    body: TimelineEventCreate,
    db: Annotated[AsyncSession, Depends(get_db)],
    actor: Annotated[User, Depends(require_roles(UserRole.ADMIN, UserRole.REVIEWER, UserRole.ALGORITHM))],
) -> TimelineEventOut:
    ev = await dataset_service.create_event(db, episode_id, body, actor)
    return TimelineEventOut.model_validate(ev)


@router.delete("/events/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_episode_event(
    event_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    _actor: Annotated[User, Depends(require_roles(UserRole.ADMIN, UserRole.REVIEWER))],
) -> Response:
    await dataset_service.delete_event(db, event_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
