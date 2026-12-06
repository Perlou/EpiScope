from typing import Annotated

from fastapi import APIRouter, Depends, Header, Response

from app.core.security import get_current_user_media
from app.models.user import User
from app.services.media_service import build_range_response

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
