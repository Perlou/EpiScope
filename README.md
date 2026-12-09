# EpiScope 2.0 — 企业级具身智能数据运营、3D 多模态 Studio 与商业化平台

> 对标 Foxglove Studio 与 Rerun 的全栈具身智能（Embodied AI）商业化数据平台：集 **60 FPS 零上传多模态 3D Studio（含原生 ROS 2 CDR 点云、2D 画框标注、时间轴雪碧图与亮暗双色主题）、大文件分片入湖与数据集版本化、Python SDK & CLI、多租户强隔离 SaaS 计费与 OIDC SSO、VLM 视觉语义质检、以文搜帧、BYOC 自有云存储及私有化 K8s Helm 交付** 于一体。

### 文档导航

| 文档 | 说明 |
| :--- | :--- |
| **[ARCHITECTURE_PLAN.md](./ARCHITECTURE_PLAN.md)** | 全栈系统架构图、工程红线、完整目录树与全里程碑交付清单 |
| **[docs/PRD.md](./docs/PRD.md)** | 产品需求规格说明书（v2.0 功能矩阵、RBAC 权限与业务流程） |
| **[docs/DESIGN.md](./docs/DESIGN.md)** | 系统与详细技术设计（SoA、ROS 2 CDR、Ed25519、BYOC SigV4、VLM 与数据库设计） |
| **[docs/ENTERPRISE_ROADMAP.md](./docs/ENTERPRISE_ROADMAP.md)** | 商业模式、定价策略、毛利红线与 M1–M4 + Track A/C/B 落地状态 |
| **[docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)** | 生产部署与离线私有化运维手册（Docker / K8s Helm / Ed25519 / BYOC / SSO / Prometheus） |
| **[docs/ROS2_LIVE_GUIDE.md](./docs/ROS2_LIVE_GUIDE.md)** | 真机 ROS 2 Foxglove WebSocket (`foxglove.websocket.v1` + CDR) 实时联调指南 |
| **[docs/DEMO_SCRIPT.md](./docs/DEMO_SCRIPT.md)** | 3 分钟客户与投资人高光演示剧本（真机数据 + 实时录包 + AI 质检 + 商业闭环） |
| **[packages/episcope-sdk/README.md](./packages/episcope-sdk/README.md)** | 官方 Python SDK 与 `episcope` CLI 开发者使用指南 |

---

## 核心企业级能力矩阵

### 1. Foxglove / Rerun 级 60 FPS 工业 Studio 工作台 (`apps/web/`)
- **纯 TS 零重渲染渲染引擎**：`MasterClock` 单例直驱 Three.js（`urdf-loader` + `STLLoader`）、`uPlot` 游标、多路 `<video>`（`rVFC` 同步误差 `< 16ms`）与时间轴 DOM Ref；Web Worker（`Comlink` + `hyparquet` + `@mcap/core`）以通道优先 SoA 零拷贝移交主线程。
- **原生 ROS 2 CDR 二进制解析 + 真机实时流**：内置零依赖 `Ros2CdrDecoder` 直接解码二进制 `.mcap` 中的 `sensor_msgs/msg/JointState`、`sensor_msgs/msg/PointCloud2`（真实 XYZ + RGB 点云）与 `sensor_msgs/msg/CompressedImage`；支持全屏拖拽 `.mcap`/`.parquet`/`.urdf+.stl`/`.mp4` 秒开，以及 `foxglove.websocket.v1` 真机 WebSocket 直连。
- **5 大主流机型 3D + 2D 画框 + 时间轴雪碧图 + 亮暗双色主题**：内置 **`Franka Panda 7-DOF`**、**`ALOHA 14-DoF 双臂协同台`**、**`UR5e 6-DOF 工业臂`**、**`LeRobot SO-100 6-DOF 开源桌面臂`** 与 **`Unitree G1 17-DoF 人形上肢`** 5 套 URDF 自动识别与一键切换（智能关节名/跨机型别名映射 + 机型自适应 3D 相机取景）、PointCloud2 点云、TF 坐标系树、2D 相机 `1x–4x` 缩放平移与直接画框写入质检标注、鼠标悬停时间轴 `5×4` 缩略图雪碧图预览、亮色/暗色高对比双主题一键切换，以及首屏主包极速分包懒加载。

### 2. 工业级数据入湖、Events 切片、数据集版本化与 Python SDK/CLI (`packages/episcope-sdk/`)
- **客户端分片断点续传 + 独立异步 Worker**：浏览器 SHA-256 秒传去重 + 分片上传 + 独立 `python -m app.worker` 异步流水线（格式解析 → `ffmpeg` 短 GOP `faststart` 转码 → PyArrow 数值预检）。
- **Events 切片与不可变训练集版本**：子任务时间轴切片（`reach / grasp / place / failure`）、冻结不可变数据集版本（SHA-256 Manifest）与任意两版本增量/删减 Diff。
- **`episcope-sdk` 与 `episcope` CLI**：支持命令行一键上传/拉取/语义搜帧与两行 Python 代码直连 PyTorch / LeRobot 训练管线（详见 [SDK 文档](./packages/episcope-sdk/README.md)）。

### 3. 多租户 SaaS 强隔离、商业化计费与企业准入 (`apps/api/`)
- **真·多租户隔离与企业准入**：商业官网与定价门户（`/?view=landing`）、自助企业开户（`POST /api/v1/auth/register`）、核心业务表 `org_id` 强隔离、团队席位邀请与成员角色管理、飞书/钉钉/Okta/GitHub **企业 OIDC SSO 单点登录**，以及 **Scoped API Key 细粒度 Scope 强制拦截**。
- **商业计费、合规与非对称离线 License**：4 档商业套餐（`Free` / `Pro ¥199` / `Team ¥499` / `Enterprise ¥250,000+/年`）、实时用量计量、结账账单（`INV-...`）、**Stripe Webhook 真实 HMAC-SHA256 验签防重放**、SOC2/等保审计 CSV 导出，以及 **Ed25519 非对称公私钥离线 License**（`EPILIC2.<payload>.<sig>`）。

### 4. AI 视觉护城河与企业云原生
- **`EpiCopilot 2.0` + VLM 视觉质检 + 以文搜帧**：原生 `openai.AsyncOpenAI` 多轮 Function Calling（4 大 Tool 联动 3D 视口跳转高亮 + `agent_traces` 可观测性）；`ffmpeg` 2×2 关键帧拼图低成本 VLM 视觉质检（`< ¥0.02/条`）+ 64 维双语多模态向量以文搜帧（含 PostgreSQL `pgvector` HNSW 迁移）。
- **BYOC 客户自有云存储 + Prometheus + K8s Helm**：Fernet 加密存储客户阿里云 OSS / AWS S3 / MinIO 凭证并通过 `boto3` 生成真实 AWS SigV4 预签名直读 URL；内置 Prometheus `/metrics` 与完整生产级 K8s Helm Chart（[infra/helm/episcope/](./infra/helm/episcope/)）。

---

## 快速启动

### 方式一：Docker Compose 一键全栈启动（推荐）

包含 `pgvector/pgvector:pg16`、`redis:7`、`minio`、`api`、`worker` 与 `web`：

```bash
cp .env.example .env
make up
```

启动完成后访问：
- **EpiScope 2.0 Studio**：`http://localhost:3000`（产品官网：`http://localhost:3000/?view=landing`）
- **FastAPI OpenAPI 文档**：`http://localhost:8000/docs`
- **Prometheus 监控指标**：`http://localhost:8000/metrics`
- **MinIO 控制台**：`http://localhost:9001`

### 方式二：本地开发启动（轻量零 Docker 模式）

```bash
# 1. 安装依赖
pnpm install
cd apps/api && uv sync --python 3.12 --extra dev && cd ../..

# 2. 初始化种子数据（3 个 RBAC 账号、30 条 5 大机型真实 Parquet/MP4、租户/机队/BYOC/向量索引）
make seed-api

# 3. 分别启动后端 API、异步 Worker（可选）与前端 Studio
make dev-api
make dev-worker
make dev-web
```

---

## 演示账号（默认密码：`EpiScope123!`）

| 角色 | 邮箱 | 核心权限 |
| :--- | :--- | :--- |
| **系统管理员 (`admin`)** | `admin@episcope.dev` | 全权限、订阅结账、成员邀请、OIDC SSO、BYOC 挂载、Ed25519 License、审计导出 |
| **质检工程师 (`reviewer`)** | `reviewer@episcope.dev` | 质检工单流转、2D 相机画框与帧级打标、Events 切片、VLM 质检与语义搜帧 |
| **算法研究员 (`algorithm`)** | `algo@episcope.dev` | 分片上传入湖、预检重跑、冻结数据集版本与 Diff、签发 Scoped API Key |

---

## 常用快捷键 & 本地全量 CI

- `Space` 播放/暂停 · `←` / `→` 逐帧步进 · `[` / `]` 跳转上下异常告警帧 · `Esc` 清除 3D 关节高亮

```bash
make ci-local
make test-e2e   # 启动前后端与 ROS 2 推流器后运行 Playwright 真浏览器 E2E（5 条全栈链路）
```

一次执行前端 `tsc`、`eslint`、`vitest`（**18 项**）、`vite build` 以及后端 + Alembic + SDK `ruff check` 与 `pytest`（**41 项**）；另含 **5 项 Playwright 真浏览器 E2E 全栈测试**（共 **64 项** 自动化验证）并已接入 GitHub Actions CI。
