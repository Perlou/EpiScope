# EpiScope 1.0 — 系统与详细技术设计文档（DESIGN）

- **文档版本**：v1.0
- **关联文档**：[产品需求规格说明书](./PRD.md) | [全栈工程实施规划](../ARCHITECTURE_PLAN.md)
- **目标读者**：前后端研发、3D 图形工程师、AI Agent 工程师

---

## 1. 总体技术架构设计

EpiScope 1.0 采用 **前后端分离 + 浏览器端计算下沉（Worker + Imperative Engine） + 后端轻量化异步服务 + 原生 Agent 运行时** 的架构风格：

- **前端渲染层（Imperative 60 FPS Plane）**：`MasterClock`、`SceneEngine`、`UrdfRig`、`PlotController`、`VideoSyncController` 全部用纯 TypeScript 编写，独立于 React 生命周期运行，彻底规避虚拟 DOM Diff 带来的帧抖动。
- **前端应用层（Declarative Control Plane）**：React 19 + Dockview + Zustand 仅管理低频状态（当前选中 Episode ID、筛选条件、QA 列表、对话历史、1Hz 采样性能指标）。
- **后端服务层（Async Data & Workflow Plane）**：FastAPI + SQLAlchemy 2.0 Async + PostgreSQL 16 + Redis 7 + MinIO，提供高并发检索、Range 流式代理/预签名、事务状态机与 PyArrow 预检。
- **AI 智能体层（Observable Agent Plane）**：基于原生 `openai` Async SDK 手写 Function Calling 状态循环，不引入重型黑盒框架；每次调用完整落盘 `agent_traces`。

---

## 2. 前端核心引擎详细设计 (`apps/web/src/core/`)

### 2.1 SoA 内存布局与 Web Worker 零拷贝协议

为避免 30,000+ 帧数据在主线程触发 GC 停顿，`parquet.worker.ts` 通过 `hyparquet` + 自定义 `rangeAsyncBuffer` 仅拉取必要列，并打包为 **Structure of Arrays (SoA)** 定型数组：

```typescript
// apps/web/src/workers/types.ts
export interface SoAEpisodePayload {
  episodeId: string;
  fps: number;
  numFrames: number;
  numJoints: number;
  durationSec: number;
  jointNames: string[];
  /** 长度 = numFrames，单调递增相对秒数 (Float64 保障微秒级时间戳精度) */
  timestamps: Float64Array;
  /** 长度 = numFrames，原始帧序号 */
  frameIndices: Int32Array;
  /**
   * 通道优先 (Channel-Major) 连续内存：
   * joint j 在帧 i 的值位于 obsState[j * numFrames + i]
   * 优势：直接通过 subarray(j * N, (j + 1) * N) 零拷贝喂给 uPlot！
   */
  obsState: Float32Array;
  /** 同上，通道优先：action[j * numFrames + i] */
  action: Float32Array;
  /** Worker 内顺带产出的前端即时预检异常列表 */
  anomalies: PrecheckAnomaly[];
}
```

**零拷贝传输**：Worker 侧使用 `Comlink.transfer(payload, [payload.timestamps.buffer, payload.frameIndices.buffer, payload.obsState.buffer, payload.action.buffer])` 移交所有权。移交后 Worker 侧对应 `ArrayBuffer.byteLength === 0`，主线程零内存复制开销。

> **内存预算测算**：对于 14-DOF、50Hz × 10min（30,000 帧）超长 Episode：
> - `timestamps`：`30,000 × 8B = 240 KB`
> - `obsState + action`：`2 × 14 × 30,000 × 4B = 3.36 MB`
> - 总常驻内存 **$< 4\text{ MB}$**，且 `TimelineBuffer` LRU 缓存上限为 2 条 Episode，彻底消除 OOM 风险。

---

### 2.2 `MasterClock` 单例时钟与二分插值算法

`MasterClock` 是整个前端唯一的播放时间事实来源（Single Source of Truth）。

#### 核心数据结构与接口
```typescript
export interface FrameSample {
  timeSec: number;
  frameIndex: number;        // 最近左帧下标
  alpha: number;             // 插值系数 [0, 1]
  obsJoints: Float32Array;   // 复用预分配缓冲，严禁每帧 new Float32Array！
  actJoints: Float32Array;   // 复用预分配缓冲
}

export type ClockSubscriber = (sample: FrameSample, isPlaying: boolean) => void;
```

#### 二分查找 + 线性插值（Lerp）实现细节
1. **预分配复用缓冲**：`MasterClock` 在加载 Episode 时分配两个长度为 `numJoints` 的 `Float32Array`（`obsScratch` / `actScratch`），每帧原地覆写，实现 **60 FPS 零对象分配（Zero Allocation per Tick）**。
2. **定位算法**（$O(\log N)$）：
   - 给定 `t`（已 clamp 到 `[t[0], t[N-1]]`），利用上帧缓存索引 `lastIdx` 先做 $O(1)$ 局部向前探测（连续播放 99% 场景命中 `lastIdx` 或 `lastIdx + 1`），未命中再回退标准二分查找 `lowerBound(timestamps, t)`。
   - 计算插值系数：
     $$\alpha = \frac{t - t_i}{t_{i+1} - t_i} \in [0, 1]$$
   - 对每个关节 $j \in [0, J-1]$ 执行线性插值：
     $$q_j(t) = q_{j,i} + \alpha \cdot (q_{j,i+1} - q_{j,i})$$
3. **订阅者驱动顺序**：
   1. `UrdfRig.applyJointAngles(sample.obsJoints)` $\rightarrow$ `SceneEngine.render()`
   2. `PlotController.setCursorTime(sample.timeSec)`（直接操作 uPlot Canvas Overlay，不触发 React）
   3. `VideoSyncController.syncTo(sample.timeSec, isPlaying, playbackRate)`
   4. `TimelineBar` 绑定的轻量 DOM Ref 回调（直接更新进度条 `transform: translateX(...)` 与 `timeCodeEl.textContent`，每帧 0 React setState）。

---

### 2.3 Three.js + URDF 渲染与坐标系对齐 (`SceneEngine.ts` & `UrdfRig.ts`)

1. **坐标系硬对齐（Z-up $\rightarrow$ Y-up）**：
   - ROS / URDF 遵循右手 Z-up（X 前、Y 左、Z 上），Three.js 遵循右手 Y-up（X 右、Y 上、Z 朝向观察者）。
   - 在 `UrdfRig` 构建场景层级：
     ```text
     Scene (Y-up)
      ├── GridHelper + GroundPlane (Y = 0)
      ├── DirectionalLight + HemisphereLight
      └── robotRoot (THREE.Group)  <-- 强制设置 robotRoot.rotation.x = -Math.PI / 2
           └── URDFRobot (由 urdf-loader 解析挂载)
     ```
   - 这样 URDF 内部所有关节轴（`axis="0 0 1"` 等）均保持原坐标系语义不变，无需逐关节改写旋转矩阵。
2. **关节高亮机制（联动 `seek_viewport`）**：
   - `UrdfRig.highlightJoint(jointName: string | null)` 查找目标关节及其子 Link 的 `THREE.Mesh`，缓存原始材质并替换为带脉冲自发光（`emissive: 0xff5722`）的高亮材质；取消高亮或切换关节时精确还原原材质。
3. **尺寸自适应与显存回收**：
   - 使用 `ResizeObserver` 监听 Dockview 面板容器尺寸变化，自动同步 `camera.aspect` 与 `renderer.setSize(w, h, false)`。
   - 卸载旧 URDF 时递归遍历 `geometry.dispose()` 与 `material.dispose()`。

---

### 2.4 多路视频帧级同步控制器 (`VideoSyncController.ts`)

| 场景 | 检测机制 | 同步策略 |
| :--- | :--- | :--- |
| **连续播放态** | 使用 `video.requestVideoFrameCallback`（不支持时降级 rAF 轮询 `video.currentTime`）采集真实呈帧时间 $t_v$，计算漂移 $\Delta = t_v - t_{\text{master}}$ | • $|\Delta| \le 16\text{ ms}$：保持 `video.playbackRate = masterRate`。<br>• $16\text{ ms} < |\Delta| \le 60\text{ ms}$：施加平滑比例微调 `playbackRate = masterRate * clamp(1 - Δ * 1.5, 0.94, 1.06)`，2–3 帧内无感收敛。<br>• $|\Delta| > 60\text{ ms}$：执行硬 `video.currentTime = t_master`。 |
| **高频拖拽态（Scrubbing）** | 监听每路 `<video>` 的 `seeking` / `seeked` 状态标志 | 实施 **In-flight Seek 合并**：若当前视频正在 `seeking`，仅将最新 `targetTime` 存入 `pendingSeekTime`；一旦 `seeked` 回调触发且 `pendingSeekTime !== null`，立即发起一次最新 `seek`，避免浏览器解码线程积压卡死。 |
| **暂停/单帧步进** | 直接对齐时间戳 | 暂停全部 `<video>` 并设置精确 `currentTime = t_master`，将各路最大漂移上报 `PerfStore`（1Hz 节流）。 |

---

### 2.5 uPlot 多通道曲线与异常标记插件 (`PlotController.ts`)

- **零拷贝数据源组装**：利用 SoA 通道优先布局，直接将 `[timestamps, obsState.subarray(j*N, (j+1)*N), action.subarray(j*N, (j+1)*N), ...]` 传入 `uPlot.setData()`，不产生任何 JS 数组拷贝。
- **视觉编码**：
  - `observation.state[j]`：实线（width `1.75px`），高对比色板；
  - `action[j]`：同色系虚线（`dash: [5, 4]`, opacity `0.75`）；
  - 跟踪误差模式（Toggle）：额外绘制 $|a_j - q_j|$ 填充区域。
- **自定义 Canvas 插件**：
  1. **直驱游标线插件**：`MasterClock` 调用 `setCursorTime(t)` 时仅重绘轻量垂直游标层（或触发 `u.redraw(false, true)`），无需 React 介入。
  2. **异常标记绘制插件**：在 `hooks.draw` 中根据 `qa_annotations` 绘制垂直告警带（`frame_drop` 红色、`velocity_spike` 橙色、`tracking_error` 黄色）。
  3. **点击跳转联动**：点击或拖拽 uPlot 画布直接调用 `MasterClock.seek(t)`。

---

## 3. 后端核心服务详细设计 (`apps/api/`)

### 3.1 分层架构与依赖注入

```text
HTTP / SSE Request
   │
   ▼
Routers (FastAPI)          ── 参数反序列化(Pydantic)、JWT & RBAC Depends、SSE 响应封装
   │
   ▼
Services (Domain Logic)    ── Episode 检索、状态机与审计事务、PyArrow 预检、Range 媒体分发
   │
   ├──► SQLAlchemy 2.0 AsyncSession (PostgreSQL 16)
   ├──► Redis Async Client (Presign URL 缓存 / Rate Limit)
   ├──► MinIO / aioboto3 S3 Client (Parquet / MP4 / URDF)
   └──► EpiCopilot Runtime (OpenAI Async SDK + Tools + Fallback + Tracer)
```

### 3.2 HTTP Range 分片传输与 MinIO 双 Endpoint 设计

经典容器部署痛点：API 容器访问 MinIO 使用内网地址 `http://minio:9000`，但浏览器只能访问宿主机/公网域名 `http://localhost:9000`。若直接用内网地址签名再替换 Host，会导致 S3 Signature V4 校验失败。

**解决方案（双轨保障）**：
1. **双客户端配置**：
   - `MINIO_INTERNAL_ENDPOINT=http://minio:9000`（用于后端上传、PyArrow 预检读取与流代理）；
   - `MINIO_PUBLIC_ENDPOINT=http://localhost:9000`（专门用于生成浏览器可直连的 Presigned URL，保证签名 Host 与浏览器请求一致）。
2. **后端 Range 代理端点 (`GET /api/v1/media/stream/{object_key:path}`)**：
   - 解析请求头 `Range: bytes=<start>-<end>`（支持 `bytes=0-1023`、`bytes=1024-`、`bytes=-4096` 后缀读取——`hyparquet` 读取 Parquet Footer 时必用后缀 Range！）。
   - 先调用 MinIO `head_object`（结果可缓存于 Redis 60s）获取精确 `ContentLength` 与 `ETag`。
   - 校验区间合法性：越界返回 `416 Range Not Satisfiable` + `Content-Range: bytes */{total}`。
   - 合法请求调用 MinIO `get_object(Bucket, Key, Range=f"bytes={start}-{end}")`，以 64KB chunk 流式返回 **`206 Partial Content`**，附带完整响应头：
     - `Content-Range: bytes {start}-{end}/{total}`
     - `Accept-Ranges: bytes`
     - `Content-Length: {end - start + 1}`
     - `Cache-Control: private, max-age=300`

### 3.3 自动预检算法数学规范 (`precheck_service.py` & `PrecheckAnalyzer.ts`)

前后端共享同一套可配置的预检阈值协议 `PrecheckConfig`：

| 检测维度 | 数学判定公式 | 默认阈值 | 告警级别 |
| :--- | :--- | :--- | :--- |
| **掉帧检测 (`frame_drop`)** | $\Delta t_i = t_i - t_{i-1} > T_{\text{drop}}$<br>其中默认 $T_{\text{drop}} = 0.040\text{ s}$（可选自适应 $\max(1.5/\text{fps}, 0.040)$） | `40 ms`（自适应模式 `1.5×dt`） | $\Delta t > 80\text{ ms}$ 为 `critical`，否则 `warning` |
| **关节速度突变 (`velocity_spike`)** | $v_{j,i} = \left|\frac{q_{j,i} - q_{j,i-1}}{\max(\Delta t_i, 10^{-4})}\right| > v_{\max}$ | `4.5 rad/s`（连续多帧合并为一个异常区间） | $> 6.5\text{ rad/s}$ 为 `critical`，否则 `warning` |
| **跟踪误差超限 (`tracking_error`)** | $e_{j,i} = |a_{j,i} - q_{j,i}| > e_{\max}$ 且连续持续时长 $> 0.20\text{ s}$ | `0.25 rad`，持续 `200 ms` | 峰值 $> 0.45\text{ rad}$ 为 `critical`，否则 `warning` |
| **全局跟踪 RMSE** | $\text{RMSE} = \sqrt{\frac{1}{N \cdot J}\sum_{i=1}^{N}\sum_{j=1}^{J}(a_{j,i} - q_{j,i})^2}$ | 写入 `episodes.tracking_rmse` 供排序与检索 | 汇总指标 |

> 合并策略：同一关节、同一异常类别在 `300ms` 窗口内连续触发的采样点合并为一条 `qa_annotations` 区间记录（保留峰值 `metric_value` 与峰值所在 `frame_index`），避免时间轴被数百个重叠标记点淹没。

### 3.4 质检状态机与原子审计事务 (`qa_service.py`)

```python
ALLOWED_TRANSITIONS: dict[QAStatus, dict[QAStatus, set[UserRole]]] = {
    QAStatus.PENDING: {
        QAStatus.IN_REVIEW: {UserRole.ADMIN, UserRole.REVIEWER},
    },
    QAStatus.IN_REVIEW: {
        QAStatus.APPROVED: {UserRole.ADMIN, UserRole.REVIEWER},
        QAStatus.REJECTED: {UserRole.ADMIN, UserRole.REVIEWER},
    },
    QAStatus.REJECTED: {
        QAStatus.IN_REVIEW: {UserRole.ADMIN, UserRole.REVIEWER},
    },
    QAStatus.APPROVED: {
        QAStatus.IN_REVIEW: {UserRole.ADMIN},  # 仅 Admin 可撤回重审
    },
}
```

执行流程（单数据库事务 `async with session.begin():`）：
1. `SELECT ... FROM episodes WHERE id = :id FOR UPDATE` 行级锁读取当前记录；
2. 校验 `expected_current_status == episode.qa_status`，不匹配返回 `409 Conflict`（防多人并发审核覆盖）；
3. 校验 `(current, target)` 与 `actor.role` 命中 `ALLOWED_TRANSITIONS`，否则返回 `400` / `403`；
4. 若 `target == REJECTED` 或 `APPROVED -> IN_REVIEW`，校验 `reason.strip()` 非空；
5. 更新 `episode.qa_status`（进入 `in_review` 时自动绑定 `assigned_reviewer_id = actor.id`）并同事务写入 `audit_logs`。

---

## 4. EpiCopilot 智能体引擎详细设计 (`apps/api/app/agent/`)

### 4.1 原生 Function Calling 执行循环

```mermaid
flowchart TD
    S["POST /api/v1/agent/chat\n初始化 TraceRecorder(trace_id)"] --> C{"LLM_API_KEY 已配置?"}
    C -- "否" --> FB["FallbackRuleEngine\n规则解析 + 执行 Tool + 生成回答"]
    C -- "是" --> LOOP["Hop = 0..3 循环"]
    LOOP --> CALL["AsyncOpenAI.chat.completions.create\n(timeout=15s, tools=3 个 Schema)"]
    CALL -- "超时 / 429 / 5xx" --> FB
    CALL -- "返回 tool_calls" --> VAL["Pydantic 严格校验参数\n(timeout=5s 执行 DB 查询或构造 client_action)"]
    VAL --> EMIT["SSE 推送 tool_call_end\n若为 seek_viewport 则推送 client_action"]
    EMIT --> NEXT{"Hop < 4?"}
    NEXT -- "是" --> LOOP
    NEXT -- "否" --> FORCE["强制禁用 tools 汇总最终回答"]
    CALL -- "返回文本内容" --> STREAM["SSE 流式推送 token"]
    FB --> SAVE["异步落库 agent_traces\n(status=success|fallback)"]
    FORCE --> SAVE
    STREAM --> SAVE
    SAVE --> DONE["SSE 推送 done {trace_id, latency, tokens}"]
```

### 4.2 安全护栏与参数归一化
- **`query_episodes`**：所有筛选字段均通过 Pydantic 白名单模型 `QueryEpisodesArgs` 解析后映射到 SQLAlchemy ORM `select()` 条件，杜绝任意 SQL 拼接；`limit` 强制上限 `20`。
- **`analyze_episode_qa`**：支持 UUID 或 `episode_code`（如 `EP-2026-0001`）双索引查找；返回给 LLM 的异常列表最多保留按严重度与指标排序的 Top 15 条，防止超长上下文浪费 Token。
- **`seek_viewport`**：
  1. 确定目标 Episode（优先 `args.episode_id`，否则取当前请求上下文 `req.episode_id`）；
  2. 校验 `timestamp`：若 `< 0` 或 `> episode.duration_sec`，自动 clamp 到合法区间并在 tool return JSON 中注明 `clamped: true`；
  3. 校验 `highlight_joint`：精确匹配 `episode.joint_names`；若不匹配则尝试子串模糊匹配（例如模型传 `"joint3"` 自动归一化为 `"panda_joint3"`）；仍无法匹配则置 `null`；
  4. 通过 SSE 队列发送 `event: client_action`，并向 LLM 返回 `{"dispatched": true, "timestamp": ..., "highlight_joint": ...}`。

### 4.3 Observability 指标口径 (`agent_traces` & `/metrics/summary`)
- **总调用量 & 成功率 / 降级率**：按 `status`（`success` / `fallback` / `timeout` / `error`）聚合统计；
- **延迟分布**：使用 PostgreSQL `percentile_cont(0.5)` 与 `percentile_cont(0.95)` 计算 P50 / P95 `total_latency_ms`，并在详情抽屉展示 `llm_latency_ms` vs `tool_latency_ms` 占比条；
- **Tool 命中统计**：展开 `jsonb_array_elements(tool_calls)` 统计每个 Tool 的调用次数、平均耗时与错误率；
- **Token 消耗与人工满意度**：汇总 `prompt_tokens` / `completion_tokens` / `total_tokens`，并计算 `feedback_score = 1` 占已评价样本的百分比。

---

## 5. 部署架构与安全设计 (`infra/`)

### 5.1 Docker Compose 服务拓扑

| 服务名 | 镜像 / 构建 | 端口映射 | 关键健康检查与启动依赖 |
| :--- | :--- | :--- | :--- |
| `postgres` | `postgres:16-alpine` | `5432:5432` | `pg_isready -U episcope` |
| `redis` | `redis:7-alpine` | `6379:6379` | `redis-cli ping` |
| `minio` | `minio/minio:latest` | `9000:9000` (API), `9001:9001` (Console) | `curl -f http://localhost:9000/minio/health/live` |
| `minio-init` | `minio/mc:latest` (一次性) | - | 等待 `minio` healthy，创建 `episcope-data` bucket 并设置 Range CORS |
| `api` | `infra/docker/api.Dockerfile` | `8000:8000` | 依赖 `postgres`/`redis`/`minio-init`；启动入口自动执行 `alembic upgrade head && python scripts/seed.py && uvicorn` |
| `web` | `infra/docker/web.Dockerfile` (Nginx) | `3000:80` | 依赖 `api` healthy；Nginx 反代 `/api/` 至 `http://api:8000` 并为 `/api/v1/agent/chat` 显式关闭 `proxy_buffering off` 与 `proxy_cache off` 以保证 SSE 实时流式推送 |

### 5.2 Nginx SSE 与 Range 代理关键配置要点
- SSE 路由 `/api/v1/agent/chat`：`proxy_http_version 1.1; proxy_set_header Connection ''; proxy_buffering off; proxy_read_timeout 120s;`
- Range 媒体路由 `/api/v1/media/stream/`：`proxy_set_header Range $http_range; proxy_set_header If-Range $http_if_range; proxy_buffering off;`

---

## 6. 验证与质量保障策略

| 验证层级 | 验证工具与方式 | 覆盖重点 |
| :--- | :--- | :--- |
| **前端静态与单测** | `tsc --noEmit` + `eslint` + `vitest` | `MasterClock` 二分插值精度、SoA 切片索引正确性、`PrecheckAnalyzer` 边界用例、`AgentActionDispatcher` 白名单安全测试 |
| **前端性能与同步实测** | 内置 `PerfHud` + 烧录时间码视频 + React Render 计数器 | 播放态 60 FPS、React 零高频重渲染、音画/3D/曲线偏差 `< 16ms`、Worker `ArrayBuffer` 零拷贝验证 |
| **后端自动化测试** | `pytest` + `httpx.AsyncClient` | RBAC 权限矩阵（200/403）、质检状态机与乐观锁（409）、HTTP Range `206/416` 字节精度、Agent Tool 护栏与超时降级 |
| **全栈端到端验收** | `docker compose up --build` + 浏览器实测 | 冷启动自动 Seed、登录不同角色完成审核流转、EpiCopilot 对话触发 3D 视口精确跳转并核对 Observability Trace |
