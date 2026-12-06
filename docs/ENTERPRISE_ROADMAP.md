# EpiScope 2.0 — 商业化与企业级架构重构方案 (`ENTERPRISE_ROADMAP.md`)

- **文档定位**：将 EpiScope 从“单租户架构验证版（v1.0）”系统性升级为**对标 Foxglove、具备真实商业变现与规模化交付能力的企业级具身智能数据平台（v2.0）**。
- **核心设计原则**：**平滑演进、保留复用**（复用 v1.0 已验证的 60 FPS `MasterClock`、SoA Web Worker、Three.js/uPlot/Dockview、FastAPI Range 代理与 `EpiCopilot` 内核），补齐商业化必需的**多格式真实数据引擎、可扩展 Studio 工作台、异步大文件入湖管线、多租户计费底座与 VLM 视觉质检壁垒**。

---

## 1. 商业模式、产品定位与定价策略

### 1.1 差异化定位：为什么客户会为 EpiScope 付费？

| 竞品 / 方案 | 优势 | 在具身智能（Embodied AI）场景的短板 | EpiScope 2.0 的切入壁垒 |
| :--- | :--- | :--- | :--- |
| **Foxglove** | 工业级 3D/MCAP 调试体验、成熟 WebSocket 真机直连与多租户数据平台 | 聚焦智驾/通用 ROS 调试，缺少**具身 VLA 数据集版本管理、`state vs action` 策略误差分析、数采基地批量验收流与 VLM 语义质检** | 复刻 Foxglove 级 Studio 体验，但深度原生支持 **LeRobot / HDF5 / MCAP** 与具身数据闭环 |
| **Rerun** | 轻量开源 Rust/Web 渲染、极佳的多模态可视化 SDK | 偏单机开发者工具，缺少**团队级多租户权限、质检审批流、数据资产中台与训练子集版本化** | 补齐“多人协作质检 + 资产治理 + 数据闭环”企业平台层 |
| **自研脚本 / 内部平台** | 贴合内部格式 | 维护成本高（2–3 名全栈+图形工程师年成本 ¥150万+），渲染卡顿、无统一权限与 AI 质检 | 开箱即用，采购成本不到自研团队的 1/10 |

### 1.2 三大核心付费客群（按现金流变现速度排序）

1. **客群 A（最快现金流）：机器人遥操作数采基地 / 数据外包服务商**
   - **痛点**：每天采集数千条遥操作 Episode，甲乙方交付验收全靠人工肉眼抽检视频，返工扯皮严重。
   - **付费方式**：按月 SaaS 席位 + 按验收数据条数/导入流量计费，或 **¥10万–¥30万/年 私有化交付验收门户**。
2. **客群 B（主力 SaaS 增长）：具身智能创业公司 & 高校机器人实验室**
   - **痛点**：数据散落在 NAS/S3、格式不统一（MCAP/HDF5/LeRobot 混杂）、算法同学找干净数据训练 VLA 效率极低。
   - **付费方式**：PLG（本地免费拖拽 MCAP/Parquet 获客）→ 转化 **Pro / Team 订阅制**。
3. **客群 C（高客单价 ARR）：头部人形机器人 / 工业具身主机厂**
   - **痛点**：数据高度敏感绝不能出内网（需 BYOC / 私有化部署）、需要飞书/Okta SSO、等保审计、与自研硬件网关对接。
   - **付费方式**：**Enterprise 年度授权 License（¥25万–¥80万/年）** + 专属技术支持。

### 1.3 四档商业定价矩阵与单位经济模型（Unit Economics）

| 套餐档位 | 定价参考 | 核心权益与配额 | 目标转化路径 |
| :--- | :--- | :--- | :--- |
| **Free（个人/引流版）** | **¥0** | • **无限次本地拖拽打开** `.mcap`/`.parquet`/`.urdf`（纯浏览器端零服务端成本）<br>• 云端 1 个项目、10 GB 存储、2 席位、50 次/月 AI 质检 | 零注册门槛体验 Foxglove 级 Studio，形成口碑与自然流量漏斗 |
| **Pro（研发个人/小团队）** | **¥199 / 席位 / 月**（\$29） | • 无限项目、100 GB 存储（超额 ¥0.6/GB/月）、500 GB/月导入<br>• 共享 Layout 模板、数据集版本化、Python SDK、500 次/月 VLM/AI 质检 | 高校实验室、早期算法小团队自助信用卡/支付宝订阅 |
| **Team（数采基地/成长期企业）** | **¥499 / 席位 / 月**（\$69） | • 1 TB 存储起、无限机台接入、RBAC 精细权限、审计日志导出<br>• 批量质检流、Events 片段裁剪、API Key 自动化管线、**BYOC 自有 S3/OSS 挂载** | 5–50 人具身团队与数采基地主力营收档 |
| **Enterprise（企业私有化）** | **¥250,000+ / 年** | • 私有化 K8s Helm / Docker 全量离线部署（RSA License 授权）<br>• 企业 SSO（OIDC/SAML/飞书/钉钉）、VPC 隔离、自定义格式插件、99.9% SLA | 头部机器人大厂年度合同 |

> **毛利控制红线（目标 SaaS 综合毛利率 $\ge 75\%$）**：
> - **对象存储成本**：采用 **BYOC（直连客户自有 S3/OSS）** 或 S3 Intelligent-Tiering / 阿里云低频存储，原始录包 30 天未访问自动沉降冷存储；浏览器 Range 按需拉取避免全量带宽费用。
> - **VLM / LLM 推理成本**：禁止对整条视频逐帧送 VLM！先由零成本 CPU 数值预检（掉帧/速度突变/跟踪误差）筛出关键候选时间窗，仅抽取 **1 FPS 关键帧拼图（Contact Sheet）**送 VLM，单条 30s Episode VLM 质检成本可压至 **$< ¥0.02$**。

---

## 2. 企业级系统总体架构（EpiScope 2.0 Reference Architecture）

```mermaid
flowchart TD
    subgraph Client["EpiScope Studio (Web / 可选 Electron Desktop)"]
        DS["统一数据源适配层 IDataSource\n① 本地文件拖拽(MCAP/Parquet/URDF)\n② Cloud S3 Range\n③ Foxglove WebSocket 实时真机流"]
        WKP["Multi-Format Worker Pool\n@mcap/core + hyparquet + PointCloud Decoder"]
        MC["MasterClock 2.0 + Layout Engine\nDockview 持久化布局 + Panel Registry"]
        PANELS["动态可扩展面板生态\n3D(URDF/PointCloud2/TF/STL) | 多 Plot 表达式\nRaw Messages | Topic 树 | 2D 相机标注 | QA | Copilot"]

        DS --> WKP --> MC --> PANELS
    end

    subgraph Gateway["Edge & API Gateway (Nginx / Envoy / Cloudflare)"]
        GW["TLS 终止 · 租户限流 · SSE 无缓冲 · Range 透传"]
    end

    subgraph ControlPlane["Control Plane (FastAPI Multi-Tenant Services)"]
        AUTH["企业认证: OIDC/SAML SSO + Scoped API Keys + JWT"]
        TENANT["多租户业务服务 (PostgreSQL RLS 强隔离)\nOrg / Project / Device / Recording / DatasetVersion / Layout"]
        BILL["商业化引擎: Usage Metering + Stripe/支付宝 Webhook + License 验签"]
        AGENT["EpiCopilot 2.0: 原生 Tool Calling + 视觉检索 + Observability"]
    end

    subgraph ComputePlane["Async Data & AI Compute Plane (Temporal / Celery Workers)"]
        INGEST["大文件入湖 Worker\nS3 Multipart 校验 -> MCAP/HDF5/LeRobot 归一化 -> 短 GOP 转码"]
        QA_W["自动化质检 Worker\nCPU 数值预检 + VLM 关键帧语义判别(抓空/碰撞/成败)"]
        VEC_W["多模态索引 Worker\n关键帧 SigLIP Embedding -> 写入向量库支持以文搜帧"]
    end

    subgraph Storage["Data & Storage Infrastructure"]
        PG[("PostgreSQL 16 + pgvector\nRLS 多租户业务库 + 向量检索")]
        RD[("Redis Cluster\n任务队列 / 分布式锁 / 频控 / 预签名缓存")]
        S3[("对象存储 (平台 MinIO/S3 或 客户 BYOC S3/OSS)\n原始录包 / 归一化 Parquet / 短 GOP MP4 / 缩略图")]
    end

    SDK["开发者生态\n① episcope-sdk (Python PyTorch/LeRobot 直连)\n② episcope-agent (机器人边缘端断点续传)"]

    Client <--> GW <--> ControlPlane
    Client -- "Presigned Multipart 直传 / 206 Range 直读" --> S3
    SDK <--> GW
    SDK -- "Range 并行拉取训练集" --> S3
    ControlPlane --> PG
    ControlPlane --> RD
    ControlPlane -- "异步任务投递" --> ComputePlane
    ComputePlane --> PG
    ComputePlane --> S3
```

---

## 3. 多租户核心数据模型升级（PostgreSQL Schema v2.0）

在保留 v1.0 5 张核心表的基础上，升级为标准企业多租户实体层级（所有业务表增加 `org_id` 并开启 PostgreSQL **Row-Level Security (RLS)** 防止跨租户数据泄漏）：

```mermaid
erDiagram
    organizations ||--o{ org_members : has
    organizations ||--o{ projects : owns
    organizations ||--o{ api_keys : issues
    organizations ||--|| subscriptions : billed_by
    organizations ||--o{ usage_records : meters
    projects ||--o{ devices : manages
    projects ||--o{ recordings : stores
    projects ||--o{ dataset_versions : releases
    projects ||--o{ workspace_layouts : shares
    devices ||--o{ recordings : captures
    recordings ||--o{ recording_assets : contains
    recordings ||--o{ events : slices
    recordings ||--o{ qa_annotations : flags
    recordings ||--o{ vlm_qa_jobs : inspects
    dataset_versions ||--o{ dataset_version_items : locks
    recordings ||--o{ dataset_version_items : included_in
```

### 关键新增核心表职责

| 表名 | 核心字段 | 解决的企业级刚需 |
| :--- | :--- | :--- |
| **`organizations` & `org_members`** | `id`, `slug`, `plan_tier`, `byoc_storage_config`(加密 JSONB), `sso_config`, `role` (`owner`/`admin`/`reviewer`/`engineer`/`viewer`) | 企业租户隔离、BYOC 客户自有桶挂载、成员邀请与精细角色 |
| **`projects` & `devices`** | `project_id`, `serial_number`, `robot_model`, `urdf_asset_id`, `calibration_json`, `last_seen_at` | 机器人机队资产管理（区分 50 台不同采数机台的标定参数与故障率统计） |
| **`recordings` & `recording_assets`** | `source_format` (`mcap`/`lerobot`/`hdf5`/`rosbag`), `ingest_status` (`uploading`/`processing`/`ready`/`failed`), `asset_type` (`raw`/`normalized_parquet`/`mp4_faststart`/`thumbnail`/`urdf_mesh`), `size_bytes`, `sha256` | 统一承接多格式原始录包与异步转码产物，支撑精确存储计费与秒级去重 |
| **`events`** | `recording_id`, `start_time_sec`, `end_time_sec`, `label` (`reach`/`grasp`/`place`/`failure`), `metadata_json` | 对标 Foxglove Events：把 10 分钟连续录包切分为高质量子任务片段，支持按片段导出训练集 |
| **`dataset_versions` & `dataset_version_items`** | `project_id`, `version_tag` (`v2.3-clean`), `is_frozen`, `filter_snapshot`, `manifest_sha256`, `recording_id`, `event_id` | **不可变训练数据集快照**：算法训练可 100% 复现，支持版本间 Diff 对比 |
| **`workspace_layouts`** | `project_id`, `owner_id`, `name`, `scope` (`personal`/`team`), `layout_json` (Dockview + Panel Settings) | 团队共享 Foxglove 级面板布局模板，刷新不丢失 |
| **`api_keys`** | `org_id`, `key_prefix`, `key_hash`, `scopes` (`ingest:write`, `dataset:read`, `qa:write`), `expires_at`, `revoked_at` | 供机台边缘端 `episcope-agent` 与 CI/训练集群 `episcope-sdk` 安全调用 |
| **`subscriptions` & `usage_records`** | `provider` (`stripe`/`alipay`/`wechat`/`license_key`), `seat_limit`, `storage_gb_limit`, `metric_type`, `quantity`, `billing_period` | 自动化商业计费、用量账单、超额告警与私有化离线 License 控制 |
| **`vlm_qa_jobs` & `frame_embeddings`** | `recording_id`, `model_name`, `task_success_pred`, `detected_issues`, `embedding vector(768)` (`pgvector`) | 异步 VLM 视觉语义质检与自然语言以文搜帧 |

---

## 4. Studio 前端引擎工业化改造方案（对标 Foxglove 核心架构）

要彻底消除“Demo 感”，前端必须完成 **4 项架构级升级**：

### 4.1 统一数据源抽象层 (`IDataSource`)
将当前硬编码在 `useEpisodeStore` 中的数据加载逻辑重构为可插拔的数据源协议：
- **`LocalFileDataSource`（PLG 获客利器）**：用户将本地 `.mcap`、`.parquet`、`.urdf`（含 `.stl`/`.dae` 文件夹）直接拖入浏览器窗口，**零上传、纯 Web Worker 本地解码秒开**！
- **`CloudRecordingDataSource`**：对接 EpiScope 后端的 S3 Presigned Range 流与 `events`/`qa_annotations`。
- **`FoxgloveLiveWebSocketSource`**：实现标准 **Foxglove WebSocket Protocol**（`foxglove.websocket.v1`），输入 `ws://<robot-ip>:8765` 即可**实时监控正在遥操作采集的真机**（实时 3D 机械臂、相机流与关节曲线）。

### 4.2 动态面板注册中心（Panel Registry）与 Layout 持久化
- 将 Dockview 从“写死 4 个面板”升级为 **Panel Registry**：用户可随时点击顶栏「+ 添加面板」，自由组合多个面板实例，并通过右上角「布局管理」保存/切换/导入导出 JSON 模板（持久化至 `workspace_layouts`）：
  1. **3D 场景面板（升级版）**：新增 **PointCloud2 百万点云着色渲染**（按 Z 高度/强度/RGB）、**TF 坐标系树可视化**、**真实 STL/DAE/GLTF 网格解析（支持 ZIP/文件夹拖拽）**、**2D/3D 边界框与力矩矢量箭头**。
  2. **多通道 Plot 表达式面板**：支持同时打开多个独立 Plot 面板，输入安全表达式（如 `/action[4] - /obs.state[4]`、`velocity(/obs.state[2])`），支持双 Y 轴与同步缩放。
  3. **Topic / Channel 数据流树（Message Browser）**：展示当前录包内所有数据通道、消息类型、采样频率（Hz）、带宽与字段树，拖拽字段直接拖进 Plot 面板即可出图（Foxglove 最经典交互！）。
  4. **Raw Messages 原始帧检查器**：逐帧展开任意 Topic 的原始 JSON/TypedArray 数值、支持字段 Diff 对比。
  5. **多视角图像与 2D 标注叠加面板**：支持视频画面叠加 2D 检测框、关键点、光流/时间码，并支持缩放平移。
  6. **日志与诊断面板（Logs / Diagnostics）**：按级别（INFO/WARN/ERROR）与时间戳过滤机器人底层 ROS 日志，点击日志联动主时钟跳转。
  7. **质检复核、Events 切片与 `EpiCopilot` 面板**：无缝保留并强化具身质检优势。

---

## 5. 工业级数据入湖、异步管线与开发者生态

### 5.1 客户端直传 S3 分片上传（零 API 内存瓶颈）
1. 浏览器/边缘端计算文件 SHA-256（实现秒传去重），调用 `POST /api/v1/uploads/multipart/init` 获取 S3 `upload_id` 与分片 Presigned URLs（每片 16MB–64MB）。
2. 客户端并发直传对象存储（支持断点续传、暂停恢复与进度条），大文件**完全不经过 FastAPI 服务器内存与带宽**。
3. 上传完毕调用 `POST /api/v1/uploads/multipart/complete` 合并对象并触发异步处理管线。

### 5.2 异步后台计算管线（Temporal / Celery Worker）
入库后自动触发 DAG 流水线，前端实时展示处理进度（`上传中 → 格式解析 → 短 GOP 转码 → 数值预检 → VLM 视觉质检 → 就绪`）：
1. **格式归一化**：统一把 `.mcap` / `.hdf5` / `rosbag` / `LeRobot` 抽取为标准列式 Parquet 索引 + 元数据。
2. **媒体优化**：`ffmpeg` 强制转为 `keyint=15` + `-movflags +faststart` + 生成时间轴预览雪碧图（Timeline Thumbnail Sprite，鼠标悬停时间轴即可预览缩略图！）。
3. **双层智能质检**：CPU 规则预检（掉帧/速度突变/限位/静止段）+ 可选 VLM 视觉语义质检（1 FPS 拼图送 Gemini/Qwen-VL，自动输出 `task_success`、抓空时间点、遮挡告警）。

### 5.3 开发者 SDK 生态（形成客户粘性与不可替代性）
- **`episcope-sdk`（Python）**：
  ```python
  import episcope

  # 1. 拉取审核通过的不可变训练数据集版本（支持 Range 并发缓存）
  ds = episcope.load_dataset("acme-robotics/pick-place@v2.3-clean", api_key="epi_live_...")
  for episode in ds.iter_lerobot():
      ...

  # 2. 采集完成后自动断点续传至 EpiScope 触发质检
  episcope.upload_recording(project="pick-place", device="panda-rig-07", path="./ep_0123.mcap")
  ```

---

## 6. 企业安全、合规与私有化交付

| 维度 | 企业级落地设计 |
| :--- | :--- |
| **多租户隔离** | 业务表全量携带 `org_id`，PostgreSQL 开启 RLS 策略，FastAPI 每次请求通过 `SET LOCAL app.current_org_id = ...` 强制数据库层隔离。 |
| **BYOC（客户自有存储）** | 企业客户可配置自己的 AWS S3 / 阿里云 OSS / 私有 MinIO 桶（IAM Role / STS 最小权限），数据永远不出客户云账号，EpiScope 仅存储索引元数据与下发临时签名。 |
| **企业认证与审计** | OIDC / SAML 2.0（飞书、钉钉、Okta、Azure AD）单点登录；全量写操作与数据导出写入不可变审计日志，支持 CSV/JSON 导出满足等保/SOC2 审查。 |
| **私有化交付与 License** | 提供完整 Helm Chart + 离线镜像包；启动时校验 Ed25519 签名的 `license.key`（绑定客户组织名、最大席位数、到期时间、是否启用 VLM/BYOC 模块）。 |

---

## 7. 从 v1.0 到 v2.0 商业上线的 12 周分阶段执行路线

| 里程碑 | 周期 | 核心工程交付 | 商业化阶段目标 |
| :--- | :--- | :--- | :--- |
| **M1 · Studio 工作台工业化（消除 Demo 感）** | **第 1–3 周** | • `IDataSource` 抽象 + **本地拖拽零上传直开 `.mcap`/`.parquet`/`.urdf`/`.mp4`**<br>• **动态面板注册中心**（新增 Topic 树、Raw Messages、自定义 Plot 表达式、日志面板）+ **Layout 持久化/导入导出**<br>• 3D 升级：**PointCloud2 点云 + TF 坐标系树 + 真实 STL/GLTF Mesh** + **Foxglove WebSocket 实时真机连机** | **上线免费公测版（PLG 获客）**：任何机器人工程师打开网址拖入自己的 `.mcap`/`.parquet` 就能用，立刻具备专业产品质感 |
| **M2 · 真实数据入湖、切片版本化与 Python SDK** | **第 4–6 周** | • S3 Presigned Multipart 大文件分片上传 UI（断点续传）<br>• Celery/Redis 异步后台 Worker（MCAP/LeRobot 归一化、短 GOP 转码、缩略图雪碧图、数值预检）<br>• **Events 片段标注裁剪 + 不可变 Dataset Versioning + `episcope-sdk` Python 包** | **开启种子付费客户交付**：可直接对接数采工厂和具身实验室真实 TB 级数据流，签下首批付费合同 |
| **M3 · 多租户 SaaS 底座与商业化计费** | **第 7–9 周** | • `Organization → Project → Device` 多租户改造 + PG RLS<br>• 成员邀请、Scoped API Key、飞书/OIDC SSO<br>• **Billing & Usage Center**：席位/存储/流量实时计量、Stripe & 微信支付宝订阅、私有化 Ed25519 License 验签 | **具备完整自动化 SaaS 创收 + 私有化年费授权交付能力** |
| **M4 · VLM 视觉质检、以文搜帧与 BYOC** | **第 10–12 周** | • 异步 VLM 关键帧语义质检（自动判别任务成败/抓空/碰撞）<br>• `pgvector` + SigLIP 视觉向量检索（自然语言搜异常视频片段）<br>• BYOC 客户自有 S3/OSS 挂载与企业级 K8s Helm Chart | **构筑高毛利商业壁垒**，切入头部主机厂高客单价 Enterprise 年度订单 |

---

## 8. 建议的下一步立即行动（从 M1 启动）

为了让你**最快看到“从 Demo 质变为 Foxglove 级商业工作台”的直观跃迁**，推荐按 **M1 → M2 → M3 → M4** 推进。其中 **M1 的第一刀** 建议立即落地以下 4 个最具震撼力的工业级能力：
1. **本地真实文件拖拽即开（Drag & Drop `.mcap` / `.parquet` / `.mp4` / `.urdf`）**——集成官方 `@mcap/core`，拖入任意真实 ROS 2 / LeRobot 文件浏览器秒开；
2. **动态面板中心 + Layout 保存/切换/导出**——支持自由增删面板、多布局模板持久化；
3. **Topic 数据流树 + Raw Messages 原始帧检查器 + Plot 数学表达式**——完整复刻 Foxglove Studio 核心调试交互；
4. **3D 场景升级（PointCloud2 点云渲染 + TF 坐标系树 + 真实 STL Mesh 加载）+ Foxglove WebSocket 实时真机流接入**。
