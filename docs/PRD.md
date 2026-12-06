# EpiScope 1.0 — 产品需求规格说明书（PRD）

- **文档版本**：v1.0
- **关联文档**：[详细技术设计文档](./DESIGN.md) | [全栈工程实施规划](../ARCHITECTURE_PLAN.md)
- **适用范围**：EpiScope 1.0 全栈具身智能数据运营、3D 多模态可视化与智能质检平台

---

## 1. 产品背景与核心目标

在具身智能（Embodied AI）VLA / Imitation Learning 的数据闭环中，遥操作采集产生的多模态 Episode 数据（多视角视频 + 高频关节状态 + 控制指令 + URDF 运动学模型）普遍面临三大痛点：
1. **数据资产散落难检索**：海量 Episode 缺乏按机器人型号、任务、质量指标、审核状态的多维管理与追踪。
2. **肉眼看视频难发现底层控制缺陷**：传统播放器无法将多路视频、3D 机械臂姿态与关节 `observation.state` / `action` 曲线帧级对齐，导致掉帧、关节速度跳变、控制器跟踪滞后等隐蔽脏数据混入训练集。
3. **人工质检效率低、缺乏智能辅助**：人工逐帧排查数百条长轨迹耗时极高，且缺少可审计的质检流转状态机与可观测的 AI 辅助排查手段。

**EpiScope 1.0 的核心目标**：构建一体化全栈平台，完整打通机器人遥操作数据的 **入库管理 $\rightarrow$ 自动预检 $\rightarrow$ 帧级 3D 多模态同步回放 $\rightarrow$ 人工复核与 RBAC 状态流转 $\rightarrow$ AI 智能体辅助排查与可观测性治理** 闭环。

---

## 2. 用户角色与权限模型（RBAC）

| 角色 (`role`) | 典型用户 | 核心诉求 | 核心权限边界 |
| :--- | :--- | :--- | :--- |
| **管理员 (`admin`)** | 数据平台负责人 | 全局数据治理、异常工单重审、监控 AI 助手成本与效果 | 拥有全部读写权限；可撤回已通过工单；可查看全员 `EpiCopilot` Trace 与观测指标 |
| **质检员 (`reviewer`)** | 数据标注/质检工程师 | 高效定位异常帧、复核预检告警、标注问题、执行通过/驳回 | 可认领与流转 `pending`/`in_review`/`rejected` 状态；可创建与解决人工标注；可查看本人 Agent Trace |
| **算法工程师 (`algorithm`)** | 具身算法研究员 | 导入新采数据集、排查跟踪误差、筛选高质量 `approved` 数据用于训练 | 可入库 Episode 与触发重跑预检；对质检标注与状态流转为**只读**（不可直接审批通过）；可使用 `EpiCopilot` 分析数据 |

---

## 3. 功能需求清单（Functional Requirements）

> 优先级说明：**P0** = v1.0 核心必做（架构红线）；**P1** = v1.0 体验闭环关键项；**P2** = 需求评审建议纳入的 v1.1 增强项。

### 3.1 数据中台与资产检索（FR-01）

| 编号 | 需求项 | 优先级 | 详细需求描述 |
| :--- | :--- | :---: | :--- |
| FR-01.1 | 多维检索与排序 | P0 | 支持按 `dataset_name`、`robot_type`、`task_name`（模糊搜索）、`qa_status`、`has_anomalies`、`min_drop_frames`、`min_tracking_rmse` 筛选，并支持按创建时间、掉帧数、跟踪 RMSE、时长排序与分页。 |
| FR-01.2 | Episode 入库与 LeRobot 兼容 | P0 | 支持标准 LeRobot v2 Schema（Parquet 含 `timestamp`, `frame_index`, `observation.state`, `action` + 多路 MP4 + URDF）入库注册，自动提取帧数、FPS、时长与关节列表。 |
| FR-01.3 | Range 流式媒体分发 | P0 | 所有 MP4 视频与 Parquet 数据均需支持 HTTP Range (`206 Partial Content`) 分片按需传输，避免未播放即全量下载大文件。 |
| FR-01.4 | 训练子集 Manifest 导出 | P2 | *（建议新增）* 支持将当前筛选结果（如 `qa_status=approved`）一键导出为标准 JSON/Parquet 路径清单，直接对接下游模型训练管线。 |

### 3.2 高性能 3D 多模态同步回放引擎（FR-02）

| 编号 | 需求项 | 优先级 | 详细需求描述 |
| :--- | :--- | :---: | :--- |
| FR-02.1 | 单一事实来源主时钟 | P0 | 全局 `MasterClock` 统一驱动 3D 视口、多路视频与 uPlot 曲线；支持播放/暂停、倍速（`0.25x / 0.5x / 1x / 2x`）、时间轴拖拽、单帧步进（`±1 frame`），同步误差严格 **$< 16\text{ ms}$**。 |
| FR-02.2 | 3D URDF 机械臂渲染 | P0 | 基于 Three.js + `urdf-loader` 加载机器人 URDF，在根节点统一执行 `-Math.PI / 2` 旋转（ROS Z-up $\rightarrow$ Three.js Y-up）；支持轨道相机旋转/缩放/视角重置，支持高亮指定异常关节（发光材质 + 悬浮标注）。 |
| FR-02.3 | 关节状态 vs 指令叠加曲线 | P0 | 基于 uPlot 实现多关节高频时间序列曲线，**同屏叠加显示** `observation.state`（实际关节角）与 `action`（目标指令角），支持按关节勾选过滤、局部时间窗缩放与跟踪误差 $|a - q|$ 观察。 |
| FR-02.4 | 多视角视频网格同步 | P0 | 支持同时播放 1–4 路同步相机视频（如 `top`、`wrist`），连续播放平滑追帧、拖拽时防解码雪崩，并显示实时同步误差（ms）。 |
| FR-02.5 | 可拖拽多面板工作台 | P0 | 基于 `Dockview` 提供灵活可拖拽/缩放/停靠的多面板 IDE 式布局（Episode 列表、3D 视口、多路视频、关节曲线、质检复核、EpiCopilot）。 |
| FR-02.6 | 末端轨迹线与快捷键 | P2 | *（建议新增）* 3D 视口可选叠加末端执行器（EEF）运动轨迹线；提供高频质检快捷键（`Space`、`←/→`、`[/]` 跳转上下异常点）。 |

### 3.3 自动预检与人工质检闭环（FR-03）

| 编号 | 需求项 | 优先级 | 详细需求描述 |
| :--- | :--- | :---: | :--- |
| FR-03.1 | 自动异常预检扫描 | P0 | 自动扫描：① **掉帧**（默认帧间隔 $> 40\text{ ms}$，并支持按 FPS 自适应规则 $\Delta t > \max(1.5/\text{fps}, 40\text{ ms})$）；② **关节速度突变**（$|\Delta q_j / \Delta t| > v_{\max}$）；③ **跟踪误差超限**（$|a_j - q_j|$ 持续超阈值）。结果持久化并在时间轴与 uPlot 生成可视化彩色标记点，点击标记点即刻跳转对应时间戳。 |
| FR-03.2 | 质检工单状态机 | P0 | 强制执行状态迁移：`pending` $\rightarrow$ `in_review` $\rightarrow$ `approved` / `rejected`（驳回必填原因），`rejected` 可重审进入 `in_review`，`approved` 仅 `Admin` 可撤回重审；采用乐观锁防止多人并发覆盖。 |
| FR-03.3 | 人工时间戳打标 | P0 | 质检员可在当前播放帧一键创建人工标注（起止时间、类别、严重度、关联关节、备注），并可标记预检告警为“已解决（Resolved）”。 |
| FR-03.4 | 全链路审计日志 | P0 | 每次状态变更与关键质检操作自动写入不可变 `audit_logs`（操作人、角色、原状态、目标状态、原因、时间），可在面板实时回溯。 |
| FR-03.5 | 扩展预检规则（限位/静止段） | P2 | *（建议新增）* 增加 NaN/Inf 数值检测、URDF 物理限位越界检测与首尾无效静止帧占比统计。 |

### 3.4 EpiCopilot 智能质检助手与可观测性（FR-04）

| 编号 | 需求项 | 优先级 | 详细需求描述 |
| :--- | :--- | :---: | :--- |
| FR-04.1 | 原生 Function Calling 对话 | P0 | 基于 OpenAI 兼容 SDK（支持 Gemini / DeepSeek）实现原生多轮 Tool Calling，通过 SSE 流式返回思考步骤、工具调用状态卡片与最终分析结论。 |
| FR-04.2 | 三大核心业务工具 | P0 | ① `query_episodes(filter)`：自然语言查库检索异常/特定状态 Episode；② `analyze_episode_qa(episode_id)`：读取结构化预检报告、误差排名与人工标注；③ `seek_viewport(timestamp, highlight_joint)`：下发前端联动指令。 |
| FR-04.3 | 视口主动联动 | P0 | 当 Agent 触发 `seek_viewport` 时，前端接收 SSE `client_action` 并直接驱动 `MasterClock.seek()` 暂停至异常帧，同时在 3D 视口高亮目标关节并在 uPlot 自动聚焦异常时间窗。 |
| FR-04.4 | Agent Observability 监控面板 | P0 | 独立记录每轮对话的 `trace_id`、命中工具列表、LLM/Tool/总耗时、Prompt/Completion Token、执行状态及人工点赞/点踩反馈；提供可视化监控弹窗展示 P50/P95 延迟、工具分布、Token 消耗与好评率。 |
| FR-04.5 | 超时与离线降级 | P1 | LLM API 未配置或发生超时/限流时，自动切换至确定性规则引擎执行基础检索/分析/跳转并标记 `status=fallback`，保障系统全场景可演示。 |

### 3.5 工程运维与性能可观测（FR-05）

| 编号 | 需求项 | 优先级 | 详细需求描述 |
| :--- | :--- | :---: | :--- |
| FR-05.1 | 本地一键容器编排 | P0 | 通过 `infra/docker-compose.yml` 一键拉起 PostgreSQL、Redis、MinIO、API、Web 及自动数据初始化（Migration + Seed）。 |
| FR-05.2 | 实时性能监控浮窗 | P1 | 前端可开关 `PerfHud` 悬浮窗，展示实时 3D FPS、音画/3D 最大同步漂移（ms）、JS 堆内存与近期 API P95 响应耗时。 |
| FR-05.3 | CI 质量门禁 | P1 | GitHub Actions 自动执行前端 Lint/Typecheck/Build 与后端 Ruff/Pytest 测试。 |

---

## 4. 核心业务流程

### 4.1 质检复核与 AI 辅助排查主流程

```mermaid
flowchart LR
    A["1. Episode 入库\n(Parquet + MP4 + URDF)"] --> B["2. 自动预检扫描\n(掉帧 / 速度突变 / 跟踪误差)"]
    B --> C["3. 状态: pending\n进入待检池"]
    C --> D["4. Reviewer 认领\n状态 -> in_review"]
    D --> E["5. 3D + 视频 + 曲线\n帧级同步回放"]
    E <--> F["EpiCopilot 辅助排查\nquery / analyze / seek_viewport"]
    E --> G{"6. 人工复核决策"}
    G -- "数据合格" --> H["approved\n写入 audit_logs"]
    G -- "存在严重缺陷\n(必填原因)" --> I["rejected\n写入 audit_logs"]
    I -- "重新复核" --> D
```

---

## 5. 非功能性需求（Non-Functional Requirements）

| 类别 | 量化指标要求 |
| :--- | :--- |
| **前端渲染性能** | 3D 视口 + uPlot + 双路视频回放稳定 **$\ge 58$ FPS**（目标 60 FPS）；连续播放期间 React 组件高频重渲染次数 = **0**。 |
| **多模态同步精度** | 3D 机械臂姿态、uPlot 游标与多路视频帧时间偏差 **$< 16\text{ ms}$**（60Hz 单帧预算内）。 |
| **数据加载性能** | Parquet 在 Web Worker 侧通过 Range 读取与 SoA `Transferable` 零拷贝移交，20s Episode 切换加载耗时 **$< 300\text{ ms}$**；浏览器仅 LRU 缓存最多 2 条 Episode 内存。 |
| **API 与 Agent 可靠性** | 常规检索 API P95 **$< 200\text{ ms}$**；Agent 单次 LLM 调用超时 `15s`、总 SSE 超时 `35s`，具备 100% 确定性降级兜底。 |
| **安全与鉴权** | 密码哈希存储（Argon2/Bcrypt）；JWT Bearer 鉴权；所有写接口强制校验 RBAC 角色与 Pydantic 参数边界，杜绝 SQL 注入与非法 Tool 指令。 |
| **离线可用性** | 内置零外网依赖 Panda URDF + 幂等种子脚本（真实 Parquet + 烧录时间码 MP4），完全断网环境下仍可完整跑通所有核心功能。 |

---

## 6. 需求评审建议与演进路线（v1.0 vs v1.1）

在落地评审中，以下 **6 项高价值改进** 建议按阶段纳入（前 3 项已直接融入 v1.0 底层设计以防返工，后 3 项规划为 v1.1 迭代）：

1. **【v1.0 底层已吸收】自适应掉帧阈值**：除保留 `> 40ms` 基准外，预检配置同时支持基于数据集 FPS 的自适应阈值 $\max(1.5 / \text{fps}, 40\text{ ms})$，避免 50Hz 数据漏检或 20Hz 数据全量误报。
2. **【v1.0 底层已吸收】视频入库短 GOP + FastStart 硬约束**：入库与种子转码强制 `keyint=15` 与 `-movflags +faststart`，否则浏览器端 Range 拖拽无法满足 `< 16ms` 同步体验。
3. **【v1.0 底层已吸收】结构化驳回原因 + 认领乐观锁**：状态流转接口强制携带 `expected_current_status` 防止多质检员并发覆盖；支持结构化异常分类便于后续统计数据良率。
4. **【v1.1 建议】3D 末端轨迹线（EEF Trail）与子任务分段（Subtask Tagging）**：直接在 3D 场景渲染末端 Link 空间轨迹，并支持标定 `reach/grasp/place` 区间。
5. **【v1.1 建议】训练子集导出（Training Manifest Export）**：按 `approved` 状态与质量分数一键导出训练清单，彻底闭环“采集 → 质检 → 训练”。
6. **【v1.1 建议】Agent 草稿标注工具（`suggest_annotation`）**：在人工确认前提下由 `EpiCopilot` 预填标注表单，进一步压缩单条 Episode 复核耗时。
