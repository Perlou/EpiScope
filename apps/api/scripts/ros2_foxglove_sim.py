"""EpiScope 2.0 真机 ROS 2 Foxglove WebSocket 实时推流器（foxglove.websocket.v1）.

零物理硬件即可在本地模拟一台完整的 ROS 2 具身遥操作机器人（Franka Panda 或 ALOHA 双臂），
严格遵循标准 Foxglove WebSocket Protocol (`foxglove.websocket.v1`) 与 ROS 2 OMG CDR_LE 二进制编码，
向 EpiScope Web Studio 实时推送 5 路数据流：
  1. `/joint_states`                 — `sensor_msgs/msg/JointState`      (CDR, 30 Hz)
  2. `/teleop/action_cmd`            — `episcope_msgs/msg/JointCommand`  (JSON, 30 Hz)
  3. `/camera/depth/points`          — `sensor_msgs/msg/PointCloud2`     (CDR, 10 Hz, XYZ+RGB)
  4. `/camera/top/image_raw/compressed` — `sensor_msgs/msg/CompressedImage` (CDR PNG, 10 Hz)
  5. `/rosout`                       — `rcl_interfaces/msg/Log`          (JSON, 心跳与异常告警)

Usage:
    cd apps/api && .venv/bin/python scripts/ros2_foxglove_sim.py --port 8765 --robot franka
    # 可选周期注入模拟故障（碰撞力矩尖峰 / 夹爪打滑）用于演示诊断与监控联动：
    cd apps/api && .venv/bin/python scripts/ros2_foxglove_sim.py --port 8765 --fault-every-sec 12
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import signal
import struct
import time
import zlib
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import websockets
from websockets.asyncio.server import ServerConnection, serve
from websockets.typing import Subprotocol

FRANKA_JOINT_NAMES = [
    "panda_joint1",
    "panda_joint2",
    "panda_joint3",
    "panda_joint4",
    "panda_joint5",
    "panda_joint6",
    "panda_joint7",
    "panda_finger_joint1",
]

ALOHA_JOINT_NAMES = [
    "left_waist",
    "left_shoulder",
    "left_elbow",
    "left_forearm_roll",
    "left_wrist_angle",
    "left_wrist_rotate",
    "left_gripper",
    "right_waist",
    "right_shoulder",
    "right_elbow",
    "right_forearm_roll",
    "right_wrist_angle",
    "right_wrist_rotate",
    "right_gripper",
]


class CdrWriter:
    """ROS 2 OMG CDR_LE (little-endian) binary serializer matching Ros2CdrDecoder.ts."""

    def __init__(self) -> None:
        # 4-byte ROS 2 CDR_LE encapsulation header
        self._buf = bytearray(b"\x00\x01\x00\x00")

    def _align(self, n: int) -> None:
        rel = len(self._buf) - 4
        rem = rel % n
        if rem:
            self._buf.extend(b"\x00" * (n - rem))

    def write_uint8(self, v: int) -> None:
        self._buf.append(v & 0xFF)

    def write_int32(self, v: int) -> None:
        self._align(4)
        self._buf.extend(struct.pack("<i", v))

    def write_uint32(self, v: int) -> None:
        self._align(4)
        self._buf.extend(struct.pack("<I", v))

    def write_float64(self, v: float) -> None:
        self._align(8)
        self._buf.extend(struct.pack("<d", v))

    def write_string(self, text: str) -> None:
        raw = text.encode("utf-8")
        self.write_uint32(len(raw) + 1)  # ROS 2 CDR includes trailing NUL
        self._buf.extend(raw)
        self._buf.append(0)

    def write_string_array(self, items: Sequence[str]) -> None:
        self.write_uint32(len(items))
        for item in items:
            self.write_string(item)

    def write_float64_array(self, values: Sequence[float]) -> None:
        self.write_uint32(len(values))
        if values:
            self._align(8)
            self._buf.extend(struct.pack(f"<{len(values)}d", *values))

    def write_uint8_array(self, data: bytes) -> None:
        self.write_uint32(len(data))
        self._buf.extend(data)

    def write_header(self, stamp_sec: float, frame_id: str) -> None:
        sec = int(math.floor(stamp_sec))
        nsec = int(round((stamp_sec - sec) * 1e9))
        self.write_int32(sec)
        self.write_uint32(nsec)
        self.write_string(frame_id)

    def to_bytes(self) -> bytes:
        return bytes(self._buf)


def encode_ros2_joint_state(
    *,
    stamp_sec: float,
    names: Sequence[str],
    positions: Sequence[float],
    velocities: Sequence[float] = (),
    efforts: Sequence[float] = (),
    frame_id: str = "panda_link0",
) -> bytes:
    w = CdrWriter()
    w.write_header(stamp_sec, frame_id)
    w.write_string_array(names)
    w.write_float64_array(positions)
    w.write_float64_array(velocities)
    w.write_float64_array(efforts)
    return w.to_bytes()


def encode_ros2_pointcloud2(
    *,
    stamp_sec: float,
    xyz: np.ndarray,
    rgb: np.ndarray,
    frame_id: str = "camera_depth_optical_frame",
) -> bytes:
    """Encodes Nx3 float32 XYZ + Nx3 uint8 RGB into standard ROS 2 CDR PointCloud2."""
    n = int(xyz.shape[0])
    point_step = 16
    raw_points = np.empty(
        n,
        dtype=np.dtype([("x", "<f4"), ("y", "<f4"), ("z", "<f4"), ("rgb", "<u4")]),
    )
    raw_points["x"] = xyz[:, 0]
    raw_points["y"] = xyz[:, 1]
    raw_points["z"] = xyz[:, 2]
    r = rgb[:, 0].astype(np.uint32)
    g = rgb[:, 1].astype(np.uint32)
    b = rgb[:, 2].astype(np.uint32)
    raw_points["rgb"] = (r << 16) | (g << 8) | b

    w = CdrWriter()
    w.write_header(stamp_sec, frame_id)
    w.write_uint32(1)  # height
    w.write_uint32(n)  # width

    fields = [
        ("x", 0, 7, 1),
        ("y", 4, 7, 1),
        ("z", 8, 7, 1),
        ("rgb", 12, 6, 1),
    ]
    w.write_uint32(len(fields))
    for name, offset, datatype, count in fields:
        w.write_string(name)
        w.write_uint32(offset)
        w.write_uint8(datatype)
        w.write_uint32(count)

    w.write_uint8(0)  # is_bigendian = False
    w.write_uint32(point_step)
    w.write_uint32(n * point_step)  # row_step
    w.write_uint8_array(raw_points.tobytes())
    w.write_uint8(1)  # is_dense = True
    return w.to_bytes()


def encode_ros2_compressed_image(
    *,
    stamp_sec: float,
    img_bytes: bytes,
    fmt: str = "png",
    frame_id: str = "camera_top",
) -> bytes:
    w = CdrWriter()
    w.write_header(stamp_sec, frame_id)
    w.write_string(fmt)
    w.write_uint8_array(img_bytes)
    return w.to_bytes()


def encode_rgb_png(img_rgb: np.ndarray) -> bytes:
    """Zero-dependency fast PNG encoder for an HxWx3 uint8 numpy array."""
    h, w, c = img_rgb.shape
    if c != 3:
        raise ValueError("Expected HxWx3 RGB array")

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    # Prepend PNG filter byte 0 (None) to each scanline
    scanlines = np.hstack([np.zeros((h, 1), dtype=np.uint8), img_rgb.reshape(h, w * 3)])
    compressed = zlib.compress(scanlines.tobytes(), level=1)
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", compressed)
        + chunk(b"IEND", b"")
    )


def build_live_pointcloud(t: float, fault_active: bool) -> tuple[np.ndarray, np.ndarray]:
    """Generates a dynamic workbench + moving target cube + robot sweep point cloud (ROS Z-up)."""
    # 1. Static lab workbench grid (24x24 = 576 pts)
    gx = np.linspace(-0.45, 0.55, 24, dtype=np.float32)
    gy = np.linspace(-0.45, 0.45, 24, dtype=np.float32)
    xx, yy = np.meshgrid(gx, gy)
    table_xyz = np.stack([xx.ravel(), yy.ravel(), np.full(xx.size, 0.015, dtype=np.float32)], axis=1)
    table_rgb = np.tile(np.array([58, 72, 92], dtype=np.uint8), (table_xyz.shape[0], 1))

    # 2. Moving target manipulation object (rotating luminous cube, 6x6x6 = 216 pts)
    cx = 0.28 + 0.10 * math.cos(t * 0.85)
    cy = 0.16 * math.sin(t * 0.85)
    cz = 0.10 + 0.05 * max(0.0, math.sin(t * 1.3))
    c_lin = np.linspace(-0.045, 0.045, 6, dtype=np.float32)
    qx, qy, qz = np.meshgrid(c_lin, c_lin, c_lin)
    cube_xyz = np.stack([qx.ravel() + cx, qy.ravel() + cy, qz.ravel() + cz], axis=1)
    cube_color = np.array([244, 63, 94] if fault_active else [52, 211, 153], dtype=np.uint8)
    cube_rgb = np.tile(cube_color, (cube_xyz.shape[0], 1))

    # 3. Dynamic end-effector laser scan halo (360 pts)
    angles = np.linspace(0.0, 2.0 * math.pi, 360, dtype=np.float32)
    rad = 0.22 + 0.04 * np.sin(angles * 5.0 + t * 3.0)
    halo_x = 0.18 + rad * np.cos(angles)
    halo_y = rad * np.sin(angles)
    halo_z = 0.34 + 0.12 * np.sin(angles * 2.0 + t * 2.2)
    halo_xyz = np.stack([halo_x, halo_y, halo_z], axis=1).astype(np.float32)
    halo_rgb = np.tile(
        np.array([251, 146, 60] if fault_active else [139, 92, 246], dtype=np.uint8),
        (halo_xyz.shape[0], 1),
    )

    return (
        np.vstack([table_xyz, cube_xyz, halo_xyz]),
        np.vstack([table_rgb, cube_rgb, halo_rgb]),
    )


def build_live_camera_png(t: float, joints: Sequence[float], fault_active: bool) -> bytes:
    """Renders a fast 240x150 live robotics top-camera sensor view encoded as PNG."""
    h, w = 150, 240
    img = np.zeros((h, w, 3), dtype=np.uint8)
    # Dark obsidian sensor background + subtle lab grid
    img[:, :] = (18, 22, 30)
    img[::20, :] = (32, 40, 54)
    img[:, ::20] = (32, 40, 54)

    # Workbench surface rectangle
    img[22:128, 30:210] = (28, 35, 48)
    img[22:24, 30:210] = (74, 88, 114)
    img[126:128, 30:210] = (74, 88, 114)
    img[22:128, 30:32] = (74, 88, 114)
    img[22:128, 208:210] = (74, 88, 114)

    # Target object (emerald or rose under fault)
    obj_x = int(125 + 42 * math.cos(t * 0.85))
    obj_y = int(75 + 28 * math.sin(t * 0.85))
    obj_color = (244, 63, 94) if fault_active else (52, 211, 153)
    img[max(0, obj_y - 9) : min(h, obj_y + 9), max(0, obj_x - 9) : min(w, obj_x + 9)] = obj_color

    # Robot end-effector projection driven by joint0/joint1
    j0 = float(joints[0]) if len(joints) > 0 else 0.0
    j1 = float(joints[1]) if len(joints) > 1 else 0.0
    ee_x = int(max(16, min(w - 16, 120 + 62 * math.sin(j0 * 1.4))))
    ee_y = int(max(16, min(h - 16, 76 + 38 * math.cos(j1 * 1.6))))

    # Draw arm link from base (36, 75) to end-effector
    steps = 40
    for s in range(steps):
        u = s / float(steps)
        px = int(36 + (ee_x - 36) * u)
        py = int(75 + (ee_y - 75) * u)
        img[max(0, py - 2) : min(h, py + 3), max(0, px - 2) : min(w, px + 3)] = (139, 92, 246)

    # Crosshair around end-effector
    img[max(0, ee_y - 12) : min(h, ee_y + 13), max(0, ee_x - 1) : min(w, ee_x + 2)] = (56, 189, 248)
    img[max(0, ee_y - 1) : min(h, ee_y + 2), max(0, ee_x - 12) : min(w, ee_x + 13)] = (56, 189, 248)

    # Live pulse bar at bottom (moves smoothly with t)
    bar_x = int((t * 48) % (w - 24))
    img[h - 6 : h - 2, bar_x : bar_x + 24] = (244, 63, 94) if fault_active else (16, 185, 129)

    # Red border alert frame when fault is injected
    if fault_active:
        img[0:4, :] = (244, 63, 94)
        img[h - 4 : h, :] = (244, 63, 94)
        img[:, 0:4] = (244, 63, 94)
        img[:, w - 4 : w] = (244, 63, 94)

    return encode_rgb_png(img)


def pack_foxglove_message_data(sub_id: int, timestamp_ns: int, payload: bytes) -> bytes:
    """Packs Foxglove WebSocket v1 Binary Opcode 0x01 (Message Data): <B I Q> + payload."""
    return struct.pack("<BIQ", 0x01, sub_id, timestamp_ns) + payload


@dataclass(slots=True)
class SimConfig:
    host: str = "127.0.0.1"
    port: int = 8765
    robot: str = "franka"
    hz: float = 30.0
    fault_every_sec: float = 15.0


class FoxgloveRobotStreamer:
    """Standard `foxglove.websocket.v1` WebSocket server streaming live ROS 2 CDR telemetry."""

    def __init__(self, config: SimConfig) -> None:
        self.config = config
        self.joint_names = (
            ALOHA_JOINT_NAMES if config.robot == "aloha" else FRANKA_JOINT_NAMES
        )
        self.channels: list[dict[str, Any]] = [
            {
                "id": 1,
                "topic": "/joint_states",
                "encoding": "cdr",
                "schemaName": "sensor_msgs/msg/JointState",
                "schema": "",
            },
            {
                "id": 2,
                "topic": "/teleop/action_cmd",
                "encoding": "json",
                "schemaName": "episcope_msgs/msg/JointCommand",
                "schema": "{}",
            },
            {
                "id": 3,
                "topic": "/camera/depth/points",
                "encoding": "cdr",
                "schemaName": "sensor_msgs/msg/PointCloud2",
                "schema": "",
            },
            {
                "id": 4,
                "topic": "/camera/top/image_raw/compressed",
                "encoding": "cdr",
                "schemaName": "sensor_msgs/msg/CompressedImage",
                "schema": "",
            },
            {
                "id": 5,
                "topic": "/rosout",
                "encoding": "json",
                "schemaName": "rcl_interfaces/msg/Log",
                "schema": "{}",
            },
        ]
        # Map client -> {channel_id: subscription_id}
        self._clients: dict[ServerConnection, dict[int, int]] = {}
        self._start_mono = time.monotonic()

    def _compute_pose(self, t: float) -> tuple[list[float], list[float], bool]:
        fault_active = (
            self.config.fault_every_sec > 0
            and (t % self.config.fault_every_sec) > (self.config.fault_every_sec - 1.5)
        )
        n = len(self.joint_names)
        if self.config.robot == "aloha":
            base = [0.0, -0.35, 0.85, 0.0, 0.4, 0.0, 0.03] * 2
            amp = [0.45, 0.28, 0.32, 0.35, 0.3, 0.4, 0.015] * 2
        else:
            base = [0.0, -0.45, 0.0, -2.15, 0.0, 1.72, 0.78, 0.036]
            amp = [0.68, 0.34, 0.42, 0.40, 0.46, 0.35, 0.58, 0.016]

        positions: list[float] = []
        actions: list[float] = []
        for idx in range(n):
            w = 1.05 + idx * 0.21
            target = base[idx] + amp[idx] * math.sin(w * (t + 0.04))
            actual = base[idx] + amp[idx] * math.sin(w * t)
            if fault_active and idx == 3:
                # Inject realistic collision/lag spike on joint 4
                actual += 0.38 * math.sin(t * 28.0)
            actions.append(round(target, 5))
            positions.append(round(actual, 5))
        return positions, actions, fault_active

    async def handle_client(self, ws: ServerConnection) -> None:
        self._clients[ws] = {}
        try:
            await ws.send(
                json.dumps(
                    {
                        "op": "serverInfo",
                        "name": f"EpiScope ROS 2 Sim ({self.config.robot})",
                        "capabilities": [],
                        "supportedEncodings": ["cdr", "json"],
                        "metadata": {
                            "robot": self.config.robot,
                            "hz": str(self.config.hz),
                        },
                    }
                )
            )
            await ws.send(json.dumps({"op": "advertise", "channels": self.channels}))

            async for raw in ws:
                if not isinstance(raw, str):
                    continue
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                op = msg.get("op")
                if op == "subscribe":
                    for sub in msg.get("subscriptions", []):
                        self._clients[ws][int(sub["channelId"])] = int(sub["id"])
                elif op == "unsubscribe":
                    sub_ids = {int(s) for s in msg.get("subscriptionIds", [])}
                    self._clients[ws] = {
                        ch: sid for ch, sid in self._clients[ws].items() if sid not in sub_ids
                    }
        except websockets.ConnectionClosed:
            pass
        finally:
            self._clients.pop(ws, None)

    async def _broadcast(self, channel_id: int, ts_ns: int, payload: bytes) -> None:
        if not self._clients:
            return
        coros = []
        for ws, subs in list(self._clients.items()):
            sub_id = subs.get(channel_id)
            if sub_id is not None:
                coros.append(ws.send(pack_foxglove_message_data(sub_id, ts_ns, payload)))
        if coros:
            await asyncio.gather(*coros, return_exceptions=True)

    async def broadcast_loop(self, stop_event: asyncio.Event) -> None:
        interval = 1.0 / max(self.config.hz, 1.0)
        tick = 0
        was_fault = False
        while not stop_event.is_set():
            t0 = time.monotonic()
            t = t0 - self._start_mono
            ts_ns = time.time_ns()

            if self._clients:
                positions, actions, fault_active = self._compute_pose(t)
                # 1. /joint_states (ROS 2 CDR binary, 30 Hz)
                js_cdr = encode_ros2_joint_state(
                    stamp_sec=t,
                    names=self.joint_names,
                    positions=positions,
                    frame_id=f"{self.config.robot}_base_link",
                )
                await self._broadcast(1, ts_ns, js_cdr)

                # 2. /teleop/action_cmd (JSON, 30 Hz)
                act_json = json.dumps(
                    {"stamp": round(t, 4), "position": actions, "fault": fault_active}
                ).encode("utf-8")
                await self._broadcast(2, ts_ns, act_json)

                # 3 & 4. PointCloud2 + CompressedImage (ROS 2 CDR binary, ~10 Hz)
                if tick % 3 == 0:
                    xyz, rgb = build_live_pointcloud(t, fault_active)
                    pc_cdr = encode_ros2_pointcloud2(stamp_sec=t, xyz=xyz, rgb=rgb)
                    await self._broadcast(3, ts_ns, pc_cdr)

                    png_bytes = build_live_camera_png(t, positions, fault_active)
                    img_cdr = encode_ros2_compressed_image(
                        stamp_sec=t, img_bytes=png_bytes, fmt="png"
                    )
                    await self._broadcast(4, ts_ns, img_cdr)

                # 5. /rosout diagnostics on fault transition or every 3 seconds
                if fault_active and not was_fault:
                    log_json = json.dumps(
                        {
                            "level": "ERROR",
                            "name": "/safety_monitor",
                            "msg": (
                                f"检测到关节力矩/位置追踪尖峰（t={t:.2f}s，"
                                "已触发实时保护告警与点云标红）"
                            ),
                        },
                        ensure_ascii=False,
                    ).encode("utf-8")
                    await self._broadcast(5, ts_ns, log_json)
                elif tick % int(max(self.config.hz * 3, 1)) == 0:
                    log_json = json.dumps(
                        {
                            "level": "INFO",
                            "name": "/ros2_foxglove_bridge",
                            "msg": (
                                f"ROS 2 CDR 实时流正常 · {self.config.robot} "
                                f"{self.config.hz:.0f}Hz · 点云 1152 pts · PNG 240x150"
                            ),
                        },
                        ensure_ascii=False,
                    ).encode("utf-8")
                    await self._broadcast(5, ts_ns, log_json)
                was_fault = fault_active

            tick += 1
            elapsed = time.monotonic() - t0
            await asyncio.sleep(max(0.001, interval - elapsed))


async def run_server(config: SimConfig, stop_event: asyncio.Event | None = None) -> None:
    streamer = FoxgloveRobotStreamer(config)
    stop = stop_event or asyncio.Event()

    async with serve(
        streamer.handle_client,
        config.host,
        config.port,
        subprotocols=[Subprotocol("foxglove.websocket.v1")],
        max_size=16 * 1024 * 1024,
    ):
        print(
            f"[EpiScope ROS 2 Sim] foxglove.websocket.v1 listening on "
            f"ws://{config.host}:{config.port} (robot={config.robot}, {config.hz:.0f}Hz, "
            f"CDR JointState + PointCloud2 + CompressedImage)",
            flush=True,
        )
        loop_task = asyncio.create_task(streamer.broadcast_loop(stop))
        try:
            await stop.wait()
        finally:
            loop_task.cancel()
            await asyncio.gather(loop_task, return_exceptions=True)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="ros2_foxglove_sim",
        description="EpiScope 2.0 真机 ROS 2 Foxglove WebSocket (foxglove.websocket.v1) 实时推流模拟器",
    )
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认 127.0.0.1）")
    parser.add_argument("--port", type=int, default=8765, help="监听端口（默认 8765）")
    parser.add_argument(
        "--robot",
        choices=("franka", "aloha"),
        default="franka",
        help="模拟机型：franka (8-DoF) 或 aloha (14-DoF 双臂)",
    )
    parser.add_argument("--hz", type=float, default=30.0, help="关节推流频率 Hz（默认 30）")
    parser.add_argument(
        "--fault-every-sec",
        type=float,
        default=15.0,
        help="每 N 秒自动注入 1.5s 模拟异常告警（设为 0 禁用）",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    cfg = SimConfig(
        host=args.host,
        port=args.port,
        robot=args.robot,
        hz=args.hz,
        fault_every_sec=args.fault_every_sec,
    )

    async def _runner() -> None:
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stop.set)
            except NotImplementedError:
                pass
        await run_server(cfg, stop)

    asyncio.run(_runner())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
