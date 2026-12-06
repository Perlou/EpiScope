# EpiScope 2.0 — 全栈架构设计与工程交付全景 (`ARCHITECTURE_PLAN.md`)

> **定位**：面向具身智能（Embodied AI）机器人数据闭环的**企业级多租户数据运营、60 FPS 3D 多模态 Studio 与 AI 视觉质检平台**。  
> **关联文档**：[PRD](./docs/PRD.md) | [DESIGN](./docs/DESIGN.md) | [商业路线图](./docs/ENTERPRISE_ROADMAP.md) | [生产部署手册](./docs/DEPLOYMENT.md)

---

## 1. 全栈系统架构图（EpiScope 2.0）

```mermaid
flowchart TD
    subgraph Client["apps/web (React 19 + TS + Dockview + Dark/Light Theme)"]
        LAND["商业官网与定价门户\n(/?view=landing)"]
        UI["Low-Freq Control Plane\nZustand + Lazy Modals (主包 187 kB)"]
        MC["MasterClock Singleton (Pure TS)\n60 FPS rAF + Binary Search + Lerp"]
        WK["Web Worker (Comlink)\nhyparquet + @mcap/core + Ros2CdrDecoder"]
        R3D["Three.js SceneEngine\nFranka/ALOHA URDF + PointCloud2 + TF Tree"]
        UPLOT["uPlot Telemetry\nstate vs action + Safe ExpressionEngine"]
        VID["2D Camera Grid\nrVFC Sync + 1-4x Zoom/Pan + 2D BBox"]
        TIM["TimelineBar\nDOM-Ref Scrubber + 5x4 Hover Sprite"]
        LIVE["FoxgloveLiveClient\nfoxglove.websocket.v1 真机实时流"]

        WK -- "Transferable Zero-Copy\nSoA + PointCloud2 XYZ/RGB" --> MC
        LIVE -- "30Hz Live Pose" --> R3D
        MC -- "0 React Re-render" --> R3D
        MC --> UPLOT
        MC --> VID
        MC --> TIM
    end

    subgraph ControlPlane["apps/api (FastAPI + SQLAlchemy 2.0 Async)"]
        SEC["安全鉴权层\nJWT + Enforced Scoped API Keys + OIDC SSO\n+ Multi-Tenant org_id 强隔离"]
        DATA["数据与质检服务\nEpisodes / Multipart Uploads / Events / Dataset Versions / QA"]
        ENT["企业商业化服务\nOrgs / Fleet / Invites / Billing / Stripe HMAC / Ed25519 License"]
        AI["AI 与云原生服务\nEpiCopilot(4 Tools) / VLM Contact-Sheet / 语义搜帧 / Fernet BYOC"]
        OBS["可观测性\nagent_traces + Prometheus /metrics"]
    end

    subgraph ComputePlane["Async Compute Plane (app/worker.py)"]
        WRK["Standalone Worker\nParquet 归一化 / ffmpeg 短 GOP & 5x4 雪碧图 / PyArrow 预检"]
    end

    subgraph Storage["Storage & Infra (Docker Compose / K8s Helm)"]
        PG[("PostgreSQL 16 + pgvector\n19 张业务/多租户/向量表 (Alembic 0001-0004)")]
        RD[("Redis 7\nPresign 缓存 / 任务队列")]
        S3[("平台 MinIO/S3 或 客户 BYOC OSS/S3\nHTTP 206 Range + SigV4 预签名")]
    end

    SDK["packages/episcope-sdk\nPython SDK + episcope CLI"]

    UI <--> SEC
    SDK <--> SEC
    SEC --> DATA & ENT & AI & OBS
    DATA & ENT & AI --> PG & RD & S3
    WRK --> PG & S3
```

---

## 2. 六大架构与安全红线（Non-Negotiables）

| 红线维度 | 工程落地与防回退机制 |
| :--- | :--- |
| **1. 60 FPS 零高频重渲染** | `currentTime` / `frameIndex` / `jointStates` 严禁进入 React/Zustand；`MasterClock` 通过 `Float32Array` 复用缓冲直驱 3D/uPlot/Video，时间轴时间码与悬停雪碧图均通过 DOM Ref 原地更新。 |
| **2. ROS Z-up → Three.js Y-up** | `UrdfRig` 与 `PointCloudLayer` 根节点强制 `rotation.x = -Math.PI / 2`，保证 Franka/ALOHA URDF 与真实 ROS 2 CDR `PointCloud2` 坐标 1:1 对齐。 |
| **3. 真·多租户 `org_id` 隔离** | `episodes`、`dataset_versions`、`projects`、`devices`、`api_keys`、`byoc_storage_configs` 均携带 `org_id`；`resolve_tenant_scope` 阻断跨租户列表及按 ID 越权访问（返回 `404`）。 |
| **4. 细粒度权限与非对称密码学** | Scoped API Key 在核心路由强制执行 `require_scope(...)`（缺 Scope 返回 `403`）；离线 License 采用 **Ed25519 非对称公私钥**（`EPILIC2....`）；BYOC/SSO 密钥经 **Fernet AES** 加密落盘。 |
| **5. 低成本 AI 与原生可控 Agent** | `EpiCopilot` 坚持原生 `openai.AsyncOpenAI` Function Calling（无黑盒框架）+ 离线确定性降级 + `agent_traces`；VLM 质检采用 `ffmpeg 2x2` Contact Sheet，单条成本 `< ¥0.02`。 |
| **6. 全量自动化 CI 门禁** | `make ci-local` 与 `.github/workflows/ci.yml` 强制门禁：`tsc`、`eslint`、`vitest`（13 项）、`vite build`（0 警告）、`ruff`（API + Alembic + SDK）、`pytest`（30 项）。 |

---

## 3. 完整 Monorepo 目录结构

```text
EpiScope/
├── README.md                              # EpiScope 2.0 总览与快速启动
├── ARCHITECTURE_PLAN.md                   # 全栈架构设计与交付全景（本文档）
├── Makefile                               # dev-web / dev-api / dev-worker / seed-api / up / ci-local
├── .env.example                           # 全量环境变量模板（PG/Redis/MinIO/LLM/Stripe/Ed25519）
├── docs/
│   ├── PRD.md                             # EpiScope 2.0 产品需求规格说明书
│   ├── DESIGN.md                          # EpiScope 2.0 系统与详细技术设计文档
│   ├── ENTERPRISE_ROADMAP.md              # 商业化模式、定价策略与里程碑状态
│   └── DEPLOYMENT.md                      # 生产部署与离线私有化运维手册
├── apps/
│   ├── web/                               # React 19 + TS + Vite + Tailwind + Three.js + uPlot + Dockview
│   │   ├── public/robots/
│   │   │   ├── panda/panda_primitive.urdf # 内置 Franka Emika Panda 7-DOF URDF
│   │   │   └── aloha/aloha_bimanual.urdf  # 内置 ALOHA 双臂协同工作站 URDF
│   │   └── src/
│   │       ├── core/                      # MasterClock / TimelineBuffer / SceneEngine / UrdfRig /
│   │       │                              # PointCloudLayer / TfTreeLayer / PlotController / VideoSyncController /
│   │       │                              # PrecheckAnalyzer / ExpressionEngine / McapParser / Ros2CdrDecoder /
│   │       │                              # FoxgloveLiveClient / AgentActionDispatcher + 13 项 Vitest 单测
│   │       ├── workers/                   # Comlink Web Worker (hyparquet + MCAP/CDR SoA 零拷贝)
│   │       ├── store/                     # useAuthStore / useEpisodeStore / useStudioStore /
│   │       │                              # useCopilotStore / usePerfStore / useThemeStore (Dark/Light)
│   │       └── components/
│   │           ├── landing/               # ProductLandingView (Foxglove 风格商业官网与定价)
│   │           ├── layout/                # TopHeader / DockWorkspace (9 面板注册中心与布局持久化)
│   │           ├── panels/                # Viewport3D / VideoGrid(2D BBox) / JointCurve / EpisodeExplorer /
│   │           │                          # QAReview / Copilot / TopicTree / RawMessages / Diagnostics
│   │           ├── timeline/              # TimelineBar (双轨标尺 + 异常/Events + 悬停雪碧图)
│   │           └── overlays/              # EnterpriseConsole(6 Tab) / VisualSearch(VLM+搜帧) /
│   │                                      # UploadIngest / DatasetVersions / OpenSource / Login / Observability / PerfHud
│   └── api/                               # Python 3.12 + FastAPI + SQLAlchemy 2.0 Async + Alembic
│       ├── alembic/versions/              # 0001_initial -> 0002_enterprise_v2 -> 0003_security_kms -> 0004_invites_pgvector
│       ├── app/
│       │   ├── core/                      # config / database / redis / storage / security / metrics
│       │   ├── models/                    # 19 张 ORM 表 (user / episode / qa / audit / trace / upload / dataset / tenant / vision)
│       │   ├── schemas/                   # Pydantic v2 请求响应契约
│       │   ├── services/                  # episode / media(Range+Sprite) / precheck / qa / upload /
│       │   │                              # dataset / enterprise(Ed25519+Stripe) / sso_team / vision / byoc(Fernet+SigV4)
│       │   ├── agent/                     # copilot / tools(4 Tools) / prompts / fallback / tracer
│       │   ├── routers/                   # 12 个模块化 REST/SSE 路由
│       │   └── worker.py                  # 独立异步计算 Worker 守护进程
│       ├── scripts/                       # seed.py (全量幂等初始化) / ingest_lerobot.py
│       └── tests/                         # 30 项 Pytest 端到端自动化测试
├── packages/
│   ├── shared-contracts/                  # agent-tools.schema.json / sse-events.schema.json
│   └── episcope-sdk/                      # 官方 Python SDK & `episcope` CLI + README.md
└── infra/
    ├── docker-compose.yml                 # pgvector/pg16 + redis + minio + api + worker + web
    ├── docker/                            # api.Dockerfile / web.Dockerfile
    ├── nginx/nginx.conf                   # SSE 无缓冲 + Range 透传生产配置
    └── helm/episcope/                     # 完整 K8s Helm Chart (API/Web/Worker/Service/Ingress/HPA)
```

---

## 4. 全阶段交付验收矩阵

| 里程碑 | 交付内容 | 验证结果 |
| :--- | :--- | :--- |
| **v1.0 Phase 1–4** | 60 FPS 核心引擎、FastAPI Range & RBAC 闭环、`EpiCopilot` & Observability、Docker & CI | ✅ 已交付 |
| **v2.0 M1** | `@mcap/core` 本地拖拽、Foxglove WebSocket、PointCloud2/TF/STL、表达式引擎与动态面板 | ✅ 已交付 |
| **v2.0 M2** | 分片断点续传、异步入湖、Events 切片、不可变数据集版本与 Diff、`episcope-sdk` | ✅ 已交付 |
| **v2.0 M3** | 多租户组织/项目/机队、Scoped API Keys、4 档计费中心、离线 License | ✅ 已交付 |
| **v2.0 M4** | VLM 关键帧拼图质检、双语以文搜帧、BYOC 自有云存储、K8s Helm Chart | ✅ 已交付 |
| **发售加固 & 体验升级** | 商业官网、ALOHA 双臂 URDF、Stripe HMAC Webhook、`episcope` CLI、真多租户 `org_id` 隔离、Ed25519 非对称 License、Fernet BYOC SigV4、前端分包瘦身 89.5%、亮/暗双色高对比大字号主题 | ✅ 已交付 |
| **Track A → C → B** | ROS 2 CDR 二进制解码、2D 相机缩放画框、时间轴 `5×4` 雪碧图、成员邀请与 OIDC SSO、Prometheus `/metrics`、独立 Worker、`pgvector` HNSW 与完整 Helm 模板 | ✅ 已交付（前端 13/13 + 后端 30/30 全绿） |
