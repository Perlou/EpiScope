"""EpiCopilot Native Function Calling Orchestrator.

Zero black-box agent frameworks: uses official `openai.AsyncOpenAI` directly
with strict per-hop/per-tool timeout budgets, SSE streaming, server-side grounding,
automatic deterministic fallback, and full `agent_traces` observability.
"""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator
from typing import Any

from openai import AsyncOpenAI
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.fallback import run_deterministic_fallback
from app.agent.prompts import build_system_prompt
from app.agent.tools import TOOLS_SCHEMA, execute_tool
from app.agent.tracer import TraceRecorder
from app.core.config import get_settings
from app.models.agent_trace import TraceStatus
from app.models.user import User
from app.schemas.agent import AgentChatRequest
from app.services import episode_service

MAX_TOOL_HOPS = 4
PER_TOOL_TIMEOUT_SEC = 5.0


def format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


async def stream_copilot_chat(
    db: AsyncSession,
    req: AgentChatRequest,
    user: User,
    *,
    openai_client: AsyncOpenAI | None = None,
) -> AsyncIterator[str]:
    settings = get_settings()
    session_id = req.session_id or str(uuid.uuid4())

    active_ep = (
        await episode_service.get_episode_by_id_or_code(db, req.episode_id)
        if req.episode_id
        else None
    )
    active_ep_id = active_ep.id if active_ep else req.episode_id
    active_ep_code = active_ep.episode_code if active_ep else None

    recorder = TraceRecorder(
        user_id=user.id,
        user_prompt=req.message,
        session_id=session_id,
        episode_id=active_ep_id,
        provider=settings.llm_provider,
        model_name=settings.llm_model,
    )

    yield format_sse(
        "trace_start",
        {"trace_id": recorder.trace_id, "episode_id": active_ep_id, "session_id": session_id},
    )

    try:
        has_key = bool(settings.llm_api_key.strip()) or openai_client is not None
        if not has_key:
            async for ev, payload in run_deterministic_fallback(
                db,
                user_prompt=req.message,
                active_episode_id=active_ep_id,
                recorder=recorder,
                fallback_reason=None,
            ):
                yield format_sse(ev, payload)
        else:
            client = openai_client or AsyncOpenAI(
                api_key=settings.llm_api_key,
                base_url=settings.llm_base_url,
                timeout=float(settings.llm_timeout_seconds),
            )

            messages: list[dict[str, Any]] = [
                {
                    "role": "system",
                    "content": build_system_prompt(active_ep_code, active_ep_id),
                }
            ]
            # Sliding history window (last 8 messages max to control token cost)
            for item in req.history[-8:]:
                messages.append({"role": item.role, "content": item.content})
            messages.append({"role": "user", "content": req.message})

            llm_failed_reason: str | None = None
            final_text = ""

            for hop in range(MAX_TOOL_HOPS + 1):
                allow_tools = hop < MAX_TOOL_HOPS
                t_llm = time.perf_counter()
                try:
                    kwargs: dict[str, Any] = {
                        "model": settings.llm_model,
                        "messages": messages,
                        "temperature": 0.2,
                    }
                    if allow_tools:
                        kwargs["tools"] = TOOLS_SCHEMA
                        kwargs["tool_choice"] = "auto"

                    resp = await asyncio.wait_for(
                        client.chat.completions.create(**kwargs),
                        timeout=float(settings.llm_timeout_seconds),
                    )
                    recorder.llm_latency_ms += max(int((time.perf_counter() - t_llm) * 1000), 1)
                except TimeoutError:
                    recorder.llm_latency_ms += max(int((time.perf_counter() - t_llm) * 1000), 1)
                    llm_failed_reason = f"LLM 请求超时 (>{settings.llm_timeout_seconds}s)"
                    break
                except Exception as exc:
                    recorder.llm_latency_ms += max(int((time.perf_counter() - t_llm) * 1000), 1)
                    llm_failed_reason = f"LLM 接口异常 ({type(exc).__name__})"
                    break

                if resp.usage:
                    recorder.add_usage(
                        int(resp.usage.prompt_tokens or 0),
                        int(resp.usage.completion_tokens or 0),
                    )

                msg = resp.choices[0].message
                tool_calls = msg.tool_calls or []

                if tool_calls:
                    messages.append(
                        {
                            "role": "assistant",
                            "content": msg.content or "",
                            "tool_calls": [
                                {
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.function.name,
                                        "arguments": tc.function.arguments,
                                    },
                                }
                                for tc in tool_calls
                            ],
                        }
                    )

                    for tc in tool_calls:
                        t_name = tc.function.name
                        try:
                            parsed_args = json.loads(tc.function.arguments or "{}")
                            if not isinstance(parsed_args, dict):
                                parsed_args = {}
                        except json.JSONDecodeError:
                            parsed_args = {}

                        yield format_sse(
                            "tool_call_start",
                            {"call_id": tc.id, "name": t_name, "args": parsed_args},
                        )

                        try:
                            outcome = await asyncio.wait_for(
                                execute_tool(
                                    db,
                                    t_name,
                                    parsed_args,
                                    active_episode_id=active_ep_id,
                                ),
                                timeout=PER_TOOL_TIMEOUT_SEC,
                            )
                        except TimeoutError:
                            recorder.record_tool(
                                name=t_name,
                                args=parsed_args,
                                result_summary="工具执行超时",
                                latency_ms=int(PER_TOOL_TIMEOUT_SEC * 1000),
                                ok=False,
                                error="tool_timeout",
                            )
                            yield format_sse(
                                "tool_call_end",
                                {
                                    "call_id": tc.id,
                                    "name": t_name,
                                    "ok": False,
                                    "latency_ms": int(PER_TOOL_TIMEOUT_SEC * 1000),
                                    "summary": "工具执行超时",
                                    "error": "tool_timeout",
                                },
                            )
                            messages.append(
                                {
                                    "role": "tool",
                                    "tool_call_id": tc.id,
                                    "content": json.dumps({"error": "tool_timeout"}),
                                }
                            )
                            continue

                        recorder.record_tool(
                            name=t_name,
                            args=parsed_args,
                            result_summary=outcome.summary,
                            latency_ms=outcome.latency_ms,
                            ok=outcome.ok,
                            error=outcome.error,
                        )
                        yield format_sse(
                            "tool_call_end",
                            {
                                "call_id": tc.id,
                                "name": t_name,
                                "ok": outcome.ok,
                                "latency_ms": outcome.latency_ms,
                                "summary": outcome.summary,
                                "error": outcome.error,
                            },
                        )

                        if outcome.client_action:
                            recorder.record_action(outcome.client_action)
                            yield format_sse(
                                "client_action",
                                {"trace_id": recorder.trace_id, **outcome.client_action},
                            )

                        messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc.id,
                                "content": json.dumps(outcome.result_data, ensure_ascii=False),
                            }
                        )
                    continue

                final_text = msg.content or ""
                break

            if llm_failed_reason is not None:
                async for ev, payload in run_deterministic_fallback(
                    db,
                    user_prompt=req.message,
                    active_episode_id=active_ep_id,
                    recorder=recorder,
                    fallback_reason=llm_failed_reason,
                ):
                    yield format_sse(ev, payload)
            else:
                recorder.assistant_reply = final_text
                recorder.status = TraceStatus.SUCCESS
                for i in range(0, len(final_text), 24):
                    yield format_sse("token", {"delta": final_text[i : i + 24]})
                    await asyncio.sleep(0.005)

        await recorder.persist(db)
        yield format_sse(
            "done",
            {
                "trace_id": recorder.trace_id,
                "status": recorder.status.value,
                "total_latency_ms": recorder.total_latency_ms,
                "llm_latency_ms": recorder.llm_latency_ms,
                "tool_latency_ms": recorder.tool_latency_ms,
                "total_tokens": recorder.total_tokens,
                "provider": recorder.provider,
                "model_name": recorder.model_name,
            },
        )
    except Exception as exc:
        recorder.status = TraceStatus.ERROR
        recorder.error_message = str(exc)
        try:
            await recorder.persist(db)
        except Exception:
            pass
        yield format_sse(
            "error",
            {
                "trace_id": recorder.trace_id,
                "code": "AGENT_RUNTIME_ERROR",
                "message": f"EpiCopilot 执行异常: {exc}",
            },
        )
