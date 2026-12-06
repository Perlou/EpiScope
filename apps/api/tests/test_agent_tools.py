import json
from types import SimpleNamespace

import pytest

from app.agent.copilot import stream_copilot_chat
from app.agent.tools import normalize_joint_name
from app.schemas.agent import AgentChatRequest


def parse_sse_events(raw_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in raw_text.strip().split("\n\n"):
        ev_name = ""
        data_line = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_line = line.split(":", 1)[1].strip()
        if ev_name and data_line:
            events.append((ev_name, json.loads(data_line)))
    return events


def test_normalize_joint_name_guardrails():
    valid = ["panda_joint1", "panda_joint3", "panda_joint5", "panda_finger_joint1"]
    assert normalize_joint_name("panda_joint3", valid) == "panda_joint3"
    assert normalize_joint_name("J3", valid) == "panda_joint3"
    assert normalize_joint_name("joint_5", valid) == "panda_joint5"
    assert normalize_joint_name("gripper", valid) == "panda_finger_joint1"
    assert normalize_joint_name("nonexistent_joint_99", valid) is None


@pytest.mark.asyncio
async def test_agent_chat_sse_analyze_seek_and_trace_observability(test_ctx):
    client = test_ctx["client"]
    tokens = test_ctx["tokens"]
    ep_id = test_ctx["episode_id"]

    # First run precheck so EP-TEST-1 has real anomalies persisted in DB
    r_pre = await client.post(
        f"/api/v1/episodes/{ep_id}/precheck",
        headers={"Authorization": f"Bearer {tokens['algorithm']}"},
    )
    assert r_pre.status_code == 200

    # 1. Ask EpiCopilot to analyze and seek to top anomaly
    r_chat = await client.post(
        "/api/v1/agent/chat",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
        json={
            "episode_id": ep_id,
            "message": "分析当前 Episode 最严重的异常并跳过去看",
        },
    )
    assert r_chat.status_code == 200
    assert r_chat.headers["content-type"].startswith("text/event-stream")

    events = parse_sse_events(r_chat.text)
    ev_names = [name for name, _ in events]
    assert "trace_start" in ev_names
    assert "tool_call_start" in ev_names
    assert "tool_call_end" in ev_names
    assert "client_action" in ev_names
    assert "token" in ev_names
    assert "done" in ev_names

    action_payload = next(data for name, data in events if name == "client_action")
    assert action_payload["action"] == "seek_viewport"
    assert 0.0 <= action_payload["payload"]["timestamp"] <= 14.5
    trace_id = action_payload["trace_id"]

    # 2. Direct out-of-bounds timestamp seek gets clamped & joint normalized
    r_clamp = await client.post(
        "/api/v1/agent/chat",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
        json={
            "episode_id": ep_id,
            "message": "帮我跳到 999s 看 J3",
        },
    )
    assert r_clamp.status_code == 200
    clamp_events = parse_sse_events(r_clamp.text)
    clamp_action = next(data for name, data in clamp_events if name == "client_action")
    assert clamp_action["payload"]["timestamp"] <= 14.5
    assert clamp_action["payload"]["highlight_joint"] == "panda_joint3"

    # 3. Query episodes intent
    r_query = await client.post(
        "/api/v1/agent/chat",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
        json={"message": "列出掉帧最严重的 3 条待复核轨迹"},
    )
    assert r_query.status_code == 200
    q_events = parse_sse_events(r_query.text)
    assert any(
        name == "tool_call_end" and data["name"] == "query_episodes" and data["ok"]
        for name, data in q_events
    )

    # 4. Submit thumbs-up feedback on trace
    r_fb = await client.post(
        f"/api/v1/agent/traces/{trace_id}/feedback",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
        json={"feedback_score": 1, "feedback_comment": "定位非常精准"},
    )
    assert r_fb.status_code == 200
    assert r_fb.json()["feedback_score"] == 1

    # 5. Observability traces list & RBAC check
    r_rev_traces = await client.get(
        "/api/v1/agent/traces",
        headers={"Authorization": f"Bearer {tokens['reviewer']}"},
    )
    assert r_rev_traces.status_code == 200
    assert r_rev_traces.json()["total"] == 3

    # Algorithm user created 0 traces -> sees 0
    r_algo_traces = await client.get(
        "/api/v1/agent/traces",
        headers={"Authorization": f"Bearer {tokens['algorithm']}"},
    )
    assert r_algo_traces.status_code == 200
    assert r_algo_traces.json()["total"] == 0

    # Admin sees all traces
    r_adm_traces = await client.get(
        "/api/v1/agent/traces",
        headers={"Authorization": f"Bearer {tokens['admin']}"},
    )
    assert r_adm_traces.status_code == 200
    assert r_adm_traces.json()["total"] == 3

    # 6. Metrics summary verification
    r_metrics = await client.get(
        "/api/v1/agent/metrics/summary",
        headers={"Authorization": f"Bearer {tokens['admin']}"},
    )
    assert r_metrics.status_code == 200
    metrics = r_metrics.json()
    assert metrics["total_traces"] == 3
    assert metrics["fallback_count"] == 3
    assert metrics["thumbs_up"] == 1
    assert metrics["satisfaction_rate"] == 1.0
    tool_names = {t["name"] for t in metrics["tool_distribution"]}
    assert {"query_episodes", "analyze_episode_qa", "seek_viewport"}.issubset(tool_names)


@pytest.mark.asyncio
async def test_llm_timeout_triggers_deterministic_fallback(test_ctx):
    """Simulates an OpenAI SDK timeout and verifies graceful fallback + trace recording."""
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.core.config import get_settings
    from app.models.user import User

    engine = create_async_engine(get_settings().database_url, future=True)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    class FailingCompletions:
        async def create(self, **_kwargs):
            raise TimeoutError("Simulated LLM timeout")

    fake_openai = SimpleNamespace(chat=SimpleNamespace(completions=FailingCompletions()))

    async with factory() as db:
        reviewer = (
            await db.execute(select(User).where(User.email == "reviewer@test.dev"))
        ).scalar_one()
        chunks: list[str] = []
        async for chunk in stream_copilot_chat(
            db,
            AgentChatRequest(episode_id=test_ctx["episode_id"], message="跳到 4.2s 看 J3"),
            reviewer,
            openai_client=fake_openai,  # type: ignore[arg-type]
        ):
            chunks.append(chunk)

    await engine.dispose()
    events = parse_sse_events("".join(chunks))
    done_ev = next(data for name, data in events if name == "done")
    assert done_ev["status"] == "fallback"
    assert any(name == "client_action" for name, _ in events)
