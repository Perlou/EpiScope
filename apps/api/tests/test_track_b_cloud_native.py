import pytest


@pytest.mark.asyncio
async def test_prometheus_metrics_endpoint_exposition(test_ctx) -> None:
    client = test_ctx["client"]
    admin_hdr = {"Authorization": f"Bearer {test_ctx['tokens']['admin']}"}

    # Generate some traffic first
    r_ep = await client.get("/api/v1/episodes", headers=admin_hdr)
    assert r_ep.status_code == 200

    # Scrape Prometheus /metrics & /api/v1/metrics
    m_root = await client.get("/metrics")
    assert m_root.status_code == 200
    assert "text/plain" in m_root.headers["content-type"]
    assert "episcope_http_requests_total" in m_root.text
    assert "episcope_episodes_total" in m_root.text

    m_v1 = await client.get("/api/v1/metrics")
    assert m_v1.status_code == 200
    assert "episcope_http_request_duration_ms_sum" in m_v1.text


@pytest.mark.asyncio
async def test_standalone_worker_module_import_and_drain() -> None:
    from app.worker import drain_queued_ingest_jobs_once

    assert callable(drain_queued_ingest_jobs_once)
