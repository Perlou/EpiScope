# EpiScope 1.0 — 全栈架构设计与工程实施规划 (`ARCHITECTURE_PLAN.md`)

> **定位**：面向具身智能（Embodied AI）机器人数据闭环的**全栈具身数据运营、60 FPS 3D 多模态可视化与智能质检平台**。  
> **关联文档**：[产品需求规格说明书 (PRD)](./docs/PRD.md) | [系统与详细技术设计文档 (DESIGN)](./docs/DESIGN.md)

---

## 0. 全局系统架构与架构红线落地机制

### 0.1 全栈系统架构图

```mermaid
flowchart TD
    subgraph Client["apps/web (React 19 + TS + Dockview)"]
        UI["Low-Freq React UI & Zustand Store\n(Episode List / QA Form / Copilot / Obs Dashboard)"]
        MC["MasterClock Singleton (Pure TS)\nrequestAnimationFrame + Binary Search + Lerp"]
        WK["Web Worker (Comlink + hyparquet)\nHTTP Range AsyncBuffer -> SoA TypedArrays"]
        R3D["Three.js + urdf-loader\nRoot X-Rotation -PI/2 (Z-up -> Y-up)"]
        UPLOT["uPlot Canvas Engine\nobservation.state vs action + Anomaly Markers"]
        VID["Multi-View HTMLVideoElement Controller\nrVFC + Drift Correction"]
        DISP["AgentActionDispatcher\nSSE Parser -> seek_viewport Driver"]

        WK -- "Transferable Zero-Copy\n(Float64Array / Float32Array)" --> MC
        MC -- "60 FPS Direct Imperative Tick\n(Zero React Re-render)" --> R3D
        MC -- "Direct Cursor & Window Update" --> UPLOT
        MC -- "Drift-Corrected Sync (<16ms)" --> VID
        DISP -- "seek(t) + highlightJoint(j)" --> MC
        DISP --> R3D
        DISP --> UPLOT
        UI <-- "Throttled 10Hz UI State / Actions" --> MC
    end

    subgraph Server["apps/api (Python FastAPI + Async SQLAlchemy)"]
        API["REST & SSE Routers\n(Auth / Episodes / Media / QA / Agent / Traces)"]
        PRE["Precheck Engine\nFrame Drop >40ms & Velocity Spike Scanner"]
        SM["QA State Machine & RBAC Guard\nAdmin / Reviewer / Algorithm"]
        COP["EpiCopilot Runtime\nOpenAI-Compatible SDK + Native Function Calling"]
        TRC["Agent Observability Tracer\ntrace_id / Latency / Tokens / Feedback"]

        API --> PRE
        API --> SM
        API --> COP
        COP --> TRC
    end

    subgraph Infra["Data & Storage Layer (infra/docker-compose.yml)"]
        PG[("PostgreSQL 16\nepisodes / qa_annotations / audit_logs\nagent_traces / users")]
        RD[("Redis 7\nPresign Cache / Rate Limit / Session")]
        S3[("MinIO (S3 Compatible)\nParquet / MP4 / URDF & Meshes")]
    end

    LLM["External LLM API\n(Gemini / DeepSeek OpenAI-Compat)\n+ Offline Rule Fallback"]

    UI -- "REST JSON + JWT" --> API
    DISP <-- "SSE Stream (token / tool / client_action)" --> COP
    WK -- "HTTP Range (206 Partial Content)" --> S3
    VID -- "HTTP Range (206 Partial Content)" --> S3
    API --> PG
    API --> RD
    API --> S3
    COP <--> LLM
```

### 0.2 四大架构红线（Non-Negotiables）的工程级强约束

| 架构红线 | 工程实现约束与防回退机制 |
| :--- | :--- |
| **1. 60 FPS 渲染与 React 状态彻底解耦** | • `currentTime`、`jointStates`、`frameIndex` **严禁**存入 React `useState` 或高频写入 Zustand。<br>• 纯 TS 单例 `MasterClock` 通过 `requestAnimationFrame` 驱动订阅者列表（`SceneEngine`、`PlotController`、`VideoSyncController`）；时间轴数字显示使用 `ref.current.textContent` 直接更新 DOM。<br>• 数据帧定位采用**左边界二分查找 + 相邻帧线性插值（Lerp）**，保证 3D 关节角、uPlot 游标与视频帧同步误差 `< 16ms`。<br>• Web Worker 使用 `hyparquet` 解析后按**结构数组（SoA）**打包：`timestamps: Float64Array`，`obsState/action: Float32Array`（通道优先），经 `Comlink.transfer()` 零拷贝移交主线程。<br>• `UrdfRig` 在根容器 `robotRoot` 强制应用 `robotRoot.rotation.x = -Math.PI / 2`，统一将 ROS/URDF Z-up 转换至 Three.js Y-up。 |
| **2. 数据工程与质检刚需** | • `JointCurvePanel` 默认按关节同屏叠加 `observation.state[j]`（实线）与 `action[j]`（虚线），直观排查跟踪误差。<br>• `PrecheckAnalyzer` 自动扫描掉帧（$\Delta t > 40\text{ ms}$，支持 FPS 自适应）、关节速度突变（$|\Delta q / \Delta t| > 4.5\text{ rad/s}$）与跟踪误差超限，在时间轴与 uPlot 生成可视化异常标记点。 |
| **3. 后端数据流与权限闭环** | • MP4 与 Parquet 均支持 **HTTP Range (`206 Partial Content`)**：支持 MinIO 公网预签名 URL 与后端 Range 代理端点双轨读取。<br>• 质检状态机强制执行迁移矩阵（`pending` $\rightarrow$ `in_review` $\rightarrow$ `approved` / `rejected`），乐观锁防并发覆盖，事务写入 `audit_logs`。<br>• 基于 JWT + FastAPI `Depends(require_roles(...))` 实现 `Admin` / `Reviewer` / `Algorithm` 三级 RBAC 隔离。 |
| **4. AI Agent 联动与可观测性** | • `EpiCopilot` 仅依赖官方 `openai` Python Async SDK，手动编排原生 Function Calling 循环（零黑盒框架）。<br>• 实现 3 个核心 Tool：`query_episodes`、`analyze_episode_qa`、`seek_viewport`。当命中 `seek_viewport` 时，后端校验参数后通过 SSE 下发 `event: client_action`，前端 `AgentActionDispatcher` 直接驱动 `MasterClock.seek()` + 3D 关节高亮 + uPlot 聚焦。<br>• 独立 `agent_traces` 表记录每次调用的 `trace_id`、命中 Tool、耗时、Token 消耗及人工点赞/点踩，前端内置 `ObservabilityModal` 实时监控。 |

---

## 1. 完整 Monorepo 目录结构（Directory Tree）

```text
EpiScope/
├── ARCHITECTURE_PLAN.md                 # 全栈架构与四阶段实施规划（本文档）
├── docs/
│   ├── PRD.md                           # 产品需求规格说明书（功能/非功能需求、流程、演进建议）
│   └── DESIGN.md                        # 系统与详细技术设计文档（核心算法、协议、安全与部署设计）
├── package.json                         # pnpm workspace 根配置 & 统一 scripts
├── pnpm-workspace.yaml                  # 声明 apps/web 与 packages/*
├── Makefile                             # 本地一键启动 / seed / lint / test 快捷命令
├── .env.example                         # 全局环境变量模板（PG/Redis/MinIO/LLM）
├── .github/
│   └── workflows/
│       └── ci.yml                       # GitHub Actions: Web(lint/typecheck/build) + API(ruff/pytest)
│
├── packages/
│   └── shared-contracts/                # 前后端共享 JSON Schema（Tool 定义、SSE 事件协议）
│       ├── package.json
│       ├── agent-tools.schema.json
│       └── sse-events.schema.json
│
├── apps/
│   ├── web/                             # 前端应用 (React 19 + Vite + TS + Three.js + uPlot + Dockview)
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vite.config.ts
│   │   ├── index.html
│   │   ├── public/robots/panda/
│   │   │   └── panda_primitive.urdf     # 内置离线可用的 Franka Panda 7-DOF 参数化 URDF
│   │   └── src/
│   │       ├── main.tsx
│   │       ├── App.tsx
│   │       ├── core/                    # 【红线核心】纯 TS 引擎层，零 React 依赖
│   │       │   ├── MasterClock.ts       # 单一事实来源时钟：rAF、倍速、二分查找 + Lerp
│   │       │   ├── TimelineBuffer.ts    # SoA 数据容器与 LRU 内存管理
│   │       │   ├── SceneEngine.ts       # Three.js WebGLRenderer、OrbitControls、FPS 采样
│   │       │   ├── UrdfRig.ts           # urdf-loader 封装、-PI/2 对齐、关节高亮
│   │       │   ├── VideoSyncController.ts # 多路 <video> rVFC 漂移收敛与拖拽防抖
│   │       │   ├── PlotController.ts    # uPlot state/action 叠加、游标直驱、异常标记
│   │       │   ├── PrecheckAnalyzer.ts  # 纯 TS 预检规则引擎
│   │       │   └── AgentActionDispatcher.ts # 解析 SSE client_action 驱动视口联动
│   │       ├── workers/
│   │       │   ├── parquet.worker.ts    # Comlink + hyparquet Range 解析 -> SoA Transferable
│   │       │   ├── mockEpisode.worker.ts # Phase 1 离线合成 LeRobot SoA 数据 + 注入异常
│   │       │   └── types.ts
│   │       ├── services/
│   │       │   ├── apiClient.ts
│   │       │   ├── rangeAsyncBuffer.ts
│   │       │   └── copilotStream.ts
│   │       ├── store/                   # 【仅低频状态】严禁存放 currentTime / jointStates
│   │       │   ├── useAuthStore.ts
│   │       │   ├── useEpisodeStore.ts
│   │       │   ├── useCopilotStore.ts
│   │       │   └── usePerfStore.ts
│   │       ├── components/
│   │       │   ├── layout/              # DockWorkspace.tsx, TopHeader.tsx
│   │       │   ├── panels/              # EpisodeExplorer / Viewport3D / VideoGrid / JointCurve / QAReview / Copilot
│   │       │   ├── timeline/            # TimelineBar.tsx (Canvas 异常条 + DOM Ref 零重渲染时间码)
│   │       │   └── overlays/            # ObservabilityModal.tsx, PerfHud.tsx
│   │       └── mocks/
│   │           └── mockVideoGenerator.ts
│   │
│   └── api/                             # 后端应用 (Python 3.12 + FastAPI + SQLAlchemy 2.0 Async)
│       ├── pyproject.toml
│       ├── alembic.ini
│       ├── alembic/versions/
│       ├── app/
│       │   ├── main.py
│       │   ├── core/                    # config.py, database.py, redis.py, storage.py, security.py
│       │   ├── models/                  # base.py, user.py, episode.py, qa_annotation.py, audit_log.py, agent_trace.py
│       │   ├── schemas/                 # auth.py, episode.py, qa.py, agent.py
│       │   ├── services/                # episode_service.py, precheck_service.py, qa_service.py, media_service.py
│       │   ├── agent/                   # copilot.py, tools.py, prompts.py, fallback.py, tracer.py
│       │   └── routers/                 # health.py, auth.py, episodes.py, media.py, qa.py, agent.py, traces.py
│       ├── scripts/
│       │   ├── seed.py                  # 一键幂等种子脚本（3 账号 + 10 条真实 Parquet/MP4 + Traces）
│       │   └── ingest_lerobot.py        # HuggingFace LeRobot v2 数据导入 CLI
│       └── tests/                       # test_qa_state_machine / test_range_streaming / test_precheck / test_agent_tools
│
└── infra/
    ├── docker-compose.yml               # 一键拉起 postgres + redis + minio + minio-init + api + web
    ├── docker/                          # api.Dockerfile, web.Dockerfile
    ├── minio/init-bucket.sh
    └── nginx/nginx.conf
```

---

## 2. 核心数据库 Schema 与 API 契约

### 2.1 PostgreSQL 核心表结构（5 张表）
详细 DDL、索引与约束见 [docs/DESIGN.md](./docs/DESIGN.md)，核心表概览如下：
1. **`users`**：`id`, `email`, `username`, `hashed_password`, `role` (`admin` | `reviewer` | `algorithm`), `is_active`, `created_at`, `updated_at`。
2. **`episodes`**：`id`, `episode_code`, `dataset_name`, `robot_type`, `task_name`, `fps`, `num_frames`, `duration_sec`, `parquet_key`, `video_keys` (JSONB), `urdf_key`, `joint_names` (JSONB), `qa_status` (`pending` | `in_review` | `approved` | `rejected`), `assigned_reviewer_id`, `drop_frame_count`, `velocity_spike_count`, `tracking_rmse`, `precheck_summary` (JSONB), `metadata_json` (JSONB)。
3. **`qa_annotations`**：`id`, `episode_id`, `author_id`, `start_time_sec`, `end_time_sec`, `frame_index`, `category`, `severity`, `joint_name`, `metric_value`, `comment`, `source` (`auto_precheck` | `human`), `is_resolved`, `created_at`。
4. **`audit_logs`**：`id`, `episode_id`, `actor_id`, `actor_role`, `action`, `from_status`, `to_status`, `reason`, `payload_json`, `created_at`。
5. **`agent_traces`**：`id` (`trace_id`), `session_id`, `user_id`, `episode_id`, `user_prompt`, `assistant_reply`, `provider`, `model_name`, `tool_calls` (JSONB), `client_actions` (JSONB), `total_latency_ms`, `llm_latency_ms`, `tool_latency_ms`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `status` (`success` | `timeout` | `fallback` | `error`), `error_message`, `feedback_score` (`-1` | `1`), `feedback_comment`, `created_at`。

### 2.2 核心 REST & SSE API 清单

| 模块 | Method & Path | 权限 | 说明 |
| :--- | :--- | :--- | :--- |
| Auth | `POST /api/v1/auth/login` / `GET /api/v1/auth/me` | Public / Auth | JWT 登录与当前用户角色查询 |
| Episodes | `GET /api/v1/episodes` / `GET /api/v1/episodes/{id}` | Auth | 多维检索分页排序与详情 |
| Episodes | `POST /api/v1/episodes/ingest` / `POST /api/v1/episodes/{id}/precheck` | Admin / Algo | 入库注册与触发服务端预检 |
| Media | `GET /api/v1/episodes/{id}/media/urls` | Auth | 获取 MinIO 公网预签名 URL（Redis 缓存）与代理 URL |
| Media | `GET /api/v1/media/stream/{object_key:path}` | Auth | 支持 `Range: bytes=start-end` 返回 `206 Partial Content` / `416` |
| QA | `POST /api/v1/episodes/{id}/status` | Admin / Reviewer | 状态机流转（含乐观锁）+ 同事务写入 `audit_logs` |
| QA | `GET/POST /api/v1/episodes/{id}/annotations` / `PATCH /api/v1/annotations/{id}` | Auth / Reviewer+ | 查询、新建与解决异常标注 |
| QA | `GET /api/v1/episodes/{id}/audit-logs` | Auth | 查询状态流转审计历史 |
| Agent | `POST /api/v1/agent/chat` | Auth | 原生 Function Calling SSE 流（输出 `trace_start`, `tool_call_*`, `client_action`, `token`, `done`） |
| Observability | `GET /api/v1/agent/traces` / `GET /api/v1/agent/traces/{trace_id}` | Auth (RBAC) | Trace 列表与单次调用明细 |
| Observability | `POST /api/v1/agent/traces/{trace_id}/feedback` | Auth | 提交点赞/点踩反馈 |
| Observability | `GET /api/v1/agent/metrics/summary` | Auth | 聚合延迟 P50/P95、Tool 分布、Token 总量与好评率 |

---

## 3. EpiCopilot 工具定义与前后端联动协议

### 3.1 核心 Tool JSON Schema
1. **`query_episodes(filter)`**：按 `robot_type`, `task_name`, `qa_status`, `has_anomalies`, `min_drop_frames`, `min_tracking_rmse`, `sort_by`, `limit` 检索 Episode。
2. **`analyze_episode_qa(episode_id)`**：返回目标 Episode 的预检汇总指标、Top 异常时间点与关节误差统计、人工标注。
3. **`seek_viewport(timestamp, highlight_joint, episode_id?, pause?, reason?)`**：下发结构化视口控制指令。

### 3.2 SSE 安全联动机制
1. 后端校验 `seek_viewport` 入参：`timestamp` 自动 clamp 到 `[0, duration_sec]`，`highlight_joint` 校验/归一化到当前 Episode 合法 `joint_names`。
2. 后端通过 SSE 下发 `event: client_action`：
   ```json
   {"trace_id":"...","action":"seek_viewport","payload":{"episode_id":"...","timestamp":9.60,"highlight_joint":"panda_joint3","pause":true,"zoom_window_sec":3.0,"reason":"Joint3 速度突变 6.82 rad/s"}}
   ```
3. 前端 `AgentActionDispatcher` 仅响应白名单 `seek_viewport`，直接驱动 `MasterClock.pause()` $\rightarrow$ `MasterClock.seek(t)` $\rightarrow$ `UrdfRig.highlightJoint(j)` $\rightarrow$ `PlotController.focusJoint(j, ±1.5s)`，全程不经高频 React 状态中转。

---

## 4. 测试数据与离线降级方案

- **官方 HuggingFace LeRobot v2 样本**：`lerobot/aloha_sim_insertion_human`（14-DOF 双臂标准 LeRobot v2 Parquet + MP4），提供 `apps/api/scripts/ingest_lerobot.py` 一键导入并执行短 GOP 转码。
- **开箱离线零外网依赖 URDF**：`apps/web/public/robots/panda/panda_primitive.urdf`（内置 Franka Emika Panda 7-DOF + 夹爪参数化几何体 URDF，无外部 STL/DAE 依赖，100% 离线 60 FPS 渲染）。
- **双阶段 Mock 与种子数据**：
  - Phase 1（纯前端离线模式）：`mockEpisode.worker.ts` 合成 20s 30 FPS SoA 数据并注入 3 类精准异常（`t=4.20s` 掉帧 85ms、`t=9.60s` `panda_joint3` 速度突变、`t=13.0s–14.8s` `panda_joint5` 跟踪误差）+ 离屏 Canvas 合成烧录精确时间码的双路视频。
  - Phase 2–4（全栈 `seed.py`）：幂等初始化 3 角色账号（`admin/reviewer/algo@episcope.dev`）、10 条真实 PyArrow `.parquet` + FFmpeg 短 GOP 烧录时间码 `.mp4` 上传至 MinIO、运行真实预检并写入 5 条历史 `agent_traces`。

---

## 5. 分阶段开发路线图（Phase 1 – Phase 4）

### Phase 1：Monorepo 基建 + 60 FPS 3D 多模态视口引擎（离线 Mock 闭环）
- **文件范围**：Root workspace 配置、`apps/web` 全套 `core/` 引擎、`workers/`、`public/robots/panda/panda_primitive.urdf`、`DockWorkspace` + 3D/视频/曲线/时间轴面板。
- **验收标准**：`typecheck` + `build` 0 错误；播放态 $\ge 58$ FPS 且 React 0 次高频重渲染；视频/3D/曲线偏差 $< 16\text{ ms}$；URDF 正确 Z-up $\rightarrow$ Y-up 对齐；`state` 与 `action` 同屏叠加且准确检出 3 类注入异常；Worker `Transferable` 移交后源 `ArrayBuffer.byteLength === 0`。

### Phase 2：FastAPI + PostgreSQL + MinIO 后端闭环与 RBAC 质检工作流
- **文件范围**：`apps/api` 全套 ORM/Alembic/Routers/Services、`scripts/seed.py` & `ingest_lerobot.py`、后端 pytest 套件；前端 `apiClient`、`useAuthStore`、`EpisodeExplorerPanel`、`QAReviewPanel` 及 Range 真实 Parquet 接入。
- **验收标准**：`pytest` 100% 通过（RBAC 403 矩阵、状态机乐观锁 409、HTTP `206`/`416` 字节精度）；`seed.py` 幂等成功；前端 `hyparquet` 通过 `206` Range 加载真实 Parquet 耗时 $< 300\text{ ms}$；完成登录 $\rightarrow$ 认领 $\rightarrow$ 打标 $\rightarrow$ 驳回 $\rightarrow$ 审计回溯全链路。

### Phase 3：EpiCopilot 智能体接入、视口指令联动与 Observability 监控面板
- **文件范围**：`packages/shared-contracts/`、`apps/api/app/agent/` & `routers/{agent,traces}.py`、`test_agent_tools.py`；前端 `AgentActionDispatcher`、`copilotStream`、`CopilotPanel`、`ObservabilityModal`。
- **验收标准**：支持 Gemini / DeepSeek 切换与无 Key 规则降级；自然语言触发 `query_episodes` / `analyze_episode_qa` / `seek_viewport` 实现 3D 视口精准暂停跳转与关节高亮；100% 记录 `agent_traces` 并支持点赞/点踩实时更新监控面板。

### Phase 4：容器编排、性能监控浮窗、CI/CD 与交付打磨
- **文件范围**：`infra/docker-compose.yml`、Dockerfiles、`minio/init-bucket.sh`、`nginx/nginx.conf`、`.github/workflows/ci.yml`、`PerfHud.tsx`、`README.md`。
- **验收标准**：`docker compose up -d --build` 冷启动 $< 90\text{ s}$ 自动完成迁移与 Seed；`PerfHud` 1Hz 准确展示 FPS / Sync Drift / 堆内存 / API P95；CI 流水线全绿。

---

## 6. 潜在技术风险与应对策略

1. **多路 `<video>` 拖拽与同步漂移**：入库强制短 GOP（`keyint=15`）+ `faststart`；播放态用 `rVFC` + `0.94x–1.06x` 微调 `playbackRate` 平滑追帧；高频拖拽态用 In-flight Seek 合并防止解码雪崩。
2. **浏览器端 Parquet 内存峰值与 GC**：`hyparquet` 列裁剪 + Range 分片；SoA 通道优先 `Float32Array` 压平 + `Transferable` 零拷贝；LRU 上限 2 条 Episode 缓存与 Three.js 资源显式 `dispose()`。
3. **Agent 幻觉、越界与超时**：服务端 Pydantic 强校验 + 时间戳 Clamp + 关节名归一化；单轮最大 4 Hops / LLM 15s / Tool 5s / SSE 35s 超时预算；内置确定性规则降级引擎确保离线可演示。
4. **MinIO 内外网双域名签名冲突**：后端拆分 `MINIO_INTERNAL_ENDPOINT` 与 `MINIO_PUBLIC_ENDPOINT`，并提供 Nginx/FastAPI Range 流式代理兜底。
