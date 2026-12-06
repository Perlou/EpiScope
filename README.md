# EpiScope 2.0 — 企业级具身智能数据运营、3D 多模态 Studio 与商业化平台

> 对标 Foxglove Studio 与 Rerun 的全栈具身智能（Embodied AI）商业化数据平台：集 **60 FPS 零上传多模态 3D Studio、大文件分片入湖与数据集版本化、Python SDK、多租户 SaaS 商业计费、VLM 视觉语义质检、自然语言以文搜帧、BYOC 客户自有云存储与私有化 K8s Helm 交付** 于一体。

- **商业化与企业级架构蓝图**：[docs/ENTERPRISE_ROADMAP.md](./docs/ENTERPRISE_ROADMAP.md)
- **需求规格说明书**：[docs/PRD.md](./docs/PRD.md)
- **详细技术设计文档**：[docs/DESIGN.md](./docs/DESIGN.md)
- **全栈架构规划**：[ARCHITECTURE_PLAN.md](./ARCHITECTURE_PLAN.md)

---

## 核心企业级能力矩阵

### 1. Foxglove / Rerun 级 60 FPS 工业 Studio 工作台 (`apps/web/`)
- **纯 TS 零重渲染渲染引擎**：`MasterClock` 单例直驱 Three.js（`urdf-loader` + `STLLoader`）、`uPlot` 游标、多路 `<video>`（`rVFC` 同步误差 `< 16ms`）与时间轴 DOM Ref；Web Worker（`Comlink` + `hyparquet` + `@mcap/core`）以通道优先 SoA 零拷贝移交主线程。
- **零上传本地直开 + 真机实时流**：支持浏览器全屏拖拽 `.mcap`（ROS 2 / Foxglove）、`.parquet`（LeRobot v2）、`.urdf + .stl`、`.mp4` 秒开，并原生实现 `foxglove.websocket.v1` 真机 WebSocket 直连与 30Hz 模拟推流。
- **3D 渲染与多面板生态**：PointCloud2 深度点云（高度/距离/RGB）、TF 坐标系树、EEF 3D 轨迹线、无 `eval` 安全数学表达式 Plot 曲线、Topic 数据流树、Raw Messages 逐帧 Diff、系统诊断日志与 9 面板动态 Dockview 布局持久化（导入/导出 JSON）。

### 2. 工业级数据入湖、Events 切片、数据集版本化与 Python SDK (`packages/episcope-sdk/`)
- **客户端分片断点续传**：浏览器 SHA-256 秒传去重 + 512KB/片分片上传 + 异步后台流水线（格式解析 → `ffmpeg` 短 GOP `faststart` 转码 → PyArrow 数值预检）。
- **Events 切片与不可变训练集版本**：子任务时间轴切片（`reach / grasp / place / failure`）、冻结不可变数据集版本（SHA-256 Manifest）与任意两版本增量/删减 Diff。
- **`episcope-sdk` Python 包**：两行代码直连 PyTorch / LeRobot 训练管线：
  ```python
  from episcope import EpiScopeClient

  client = EpiScopeClient("http://127.0.0.1:8001", api_key="epi_live_...")
  ds = client.load_dataset_version("<version_id>")
  ds.download_to_dir("./training_data")
  ```

### 3. 多租户 SaaS、商业化计费与合规治理 (`apps/api/`)
- **自助开户与多租户隔离**：支持自助注册新企业租户（`POST /api/v1/auth/register`）、`Organization → Project → Device` 机队资产与心跳监控、JWT + Scoped API Keys（`X-API-Key` / `Bearer epi_live_...`）双轨鉴权。
- **商业化计费与私有化授权**：4 档商业套餐（`Free` / `Pro ¥199` / `Team ¥499` / `Enterprise ¥250,000+/年`）、实时用量计量、支付宝/微信/Stripe 在线结账账单（`INV-...`）、SOC2/等保不可变审计日志 CSV/JSON 导出，以及断网私有化 HMAC-SHA256 离线 License（`EPILIC.<payload>.<sig>`）。

### 4. AI 护城河与企业云原生
- **`EpiCopilot 2.0` 原生智能体 + Observability**：基于 `openai.AsyncOpenAI` 原生多轮 Function Calling（`query_episodes`、`analyze_episode_qa`、`seek_viewport`、`search_visual_frames`），SSE 直接联动 3D 视口跳转高亮，内置确定性规则降级与 `agent_traces` 全链路延迟/Token/好评率监控。
- **VLM 视觉语义质检与以文搜帧**：低成本关键帧拼图 VLM 语义质检（`< ¥0.02/条`）+ 64 维双语多模态向量余弦检索，输入自然语言（如「关节速度突变碰撞」「夹爪滑脱」）毫秒级定位并跳转 3D 视口。
- **BYOC 客户自有云存储与 Helm Chart**：支持直连客户自有阿里云 OSS / AWS S3 / MinIO 桶（数据不出客户 VPC），并内置 K8s 私有化 Helm 模板 [infra/helm/episcope/](./infra/helm/episcope/)。

---

## 快速启动

### 方式一：Docker Compose 一键全栈启动（推荐）

包含 PostgreSQL 16、Redis 7、MinIO（自动建桶）、FastAPI（自动执行 Alembic v2 迁移与幂等 Seed）与 Nginx 前端：

```bash
cp .env.example .env
# 可选：在 .env 中填入 LLM_API_KEY（DeepSeek 或 Gemini）；留空则自动使用内置规则降级引擎
make up
```

启动完成后访问：
- **EpiScope 2.0 Studio**：`http://localhost:3000`
- **FastAPI OpenAPI 文档**：`http://localhost:8000/docs`
- **MinIO 控制台**：`http://localhost:9001`

### 方式二：本地开发启动（轻量零 Docker 模式）

```bash
# 1. 安装前后端依赖
pnpm install
cd apps/api && uv sync --python 3.12 --extra dev && cd ../..

# 2. 初始化本地种子数据（3 个 RBAC 账号、8 条真实 Parquet/短 GOP MP4、默认企业租户/机队/BYOC/向量索引）
make seed-api

# 3. 启动后端 API（终端 1）
make dev-api

# 4. 启动前端工作台（终端 2）
make dev-web
```

### 方式三：Kubernetes 私有化 Helm 部署

```bash
helm upgrade --install episcope ./infra/helm/episcope \
  --namespace episcope --create-namespace \
  --set enterprise.licenseKey="EPILIC.<payload>.<signature>"
```

---

## 演示账号（RBAC 权限隔离）

所有演示账号默认密码均为 **`EpiScope123!`**，可在顶栏点击角色胶囊一键切换，或点击「创建新企业租户」自助注册：

| 角色 | 邮箱 | 权限说明 |
| :--- | :--- | :--- |
| **系统管理员 (`admin`)** | `admin@episcope.dev` | 全权限、订阅结账、BYOC 挂载、离线 License 激活、合规审计日志导出、全员 Agent Trace |
| **质检工程师 (`reviewer`)** | `reviewer@episcope.dev` | 认领/通过/驳回质检工单、当前帧人工打标、Events 切片、VLM 质检与语义搜帧 |
| **算法研究员 (`algorithm`)** | `algo@episcope.dev` | 分片上传入湖、重跑预检、冻结数据集版本与 Diff、签发 API Key |

---

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停主时钟 |
| `←` / `→` | 逐帧单步后退 / 前进 |
| `[` / `]` | 跳转至上一处 / 下一处异常告警帧并高亮对应关节 |
| `Esc` | 清除 3D 视口关节高亮与异常提示 |

---

## 本地全量 CI 验证

```bash
make ci-local
```

一次执行前端 `tsc --noEmit`、`eslint`、`vitest`（11 项单测）、`vite build` 以及后端 `ruff check` 与 `pytest`（19 项端到端测试）。
