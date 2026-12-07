from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.copilot import stream_copilot_chat
from app.core.database import get_db
from app.core.security import require_scope
from app.models.user import User
from app.schemas.agent import AgentChatRequest
from app.services import quota_service

router = APIRouter(prefix="/agent", tags=["EpiCopilot"])


@router.post("/chat")
async def chat_with_copilot(
    body: AgentChatRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(require_scope("agent:invoke"))],
) -> StreamingResponse:
    org, _ = await quota_service.enforce_ai_quota(db, current_user, feature="ai_copilot")
    await quota_service.record_ai_usage(
        db,
        org.id,
        feature="ai_copilot",
        user_id=current_user.id,
        metadata={"episode_id": body.episode_id, "prompt_len": len(body.message)},
    )
    return StreamingResponse(
        stream_copilot_chat(db, body, current_user),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
