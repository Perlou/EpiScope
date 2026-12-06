"""EpiScope 2.0 生产上线全链路冒烟验收脚本（Live Smoke Test）.

验证部署后的后端 API 与前端 Web 是否满足生产上线要求：
  1. GET  /api/v1/health                  — 后端存活与数据库连通
  2. GET  /metrics                        — Prometheus 指标采集可用
  3. POST /api/v1/auth/login              — 鉴权签发 JWT
  4. GET  /api/v1/episodes                — 多租户轨迹列表可用
  5. GET  /api/v1/media/stream/<parquet>  — HTTP 206 Partial Content Range 透传
  6. GET  /api/v1/media/episodes/<id>/sprite.jpg — ffmpeg 5x4 时间轴雪碧图
  7. GET  /api/v1/enterprise/plans & billing — 商业计费与配额接口
  8. POST /api/v1/vision/search           — 自然语言视觉语义搜帧
  9. (可选) GET <web-url>/                — 前端 SPA 静态门户可用

Usage:
    python scripts/smoke_test.py --base-url http://127.0.0.1:8001 --web-url http://localhost:5173
"""

from __future__ import annotations

import argparse
import os
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass

import httpx


@dataclass(slots=True)
class CheckResult:
    name: str
    passed: bool
    elapsed_ms: float
    detail: str


def run_smoke_suite(
    base_url: str,
    *,
    email: str = "algo@episcope.dev",
    password: str = "EpiScope123!",
    web_url: str | None = None,
    timeout: float = 15.0,
    transport: httpx.BaseTransport | None = None,
) -> list[CheckResult]:
    results: list[CheckResult] = []
    state: dict[str, object] = {}

    with httpx.Client(
        base_url=base_url.rstrip("/"),
        timeout=timeout,
        transport=transport,
        follow_redirects=True,
        trust_env=False,
    ) as client:

        def run_check(name: str, fn: Callable[[], str]) -> None:
            t0 = time.perf_counter()
            try:
                detail = fn()
                results.append(CheckResult(name, True, (time.perf_counter() - t0) * 1000, detail))
            except Exception as exc:
                results.append(
                    CheckResult(name, False, (time.perf_counter() - t0) * 1000, str(exc))
                )

        def check_health() -> str:
            r = client.get("/api/v1/health")
            r.raise_for_status()
            data = r.json()
            if data.get("status") != "ok":
                raise AssertionError(f"异常状态: {data}")
            return f"status=ok, db={data.get('database', 'ok')}"

        def check_metrics() -> str:
            r = client.get("/metrics")
            r.raise_for_status()
            body = r.text
            for metric in ("episcope_episodes_total", "episcope_http_requests_total"):
                if metric not in body:
                    raise AssertionError(f"缺少 Prometheus 指标: {metric}")
            return f"Prometheus 文本指标就绪 ({len(body)} bytes)"

        def check_login() -> str:
            r = client.post("/api/v1/auth/login", json={"email": email, "password": password})
            r.raise_for_status()
            token = r.json().get("access_token")
            if not token:
                raise AssertionError("登录响应缺少 access_token")
            state["token"] = token
            return f"JWT 签发成功 (user={email})"

        def auth_headers() -> dict[str, str]:
            token = state.get("token")
            if not token:
                raise RuntimeError("前置登录失败，跳过需鉴权步骤")
            return {"Authorization": f"Bearer {token}"}

        def check_episodes() -> str:
            r = client.get("/api/v1/episodes", headers=auth_headers())
            r.raise_for_status()
            data = r.json()
            items = data.get("items", data) if isinstance(data, dict) else data
            if not isinstance(items, list) or not items:
                raise AssertionError("轨迹列表为空，请先执行 scripts/seed.py 或上传轨迹")
            state["episode"] = items[0]
            # 优先挑选带摄像头视频 (video_keys) 的轨迹用于验证雪碧图生成
            video_ep = next(
                (ep for ep in items if isinstance(ep, dict) and ep.get("video_keys")),
                items[0],
            )
            state["video_episode"] = video_ep
            return f"共返回 {len(items)} 条轨迹，首条={items[0].get('episode_code')}"

        def check_range_stream() -> str:
            ep = state.get("episode")
            if not isinstance(ep, dict):
                raise RuntimeError("无可用 Episode")
            parquet_key = str(ep.get("parquet_key") or "").lstrip("/")
            if not parquet_key:
                raise AssertionError("Episode 缺少 parquet_key")
            r = client.get(
                f"/api/v1/media/stream/{parquet_key}",
                headers={**auth_headers(), "Range": "bytes=0-1023"},
            )
            if r.status_code != 206:
                raise AssertionError(f"期望 HTTP 206 Partial Content，实际 {r.status_code}")
            if "Content-Range" not in r.headers:
                raise AssertionError("响应缺少 Content-Range 头")
            return f"HTTP 206 OK ({r.headers['Content-Range']})"

        def check_sprite() -> str:
            ep = state.get("video_episode") or state.get("episode")
            if not isinstance(ep, dict):
                raise RuntimeError("无可用 Episode")
            ep_id = ep["id"]
            r = client.get(f"/api/v1/media/episodes/{ep_id}/sprite.jpg", headers=auth_headers())
            r.raise_for_status()
            ctype = r.headers.get("content-type", "")
            if "image/jpeg" not in ctype or len(r.content) < 500:
                raise AssertionError(f"雪碧图响应异常: content-type={ctype}, size={len(r.content)}")
            cols = r.headers.get("x-sprite-cols", "?")
            rows = r.headers.get("x-sprite-rows", "?")
            return f"{ep.get('episode_code')} JPEG {len(r.content)} bytes ({cols}x{rows} grid)"

        def check_enterprise_billing() -> str:
            r_bill = client.get("/api/v1/enterprise/billing/summary", headers=auth_headers())
            r_bill.raise_for_status()
            bill = r_bill.json()
            plans = bill.get("plans", [])
            org = bill.get("organization", {})
            tier = org.get("plan_tier", "unknown")
            return f"{len(plans)} 档商业套餐就绪，当前组织={org.get('name', '?')} ({tier})"

        def check_visual_search() -> str:
            r = client.post(
                "/api/v1/vision/search",
                headers=auth_headers(),
                json={"query": "机械臂抓取积木", "top_k": 3},
            )
            r.raise_for_status()
            data = r.json()
            hits = data.get("hits", [])
            return f"语义搜帧返回 {len(hits)} 条命中"

        run_check("1. API 健康检查 (/api/v1/health)", check_health)
        run_check("2. Prometheus 监控指标 (/metrics)", check_metrics)
        run_check("3. JWT 认证登录 (/api/v1/auth/login)", check_login)
        run_check("4. 轨迹列表加载 (/api/v1/episodes)", check_episodes)
        run_check("5. Parquet HTTP 206 Range 透传", check_range_stream)
        run_check("6. 时间轴 5×4 雪碧图 (ffmpeg)", check_sprite)
        run_check("7. SaaS 套餐与企业计费中心", check_enterprise_billing)
        run_check("8. 自然语言语义搜帧 (/api/v1/vision/search)", check_visual_search)

    if web_url:
        t0 = time.perf_counter()
        try:
            with httpx.Client(
                timeout=timeout,
                follow_redirects=True,
                trust_env=False,
            ) as web_client:
                rw = web_client.get(web_url.rstrip("/") + "/")
                rw.raise_for_status()
                if "<html" not in rw.text.lower():
                    raise AssertionError("前端入口未返回有效 HTML")
                results.append(
                    CheckResult(
                        "9. Web SPA 门户连通性",
                        True,
                        (time.perf_counter() - t0) * 1000,
                        f"HTTP {rw.status_code} ({len(rw.text)} chars)",
                    )
                )
        except Exception as exc:
            results.append(
                CheckResult(
                    "9. Web SPA 门户连通性",
                    False,
                    (time.perf_counter() - t0) * 1000,
                    str(exc),
                )
            )

    return results


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="smoke_test",
        description="EpiScope 2.0 生产上线全链路冒烟验收脚本",
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("EPISCOPE_BASE_URL", "http://127.0.0.1:8001"),
        help="后端 API 地址（默认 http://127.0.0.1:8001）",
    )
    parser.add_argument(
        "--web-url",
        default=None,
        help="可选：前端 Web 地址（例如 http://localhost:5173 或 https://studio.episcope.corp）",
    )
    parser.add_argument("--email", default="algo@episcope.dev", help="验证账号邮箱")
    parser.add_argument("--password", default="EpiScope123!", help="验证账号密码")
    parser.add_argument("--timeout", type=float, default=15.0, help="单步请求超时秒数")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    print(f"=== EpiScope 2.0 Production Smoke Test ({args.base_url}) ===")
    results = run_smoke_suite(
        args.base_url,
        email=args.email,
        password=args.password,
        web_url=args.web_url,
        timeout=args.timeout,
    )
    failed = 0
    for item in results:
        badge = "PASS" if item.passed else "FAIL"
        if not item.passed:
            failed += 1
        print(f"[{badge}] {item.name:<44} ({item.elapsed_ms:6.1f} ms)  {item.detail}")

    total = len(results)
    print(f"\n汇总：{total - failed}/{total} 通过")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
