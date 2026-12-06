from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.security import get_current_user_media, resolve_tenant_scope
from app.models.user import User
from app.services import episode_service
from app.services.media_service import build_range_response, generate_or_get_timeline_sprite

router = APIRouter(prefix="/media", tags=["Media Range Streaming"])


@router.head("/stream/{object_key:path}")
async def head_media_object(
    object_key: str,
    _user: Annotated[User, Depends(get_current_user_media)],
) -> Response:
    return build_range_response(object_key=object_key, range_header=None, head_only=True)


@router.get("/stream/{object_key:path}")
async def stream_media_object(
    object_key: str,
    _user: Annotated[User, Depends(get_current_user_media)],
    range_header: Annotated[str | None, Header(alias="Range")] = None,
) -> Response:
    return build_range_response(object_key=object_key, range_header=range_header, head_only=False)


@router.get("/episodes/{episode_id}/sprite.jpg")
async def get_episode_timeline_sprite(
    episode_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(get_current_user_media)],
) -> Response:
    org_id, include_legacy = await resolve_tenant_scope(db, current_user)
    ep = await episode_service.get_episode_by_id_or_code(
        db, episode_id, org_id=org_id, include_legacy_unscoped=include_legacy
    )
    if ep is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Episode 不存在")

    jpg_bytes = generate_or_get_timeline_sprite(ep)
    if not jpg_bytes:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="该轨迹暂无可用的视频缩略图雪碧图"
        )
    return Response(
        content=jpg_bytes,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "private, max-age=3600",
            "X-Sprite-Cols": "5",
            "X-Sprite-Rows": "4",
            "X-Sprite-Count": "20",
        },
    )
