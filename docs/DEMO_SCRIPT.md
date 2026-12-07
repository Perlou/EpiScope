# EpiScope 2.1 — 3 分钟客户与投资人高光演示剧本

> **演示目标**：在 3 分钟内完整展现 EpiScope 对标 Foxglove / Rerun 的 **60 FPS 具身 3D Studio、真实 HuggingFace LeRobot 真机数据、真机 ROS 2 实时流 + 无损录包入湖、AI 质检与商业 SaaS 配额闭环**。

---

## 0. 演示前 30 秒环境检查

确保本地 3 个服务已启动（或直接指向线上部署域名）：
```bash
# 1. 后端 API (8001) + 24 条多机型数据 + 真实 HuggingFace ALOHA 轨迹
make seed-api
make import-hf
cd apps/api && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8001

# 2. ROS 2 Foxglove WebSocket 真机推流器 (8765)
make sim-robot

# 3. Web Studio (5173)
VITE_API_BASE_URL=http://127.0.0.1:8001 pnpm dev:web
```

---

## 1. 演示路线（严格控制在 3 分钟内）

### 第 1 幕（0:00 – 0:45）｜商业门户 → 真实 ALOHA 双臂 60 FPS 多模态回放
1. 打开 `http://localhost:5173/?view=landing`，快速扫过 Foxglove 风格官网与 4 档定价（Free / Pro ¥199 / Team ¥499 / Enterprise 私有化）。
2. 点击 **「免费进入 Studio」**，展示极简无噪顶栏与左侧 **「全部数据集」下拉框**（含真实 HuggingFace `lerobot/aloha_sim_insertion_human`、`lerobot/aloha_sim_transfer_cube_human` 以及 Franka / ALOHA 共 28 条轨迹）。
3. 选中一条 **真实 HuggingFace ALOHA 双臂轨迹（`HF-ALOHA-...`）**，按 `Space` 播放：
   - **话术亮点**：“浏览器直接通过 HTTP 206 Range 按需拉取 Parquet 与短 GOP MP4，14 自由度双臂 3D URDF、真实相机视频与关节曲线 60 FPS 帧级同步，鼠标悬停时间轴即可预览 5×4 缩略图雪碧图。”
4. 顺手在顶栏点击 **亮色/暗色** 一键切换，展示高对比度工业视觉质感。

---

### 第 2 幕（0:45 – 1:45）｜真机 ROS 2 WebSocket 实时流 + 一键无损录包入湖
1. 点击顶栏紫色 **「打开数据源」** → **「真机实时流 (WS)」** → 连接 `ws://127.0.0.1:8765`（标准 `foxglove.websocket.v1` + 原生 ROS 2 OMG CDR 二进制）。
2. 展示 4 大面板实时联动：**3D 机械臂运动 + 1,152 点实时 RGB 点云 + 相机面板 `LIVE CDR` 画面 + 每 15s 触发的红色碰撞异常告警**。
3. 点击顶栏 **「录制 MCAP」**，录 4 秒点击红色 **`REC ...`** 停止，在弹出浮窗点击 **「一键入湖云端」**：
   - **话术亮点**：“遥操作工程师边监控真机边无损录制成标准 ROS 2 `.mcap`，点一下直接 SHA-256 秒传去重 + 分片上传，服务端自动归一化成 LeRobot v2 Parquet 并完成掉帧/速度突变/RMSE 自动预检，彻底打通采数→入湖→质检闭环。”

---

### 第 3 幕（1:45 – 2:30）｜2D 框选质检 + EpiCopilot 联动 + 质检运营看板
1. 在右侧 **「多视角相机」** 点 **「2D 框选」**，拖拽框出缺陷区域自动写入质检标注；
2. 切到 **「EpiCopilot 助手」** 点击快捷指令 *「列出掉帧最严重的 3 条待复核轨迹」*：
   - 展示原生 Function Calling 工具调用链、自动联动 3D 视口跳转高亮异常关节，同时指出顶栏 **`AI 已用/上限`** 计数实时 `+1`。
3. 点击顶栏 **「工作台工具 → 质检看板」**：
   - 展示整个组织的质检良品率、高频异常分布、Franka vs ALOHA 机型 RMSE 对比，以及左侧轨迹列表的 **「批量质检」** 多选一键审批。

---

### 第 4 幕（2:30 – 3:00）｜企业级商业化、BYOC 与私有化交付收尾
1. 点击 **「工作台工具 → 企业中心」**：
   - 展示组织成员与飞书/钉钉/Okta **OIDC SSO**、Scoped API Keys、**BYOC 自有 OSS/S3 桶（Fernet 加密 + AWS SigV4 预签名，数据不出客户云）**、以及 **Ed25519 非对称离线 License**（私有化断网 K8s Helm 一键交付）。
2. 总结收尾：“开源免费体验本地直开 `.mcap`/`.parquet`，团队按席位 SaaS 订阅，大厂按年私有化授权，配套官方 `episcope` Python SDK 两行代码直连 PyTorch / LeRobot 训练。”
