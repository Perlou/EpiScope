"""Lightweight zero-dependency Prometheus metrics collector for EpiScope 2.0."""

from __future__ import annotations

from collections import defaultdict
from threading import Lock


class MetricsRegistry:
    def __init__(self) -> None:
        self._lock = Lock()
        self._req_count: dict[tuple[str, str, int], int] = defaultdict(int)
        self._req_latency_ms_sum: dict[tuple[str, str], float] = defaultdict(float)
        self._req_latency_ms_count: dict[tuple[str, str], int] = defaultdict(int)

    def observe_http(self, method: str, path: str, status_code: int, elapsed_ms: float) -> None:
        # Normalize path to avoid high-cardinality UUID label explosion
        parts = path.split("/")
        norm = "/".join(
            ":id" if len(p) >= 24 and ("-" in p or p.isalnum()) else p for p in parts
        )
        with self._lock:
            self._req_count[(method, norm, status_code)] += 1
            self._req_latency_ms_sum[(method, norm)] += elapsed_ms
            self._req_latency_ms_count[(method, norm)] += 1

    def render_prometheus(self, gauges: dict[str, float | int]) -> str:
        lines: list[str] = [
            "# HELP episcope_http_requests_total Total HTTP requests served by EpiScope API",
            "# TYPE episcope_http_requests_total counter",
        ]
        with self._lock:
            for (method, path, code), count in sorted(self._req_count.items()):
                lines.append(
                    f'episcope_http_requests_total{{method="{method}",path="{path}",status="{code}"}} {count}'
                )
            lines.append(
                "# HELP episcope_http_request_duration_ms_sum Cumulative HTTP request duration in ms"
            )
            lines.append("# TYPE episcope_http_request_duration_ms_sum counter")
            for (method, path), total_ms in sorted(self._req_latency_ms_sum.items()):
                lines.append(
                    f'episcope_http_request_duration_ms_sum{{method="{method}",path="{path}"}} {total_ms:.2f}'
                )
            lines.append(
                "# HELP episcope_http_request_duration_ms_count HTTP request latency sample count"
            )
            lines.append("# TYPE episcope_http_request_duration_ms_count counter")
            for (method, path), cnt in sorted(self._req_latency_ms_count.items()):
                lines.append(
                    f'episcope_http_request_duration_ms_count{{method="{method}",path="{path}"}} {cnt}'
                )

        for name, val in sorted(gauges.items()):
            lines.append(f"# TYPE {name} gauge")
            lines.append(f"{name} {val}")
        return "\n".join(lines) + "\n"


metrics_registry = MetricsRegistry()
