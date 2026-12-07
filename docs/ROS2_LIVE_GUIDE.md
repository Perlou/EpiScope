# EpiScope 2.0 真机 ROS 2 Foxglove WebSocket 实时联调指南

> **协议标准**：`foxglove.websocket.v1` + 原生 ROS 2 OMG CDR_LE 二进制编码
> **适用对象**：遥操作工程师、具身硬件联调工程师、客户现场 Live Demo 演示人员

---

## 1. 零硬件 30 秒本地实机仿真联调（推荐先试）

EpiScope 仓库内置了完整的标准 `foxglove.websocket.v1` 真机推流模拟器 [`apps/api/scripts/ros2_foxglove_sim.py`](../apps/api/scripts/ros2_foxglove_sim.py)，无需物理机械臂即可实时推送 **5 路原生 ROS 2 CDR & 诊断流**：

| Topic | Schema | 编码 | 频率 | Studio 联动效果 |
| :--- | :--- | :--- | :---: | :--- |
| `/joint_states` | `sensor_msgs/msg/JointState` | `cdr` | 30 Hz | 3D URDF 机械臂实时同步运动 + TF 坐标系树更新 |
| `/teleop/action_cmd` | `episcope_msgs/msg/JointCommand` | `json` | 30 Hz | 遥操作目标指令对比 |
| `/camera/depth/points` | `sensor_msgs/msg/PointCloud2` | `cdr` | 10 Hz | 3D 场景实时渲染 1,152 点 RGB 动态工作台与目标物体点云 |
| `/camera/top/image_raw/compressed` | `sensor_msgs/msg/CompressedImage` | `cdr` (PNG) | 10 Hz | 多视角相机面板零重渲染直播 `LIVE CDR` 实时画面 |
| `/rosout` | `rcl_interfaces/msg/Log` | `json` | 周期 + 异常 | 诊断日志面板实时心跳与红色力矩尖峰告警（默认每 15s 自动注入 1.5s 故障） |

### 1.1 一键启动推流器

```bash
# Franka Panda 8-DoF（默认端口 8765，每 15s 注入一次模拟碰撞告警）
make sim-robot

# 或启动 ALOHA 14-DoF 双臂真机流
make sim-robot-aloha

# 自定义参数（如关闭故障注入、提高到 50Hz）
cd apps/api && .venv/bin/python scripts/ros2_foxglove_sim.py \
  --host 127.0.0.1 --port 8765 --robot franka --hz 50 --fault-every-sec 0
```

### 1.2 在 EpiScope Web Studio 中连机观看

1. 打开浏览器访问 EpiScope Studio（本地 `http://localhost:5173/`）。
2. 点击顶部工具栏 **「打开数据源」** → 切换到 **「实时 WebSocket」** 标签页。
3. 确认地址为 `ws://127.0.0.1:8765`，点击 **「连接真机」**。
4. 立即观察 4 大面板实时联动：
   - **3D 视口**：机械臂实时运动 + 动态彩色点云（故障注入瞬间目标立方体与扫描环自动变红）；
   - **多视角相机**：顶部出现 `LIVE CDR · /camera/top/image_raw/compressed` 实时画面；
   - **Topic 通道树**：实时刷新 5 个 Topic 的 `cdr`/`json` 编码、实时频率（Hz）与带宽（kbps）；
   - **诊断日志**：每 15 秒自动收到 `/safety_monitor` 的 `ERROR` 级别力矩异常告警。

---

## 2. 对接真实物理 ROS 2 机械臂（Humble / Jazzy）

EpiScope 2.0 直接兼容官方 `ros-$ROS_DISTRO-foxglove-bridge`，无需在机器人端编写任何自定义插件。

### 2.1 在机器人上位机安装与启动 `foxglove_bridge`

```bash
# 安装官方 Foxglove Bridge（以 ROS 2 Humble 为例）
sudo apt update && sudo apt install -y ros-humble-foxglove-bridge

# 启动 WebSocket 网关（限制关键 Topic 白名单，避免未压缩原始 RGB 撑爆局域网）
ros2 launch foxglove_bridge foxglove_bridge_launch.xml \
  port:=8765 \
  address:=0.0.0.0 \
  send_buffer_limit:=10000000 \
  topic_whitelist:="['/joint_states','/tf','/tf_static','/camera/.*compressed','/camera/depth/points','/rosout']"
```

### 2.2 跨公网 / HTTPS 安全连机（WSS）

当 EpiScope Web 部署在 HTTPS（`https://studio.episcope.corp`）时，浏览器安全策略要求 WebSocket 必须走 **`wss://`** 或本地回环 **`ws://127.0.0.1`**。推荐两种方式：

1. **开发 / 调试机 SSH 端口转发（最安全、零公网暴露）**：
   ```bash
   ssh -N -L 8765:127.0.0.1:8765 robot@<机器人IP>
   # 然后在 HTTPS 页面直接填 ws://127.0.0.1:8765（浏览器允许 localhost 明文 WS）
   ```
2. **局域网 Nginx TLS 转发 `wss://`**：在网关层为 `8765` 配置 `proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`。

---

## 3. 常见问题排查

| 现象 | 排查要点 |
| :--- | :--- |
| 连接提示无法连接 `ws://...` | 确认 `make sim-robot` 或 `foxglove_bridge` 已启动，且防火墙已放行 `8765` 端口 |
| 3D 模型未随 `/joint_states` 运动 | 检查机器人 URDF 关节名顺序与 `/joint_states` 自由度数量（Franka 8-DoF / ALOHA 14-DoF，可在 3D 面板顶部切换机型） |
| 相机流未出现 | 确认相机发布了 `sensor_msgs/msg/CompressedImage`（`jpeg` 或 `png` 格式），而非未压缩的 `sensor_msgs/msg/Image` |
