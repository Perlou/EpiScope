from __future__ import annotations

import struct

import numpy as np

from scripts import ros2_foxglove_sim as sim


def test_ros2_cdr_encoders_and_png_renderer() -> None:
    # 1. JointState CDR_LE encapsulation + alignment
    js_bytes = sim.encode_ros2_joint_state(
        stamp_sec=12.5,
        names=sim.FRANKA_JOINT_NAMES,
        positions=[0.1, -0.2, 0.3, -2.1, 0.0, 1.7, 0.8, 0.03],
    )
    assert js_bytes[:4] == b"\x00\x01\x00\x00"
    sec, nsec = struct.unpack_from("<iI", js_bytes, 4)
    assert sec == 12
    assert abs(nsec - 500_000_000) < 10

    # 2. PointCloud2 dynamic workbench + cube + halo
    xyz, rgb = sim.build_live_pointcloud(t=2.5, fault_active=False)
    assert xyz.shape == (1152, 3)
    assert rgb.shape == (1152, 3)
    pc_bytes = sim.encode_ros2_pointcloud2(stamp_sec=2.5, xyz=xyz, rgb=rgb)
    assert pc_bytes[:4] == b"\x00\x01\x00\x00"
    assert len(pc_bytes) > 1152 * 16

    # 3. Live RGB camera PNG & CompressedImage CDR
    png = sim.build_live_camera_png(t=2.5, joints=[0.2, -0.4], fault_active=True)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    img_cdr = sim.encode_ros2_compressed_image(stamp_sec=2.5, img_bytes=png, fmt="png")
    assert img_cdr[:4] == b"\x00\x01\x00\x00"
    assert b"png\x00" in img_cdr

    # 4. Foxglove binary framing opcode 0x01
    frame = sim.pack_foxglove_message_data(sub_id=7, timestamp_ns=123456789, payload=js_bytes)
    op, sub_id, ts_ns = struct.unpack_from("<BIQ", frame, 0)
    assert op == 0x01
    assert sub_id == 7
    assert ts_ns == 123456789
    assert frame[13:] == js_bytes


def test_foxglove_robot_streamer_franka_and_aloha_fault_injection() -> None:
    franka = sim.FoxgloveRobotStreamer(sim.SimConfig(robot="franka", fault_every_sec=10.0))
    pos_ok, act_ok, fault_ok = franka._compute_pose(2.0)
    assert len(pos_ok) == 8
    assert len(act_ok) == 8
    assert fault_ok is False

    pos_bad, _, fault_bad = franka._compute_pose(9.2)
    assert fault_bad is True
    assert len(pos_bad) == 8

    aloha = sim.FoxgloveRobotStreamer(sim.SimConfig(robot="aloha", fault_every_sec=0.0))
    pos_a, act_a, fault_a = aloha._compute_pose(1.5)
    assert len(pos_a) == 14
    assert len(act_a) == 14
    assert fault_a is False
    assert np.all(np.isfinite(pos_a))
