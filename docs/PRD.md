# EpiScope 2.0 — 产品需求规格说明书（PRD）

- **文档版本**：v2.0（Production-Ready RC）
- **关联文档**：[详细技术设计文档](./DESIGN.md) | [全栈架构规划](../ARCHITECTURE_PLAN.md) | [商业化路线图](./ENTERPRISE_ROADMAP.md) | [生产部署手册](./DEPLOYMENT.md)
- **适用范围**：EpiScope 2.0 企业级具身智能（Embodied AI）数据运营、60 FPS 多模态 3D Studio、AI 视觉质检与商业化多租户 SaaS / 私有化平台

---

## 1. 产品背景与核心目标

在具身智能（Embodied AI）VLA 与模仿学习的数据闭环中，机器人遥操作采集的多模态录包（多视角相机 + 高频关节状态/指令 + 深度点云 + URDF 运动学）面临五大核心痛点：
1. **格式碎片化与查看门槛高**：产线同时存在 ROS 2 `.mcap`（CDR 二进制）、LeRobot `.parquet`、`.urdf/.stl` 与多路 `.mp4`，传统工具无法在浏览器内零上传帧级对齐回放。
2. **隐蔽控制缺陷难靠肉眼发现**：掉帧、关节速度跳变、策略跟踪滞后、抓取滑脱等脏数据极易混入训练集。
3. **数据集不可复现、质检流程不可审计**：缺少不可变训练集版本快照、子任务切片（Events）与 RBAC 状态机审计链。
4. **缺少面向商业化与大客户的安全底座**：数采基地与主机厂需要多租户强隔离、成员邀请、企业 OIDC SSO、BYOC 数据不出 VPC 及断网私有化授权。
5. **高昂的人工与 VLM 质检成本**：逐帧调用 VLM 成本极高，必须结合零成本 CPU 数值预检与低成本关键帧拼图把单条成本压至 `< ¥0.02`。

**EpiScope 2.0 核心目标**：打造对标 Foxglove 与 Rerun 的具身智能专属数据闭环平台，打通 **零上传 3D Studio 调试 → 分片入湖与异步转码 → 自动预检 + VLM 语义质检 + 2D 画框复核 → 不可变训练集版本化与 Python SDK/CLI 拉取 → 多租户商业计费与私有化交付** 的端到端闭环。

---

## 2. 用户角色、组织层级与权限模型（RBAC + Scoped API Keys）

### 2.1 多租户组织层级
`Organization（企业租户）` → `Project（数据项目）` → `Device（采数机台）` / `Episode（轨迹）` / `DatasetVersion（训练版本）`，核心数据按 `org_id` 强隔离。

### 2.2 角色权限矩阵

| 角色 (`role`) | 典型用户 | 核心权限边界 |
| :--- | :--- | :--- |
| **系统管理员 (`admin`)** | 企业 Owner / 平台负责人 | 全量读写权限；管理组织/项目/机台、邀请成员与变更角色、配置飞书/钉钉/Okta OIDC SSO、挂载 BYOC 云存储、订阅结账、激活 Ed25519 离线 License、导出合规审计 CSV、查看全员 Agent Trace |
| **质检工程师 (`reviewer`)** | 数采基地质检 / 标注员 | 认领/通过/驳回质检工单、时间轴人工打标、2D 相机画框缺陷标注、Events 子任务切片、触发 VLM 视觉质检与语义搜帧、查看本人 Agent Trace |
| **算法研究员 (`algorithm`)** | 具身算法 / 训练工程师 | 分片上传入湖、重跑自动预检、冻结不可变数据集版本与 Diff、签发 Scoped API Key、使用 `episcope-sdk` / CLI 拉取训练集与语义搜帧；质检状态流转只读 |

### 2.3 Scoped API Key 细粒度权限
支持签发 `epi_live_...` 密钥并限定作用域：`episodes:read`、`ingest:write`、`datasets:read`、`qa:write`、`agent:invoke`，服务端在对应接口强制校验，越权返回 `403`。

---

## 3. 功能需求全景（Functional Requirements — 全部已交付）

### 3.1 工业级 3D 多模态 Studio 工作台（FR-01）

| 编号 | 需求项 | 状态 | 详细规格 |
| :--- | :--- | :---: | :--- |
| FR-01.1 | 60 FPS 主时钟与零重渲染 | ✅ | `MasterClock` 单例经二分查找 + Lerp 驱动 Three.js、uPlot、多路视频与时间轴 DOM Ref，同步误差 `< 16ms`，连续播放期间 React 零高频重渲染。 |
| FR-01.2 | 本地拖拽与 ROS 2 CDR 解析 | ✅ | 全屏拖拽直开 `.mcap`（原生解码 JSON 与 **ROS 2 CDR 二进制 `JointState` / `PointCloud2` / `CompressedImage`**）、`.parquet`、`.urdf + .stl`、`.mp4`。 |
| FR-01.3 | Foxglove WebSocket 真机流 | ✅ | 实现 `foxglove.websocket.v1` 协议连接真机，内置 30Hz 模拟推流器供无硬件即刻测试。 |
| FR-01.4 | 多机型 3D 视口与点云/TF | ✅ | 内置 `Franka Panda 7-DOF` 与 `ALOHA 双臂协同台` URDF 一键切换（严格 Z-up → Y-up）；支持真实 PointCloud2 着色（高度/距离/RGB）、TF 坐标系树与 EEF 轨迹线。 |
| FR-01.5 | 安全 Plot 表达式与动态布局 | ✅ | `uPlot` 同屏叠加 `state` vs `action` 与无 `eval` 数学表达式（`vel()`/`abs()`/`act[i]-obs[i]`）；Dockview 9 面板动态添加、3 套预设与布局 JSON 导入/导出。 |
| FR-01.6 | 2D 相机画框与时间轴雪碧图 | ✅ | 多视角相机支持 `1x–4x` 缩放平移与直接拖拽画 2D 缺陷 Bounding Box（自动回写质检标注）；时间轴悬停零重渲染展示 `5×4` 缩略图雪碧图与异常/事件提示。 |
| FR-01.7 | 亮色/暗色高可读性双主题 | ✅ | 顶栏与官网一键切换暗色/亮色模式（`localStorage` 持久化），3D/uPlot/Dockview/时间轴实时联动；暗色中性灰满足 WCAG AA+，全局字号舒适可读。 |

### 3.2 工业级数据入湖、切片、版本化与开发者 SDK（FR-02）

| 编号 | 需求项 | 状态 | 详细规格 |
| :--- | :--- | :---: | :--- |
| FR-02.1 | 分片断点续传与异步入湖 | ✅ | 浏览器端计算 SHA-256 秒传去重、分片上传、后台队列与独立 Worker 进程（`python -m app.worker`）完成解析、短 GOP `faststart` 转码与 PyArrow 预检。 |
| FR-02.2 | HTTP 206 Range 流式分发 | ✅ | MP4、Parquet 与时间轴雪碧图均支持高效缓存与 RFC 9110 `206 Partial Content` / `416` 分片读取。 |
| FR-02.3 | Events 子任务切片 | ✅ | 在时间轴上标记 `reach / grasp / place / failure` 等子任务片段并彩色渲染，便于按片段清洗训练数据。 |
| FR-02.4 | 不可变数据集版本与 Diff | ✅ | 按状态/机型冻结不可变训练快照（生成 SHA-256 Manifest），支持任意两版本新增/删减/帧数 Diff 对比。 |
| FR-02.5 | `episcope-sdk` 与 `episcope` CLI | ✅ | 独立可安装 Python 包，提供 `EpiScopeClient`（上传/拉取版本/语义搜帧）与 `episcope upload\|pull\|search\|versions` 命令行工具。 |

### 3.3 自动化预检、质检状态机与 AI 视觉壁垒（FR-03）

| 编号 | 需求项 | 状态 | 详细规格 |
| :--- | :--- | :---: | :--- |
| FR-03.1 | CPU 数值预检 | ✅ | 自适应掉帧检测（$\max(1.5/\text{fps}, 40\text{ ms})$）、关节速度突变、持续跟踪误差、NaN 检测及关节 RMSE 排名。 |
| FR-03.2 | RBAC 质检状态机与审计 | ✅ | 强制状态迁移 + 乐观锁 (`409 Conflict`) + 结构化驳回标签 + 全量不可变 `audit_logs`（支持 Admin 导出 UTF-8 BOM CSV）。 |
| FR-03.3 | `EpiCopilot 2.0` 与可观测性 | ✅ | 原生 `openai.AsyncOpenAI` 4 大 Tool（`query_episodes`、`analyze_episode_qa`、`seek_viewport`、`search_visual_frames`），SSE 直接联动 3D 视口跳转高亮；内置离线降级与 `agent_traces` P95/Token/好评率监控。 |
| FR-03.4 | 低成本 VLM 视觉语义质检 | ✅ | 通过 `ffmpeg 2x2` Contact Sheet 抽取关键帧拼图送多模态 VLM（无 Key 自动启发式回退），单条成本 `< ¥0.02`，输出任务成败预测、置信度与可跳转缺陷帧。 |
| FR-03.5 | 自然语言以文搜帧 | ✅ | 64 维双语多模态向量检索（支持 PostgreSQL `pgvector` HNSW 索引），输入自然语言毫秒定位匹配帧并一键跨 Episode 跳转 3D 视口。 |

### 3.4 商业化多租户 SaaS、企业安全与云原生运维（FR-04）

| 编号 | 需求项 | 状态 | 详细规格 |
| :--- | :--- | :---: | :--- |
| FR-04.1 | 商业官网与自助开户 | ✅ | Foxglove 风格产品官网与 4 档定价门户（`/?view=landing`），支持外部访客自助创建独立多租户组织。 |
| FR-04.2 | 成员邀请与企业 OIDC SSO | ✅ | 管理员生成 7 天邀请码（受席位上限校验）、变更成员角色/移出成员；支持配置飞书/钉钉/Okta/GitHub OIDC SSO 及邮箱域名白名单与 JIT 建号。 |
| FR-04.3 | 商业计费、Webhook 与 License | ✅ | 实时席位/存储/AI 配额计量、在线结账账单（`INV-...`）、Stripe Webhook 真实 HMAC-SHA256 验签与幂等防重放、**Ed25519 非对称离线 License**（`EPILIC2....`）。 |
| FR-04.4 | BYOC 自有云存储 | ✅ | 支持挂载阿里云 OSS / AWS S3 / MinIO / GCS，Fernet 加密保存凭证并通过 `boto3` 生成真实 AWS SigV4 直读预签名 URL。 |
| FR-04.5 | 监控与容器化私有交付 | ✅ | 暴露 Prometheus `/metrics` 指标，提供 Docker Compose（含 `pgvector` + `worker`）与完整 K8s Helm Chart（含 Ingress/HPA）。 |

---

## 4. 非功能需求验收基准（NFR）

- **渲染性能**：3D 视口稳定 `60 FPS`，播放期间 `TimelineBar` React 重渲染次数为 `0`，前端主入口包 `< 200 kB`（实测 `187.7 kB` / gzip `54.5 kB`）。
- **多模态同步**：3D 机械臂、uPlot 游标与多路视频同步漂移 `< 16 ms`。
- **安全隔离**：严格多租户 `org_id` 边界、API Key 细粒度 Scope 强校验、非对称 Ed25519 验签、Fernet 密文凭证存储、所有外部输入 Pydantic v2 强校验。
- **质量门禁**：全量自动化测试 100% 通过（前端 `13/13` Vitest + 后端 `30/30` Pytest），零 Lint / TypeScript / 构建告警。
