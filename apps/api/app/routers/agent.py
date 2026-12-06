from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.copilot import stream_copilot_chat
from app.core.database import get_db
from app.core.security import require_scope
from app.models.user import User
from app.schemas.agent import AgentChatRequest

router = APIRouter(prefix="/agent", tags=["EpiCopilot"])


@router.post("/chat")
async def chat_with_copilot(
    body: AgentChatRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[User, Depends(require_scope("agent:invoke"))],
) -> StreamingResponse:
    return StreamingResponse(
        stream_copilot_chat(db, body, current_user),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
