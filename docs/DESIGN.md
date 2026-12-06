# EpiScope 2.0 — 系统与详细技术设计文档（DESIGN）

- **文档版本**：v2.0（Production-Ready RC）
- **关联文档**：[产品需求规格说明书](./PRD.md) | [全栈架构规划](../ARCHITECTURE_PLAN.md) | [生产部署手册](./DEPLOYMENT.md)
- **目标读者**：前后端研发、3D 图形工程师、AI Agent 工程师、平台运维架构师

---

## 1. 总体架构分层

EpiScope 2.0 采用 **「浏览器端 60 FPS 零重渲染计算层 + React 低频控制面 + FastAPI 异步多租户控制面 + 独立异步计算 Worker + 云原生存储与向量层」** 五层解耦架构：

1. **Imperative 60 FPS Engine (`apps/web/src/core/`)**：纯 TypeScript 单例 `MasterClock`、`TimelineBuffer`、`SceneEngine`、`UrdfRig`、`PointCloudLayer`、`TfTreeLayer`、`PlotController`、`VideoSyncController` 与 `Ros2CdrDecoder` 完全脱离 React 生命周期，杜绝 60Hz VDOM Diff。
2. **Declarative Control Plane (`apps/web/src/components/` & `store/`)**：React 19 + Zustand + Dockview v8 管理低频状态；7 大重型弹窗与商业官网通过 `React.lazy` 懒加载，Vite `manualChunks` 将 Three.js / Dockview / uPlot / Data 独立分包（入口 `index.js` 仅 `187.7 kB`，gzip `54.5 kB`）。
3. **Multi-Tenant API Control Plane (`apps/api/app/`)**：FastAPI + SQLAlchemy 2.0 Async，统一实现 JWT / Enforced Scoped API Keys / OIDC SSO 认证、`org_id` 租户强隔离、Ed25519 非对称 License 验签、Stripe HMAC 结算、Fernet BYOC 预签名与 Prometheus `/metrics`。
4. **Async Compute Plane (`apps/api/app/worker.py`)**：独立进程消费入湖队列，执行 Parquet 归一化、`ffmpeg` 短 GOP 转码、`5×4` 雪碧图与 `2×2` VLM Contact Sheet 抽取。
5. **AI & Vector Plane (`apps/api/app/agent/` & `vision_service.py`)**：原生 `openai.AsyncOpenAI` Function Calling（4 大工具）+ `agent_traces` 观测 + 双语多模态帧向量索引（兼容 SQLite JSON 与 PostgreSQL `pgvector` HNSW）。

---

## 2. 前端核心引擎详细设计

### 2.1 SoA 零拷贝 Web Worker 与 ROS 2 OMG CDR 二进制解码
- **`parquet.worker.ts`**：使用 `hyparquet` HTTP 206 Range 读取与 `@mcap/core` 流式解析，输出通道优先（Channel-Major）SoA `Float64Array`/`Float32Array`，连同解码出的 `PointCloud2` `xyz: Float32Array` & `rgb: Uint8Array` 一并通过 `Comlink.transfer()` 零拷贝移交主线程。
- **`Ros2CdrDecoder.ts`**：零依赖实现标准 ROS 2 CDR Little-Endian 编解码（4 字节封装头 `0x00 0x01 0x00 0x00`，严格按相对载荷偏移做 `2/4/8` 字节对齐）：
  - `sensor_msgs/msg/JointState`：解码 `Header` + `name[]` + `position[]` + `velocity[]` + `effort[]`；
  - `sensor_msgs/msg/PointCloud2`：动态解析 `PointField[]`（`x/y/z/rgb/rgba`）并剔除 NaN，输出 `Float32Array` XYZ 与 `Uint8Array` RGB；
  - `sensor_msgs/msg/CompressedImage`：提取格式与原始 JPEG/PNG 字节流。

### 2.2 `MasterClock` 二分插值与多模态同步
- 预分配 `obsScratch` / `actScratch` 复用缓冲实现每帧零 GC 分配；顺序播放利用 `lastHintIdx` 实现 $O(1)$ 探测，跳转时回退 $O(\log N)$ 二分查找并执行线性插值：
  $$q_j(t) = q_{j,i} + \frac{t - t_i}{t_{i+1} - t_i}(q_{j,i+1} - q_{j,i})$$
- **3D 坐标对齐**：`UrdfRig` 与 `PointCloudLayer` 根节点均强制 `rotation.x = -Math.PI / 2`（ROS Z-up $\rightarrow$ Three.js Y-up），内置 `Franka Panda 7-DOF` 与 `ALOHA 双臂协同台` URDF，并支持拖拽本地 `.urdf + .stl` 热替换。
- **视频与时间轴零重渲染**：`VideoSyncController` 基于 `requestVideoFrameCallback` 将漂移控制在 `< 16ms`；`TimelineBar` 时间码文本、双轨 Canvas 与鼠标悬停 `5×4` 雪碧图预览框全部经 DOM Ref 直接更新。

### 2.3 亮/暗双色 CSS 变量主题与高可读性系统
- `tailwind.config.js` 将 `surface-950..600` 与 `zinc-100..600` 全部映射至 RGB 通道变量（`rgb(var(--surface-900) / <alpha-value>)`）。
- `useThemeStore.ts` 切换 `html.dark` / `html.light` 并持久化至 `localStorage`，实时驱动：
  1. 暗色高对比中性灰（`zinc-400=#bac6da`、`zinc-500=#9eacc4`、`zinc-600=#8896ae`，满足 WCAG AA+）；
  2. 亮色洁净工作台（`#f3f5f9` / `#ffffff` + 深石板灰文字与加深彩标）；
  3. `SceneEngine.setTheme()` 动态更新 Three.js 背景、雾效、地板与网格；`PlotController.setTheme()` 与 `TimelineBar` 动态重绘坐标轴与标尺。

---

## 3. 后端安全、商业化与 AI 核心设计

### 3.1 多租户 `org_id` 强隔离与 Scoped API Key
- `security.py` 的 `get_current_user` 统一解析 JWT Bearer 与 Scoped API Key（`X-API-Key: epi_live_...` 或 `Authorization: Bearer epi_live_...`），服务端仅存 SHA-256 哈希。
- `require_scope(scope)` 与 `require_roles(*roles, scope=...)` 在 `episodes` / `uploads` / `datasets` / `qa` / `agent` 核心路由强制校验密钥 Scope，越权返回 `403`。
- `resolve_tenant_scope(db, user)` 解析当前租户 `org_id`：所有新建/自助注册租户严格隔离 `Episode.org_id == org_id`，跨租户查询列表为 `0` 且按 ID/Code 越权访问直接返回 `404`。

### 3.2 Ed25519 非对称离线 License 与 Fernet BYOC SigV4
- **离线私有化授权（`enterprise_service.py`）**：采用 `cryptography` 原生 **Ed25519** 签名生成 `EPILIC2.<b64_payload>.<b64_ed25519_sig>`。客户断网机房仅配置公钥 `LICENSE_ED25519_PUBLIC_KEY_B64`，验证无需私钥，彻底消除对称密钥泄露伪造风险。
- **BYOC 客户自有云存储（`byoc_service.py`）**：AccessKey/SecretKey 经 **Fernet AES-CBC + HMAC-SHA256** 加密存入 `byoc_storage_configs.encrypted_credentials`，调用 `POST /api/v1/byoc/buckets/{id}/presign` 时在内存解密并通过 `boto3` 本地签发标准 `AWS4-HMAC-SHA256` 预签名直读 URL，数据零拷贝留存在客户 VPC。
- **Stripe Webhook 幂等验签**：读取原始 HTTP Body 与 `Stripe-Signature`（`t=...,v1=...`），常量时间校验 HMAC-SHA256 并按 `stripe_event_id` 幂等去重结算账单。

### 3.3 企业 OIDC SSO 与团队邀请
- `sso_team_service.py` 支持配置飞书 / 钉钉 / Okta / GitHub / 自定义 OIDC，`client_secret` 经 Fernet 加密存储；`GET /api/v1/auth/sso/authorize` 签发含 `org_id` 与 `nonce` 的 10 分钟防 CSRF JWT `state`；`POST /api/v1/auth/sso/callback` 校验 `state` 与 `allowed_domains` 白名单并自动 JIT 创建用户与租户成员记录。
- 成员邀请（`POST /api/v1/enterprise/invites`）强制校验 `seats_used < org.seat_limit`，生成 7 天有效 `epi_inv_...` 令牌。

### 3.4 VLM Contact Sheet 质检、向量搜帧与 `ffmpeg` 雪碧图
- **低成本 VLM 质检（`vision_service.py`）**：先由 CPU 数值预检锁定候选异常窗，再以 `ffmpeg` `tile=2x2` 抽取 `< 50 KB` 紧凑拼图送多模态 `openai.AsyncOpenAI`（无外部 Key 或超时则自动回退运动学语义分析器），单条成本 `< ¥0.02`。
- **双语以文搜帧**：`embed_text_multilingual()` 融合 22 维具身双语概念轴与 40 维字符 n-gram 哈希投影生成 64 维单位向量，支持 SQLite 内存余弦检索与 PostgreSQL 16 `pgvector` HNSW 索引（迁移 `0004`）。
- **时间轴缩略图雪碧图（`media_service.py`）**：`GET /api/v1/media/episodes/{id}/sprite.jpg` 首次请求用 `ffmpeg` `scale=160:90,tile=5x4` 生成并缓存 `800×360` JPEG 雪碧图，后续直接命中存储缓存。

---

## 4. 数据库模型总览（19 张表 · Alembic 0001–0004）

| 迁移版本 | 覆盖数据表 | 核心用途 |
| :--- | :--- | :--- |
| `0001_initial_schema` | `users`, `episodes`, `qa_annotations`, `audit_logs`, `agent_traces` | v1.0 核心资产、RBAC、预检/人工标注、审计与 Agent 可观测 |
| `0002_enterprise_v2_schema` | `upload_sessions`, `ingest_jobs`, `timeline_events`, `dataset_versions`, `dataset_version_items`, `organizations`, `org_members`, `projects`, `devices`, `api_keys`, `usage_records`, `vlm_qa_jobs`, `frame_embeddings`, `byoc_storage_configs` | M2 数据入湖与版本化 + M3 多租户与计费 + M4 AI 视觉与 BYOC |
| `0003_security_isolation_and_byoc_kms` | 增量列：`episodes.org_id`, `dataset_versions.org_id`, `byoc_storage_configs.encrypted_credentials` | P0 真多租户强隔离与 Fernet 密文存储 |
| `0004_track_c_b_invites_and_pgvector` | `org_invites` + PostgreSQL `vector` 扩展 & `idx_frame_embeddings_hnsw` | 团队席位邀请 + 百万帧级 `pgvector` HNSW 向量检索 |

---

## 5. 核心 API 路由总览 (`/api/v1`)

| 模块 | 代表端点 | 鉴权与特性 |
| :--- | :--- | :--- |
| **认证与 SSO** | `POST /auth/login`, `POST /auth/register`, `POST /auth/accept-invite`, `GET /auth/sso/authorize`, `POST /auth/sso/callback` | JWT + 自助开户 + 邀请加入 + OIDC SSO |
| **轨迹与媒体** | `GET/POST /episodes`, `GET /episodes/{id}/media/urls`, `GET /media/stream/{key}`, `GET /media/episodes/{id}/sprite.jpg` | `org_id` 强隔离 + `episodes:read` + RFC 9110 Range 206 + `5×4` 雪碧图 |
| **入湖与版本** | `POST /uploads/multipart/{init,complete}`, `PUT /uploads/multipart/{id}/parts/{n}`, `GET/POST /episodes/{id}/events`, `GET/POST /datasets/versions`, `GET /datasets/versions/diff` | `ingest:write` / `datasets:read` + SHA-256 秒传去重 |
| **质检与 Agent** | `POST /episodes/{id}/status`, `POST /episodes/{id}/annotations`, `POST /agent/chat`, `GET /agent/traces`, `GET /agent/metrics/summary` | 乐观锁状态机 + `qa:write` / `agent:invoke` + SSE 视口联动 |
| **AI 视觉与 BYOC** | `POST/GET /vision/episodes/{id}/vlm-qa`, `POST /vision/search`, `GET/POST /byoc/buckets`, `POST /byoc/buckets/{id}/{test,presign,activate}` | `ffmpeg 2x2` VLM + 语义搜帧 + Fernet AWS SigV4 |
| **企业与监控** | `/enterprise/{orgs,projects,devices,members,invites,sso,api-keys,billing/*,license/*,audit-logs/export,webhooks/stripe}`, `GET /metrics` | Ed25519 验签 + Stripe HMAC + Prometheus 指标 |
