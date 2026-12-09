"""Idempotent seed script for EpiScope 1.0.

Creates:
- 3 RBAC demo users (admin / reviewer / algorithm)
- 8 LeRobot-compatible .parquet episodes + short-GOP faststart .mp4 videos (when ffmpeg is installed)
- Automatic precheck annotations, sample audit logs, and 5 initial agent_traces
"""

from __future__ import annotations

import asyncio
import math
import shutil
import subprocess
import sys
import tempfile
import uuid
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from sqlalchemy import select

# Ensure `app` package is importable when invoked as `python scripts/seed.py`
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import AsyncSessionLocal, engine
from app.core.security import hash_password
from app.core.storage import storage_client
from app.main import _ensure_additive_columns
from app.models import (
    AgentTrace,
    AuditLog,
    Base,
    ByocStorageConfig,
    DatasetVersion,
    Device,
    DeviceStatus,
    Episode,
    FrameEmbedding,
    Organization,
    OrganizationMember,
    PlanTier,
    Project,
    QAStatus,
    StorageProvider,
    TimelineEvent,
    TraceStatus,
    User,
    UserRole,
    VlmQaJob,
)
from app.schemas.pipeline import DatasetVersionCreate
from app.schemas.vision import VlmQaRunRequest
from app.services.byoc_service import encrypt_byoc_credentials
from app.services.dataset_service import create_dataset_version
from app.services.precheck_service import run_episode_precheck
from app.services.vision_service import index_episode_frames, run_vlm_qa_job

PANDA_JOINTS = [
    "panda_joint1",
    "panda_joint2",
    "panda_joint3",
    "panda_joint4",
    "panda_joint5",
    "panda_joint6",
    "panda_joint7",
    "panda_finger_joint1",
]

ALOHA_JOINTS = [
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

UR5E_JOINTS = [
    "shoulder_pan_joint",
    "shoulder_lift_joint",
    "elbow_joint",
    "wrist_1_joint",
    "wrist_2_joint",
    "wrist_3_joint",
    "gripper_joint",
]

SO100_JOINTS = [
    "shoulder_pan",
    "shoulder_lift",
    "elbow_flex",
    "wrist_flex",
    "wrist_roll",
    "gripper",
]

G1_JOINTS = [
    "waist_yaw_joint",
    "waist_roll_joint",
    "waist_pitch_joint",
    "left_shoulder_pitch_joint",
    "left_shoulder_roll_joint",
    "left_shoulder_yaw_joint",
    "left_elbow_joint",
    "left_wrist_roll_joint",
    "left_wrist_pitch_joint",
    "left_wrist_yaw_joint",
    "right_shoulder_pitch_joint",
    "right_shoulder_roll_joint",
    "right_shoulder_yaw_joint",
    "right_elbow_joint",
    "right_wrist_roll_joint",
    "right_wrist_pitch_joint",
    "right_wrist_yaw_joint",
]

ROBOT_PROFILE_MAP: dict[str, tuple[str, list[str], int]] = {
    "franka_panda": ("/robots/panda/panda_primitive.urdf", PANDA_JOINTS, 8),
    "aloha_bimanual": ("/robots/aloha/aloha_bimanual.urdf", ALOHA_JOINTS, 14),
    "ur5e": ("/robots/ur5e/ur5e_gripper.urdf", UR5E_JOINTS, 7),
    "so100": ("/robots/so100/so100_arm.urdf", SO100_JOINTS, 6),
    "unitree_g1": ("/robots/g1/unitree_g1_upper.urdf", G1_JOINTS, 17),
}

SEED_USERS = [
    ("admin@episcope.dev", "系统管理员", UserRole.ADMIN),
    ("reviewer@episcope.dev", "质检工程师", UserRole.REVIEWER),
    ("algo@episcope.dev", "算法研究员", UserRole.ALGORITHM),
]

SEED_EPISODES = [
    {
        "code": "EP-2026-0001",
        "dataset": "episcope/franka_pick_place_v2",
        "robot": "franka_panda",
        "task": "方块抓取与放置（含掉帧与关节速度突变）",
        "fps": 30.0,
        "duration": 18.0,
        "seed": 42,
        "anomalies": {"drop": True, "spike_joint": 2, "err_joint": 4},
        "status": QAStatus.PENDING,
    },
    {
        "code": "EP-2026-0002",
        "dataset": "episcope/franka_pick_place_v2",
        "robot": "franka_panda",
        "task": "双色积木堆叠（高质量基准样本）",
        "fps": 30.0,
        "duration": 15.0,
        "seed": 108,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    {
        "code": "EP-2026-0003",
        "dataset": "episcope/franka_peg_insertion",
        "robot": "franka_panda",
        "task": "高频精密轴孔装配（50Hz 传感器采样）",
        "fps": 50.0,
        "duration": 14.0,
        "seed": 203,
        "anomalies": {"drop": True, "spike_joint": 4, "err_joint": 1},
        "status": QAStatus.IN_REVIEW,
    },
    {
        "code": "EP-2026-0004",
        "dataset": "episcope/franka_drawer_open",
        "robot": "franka_panda",
        "task": "抽屉拉取与闭合（轻微跟踪滞后）",
        "fps": 30.0,
        "duration": 16.0,
        "seed": 314,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": 3},
        "status": QAStatus.IN_REVIEW,
    },
    {
        "code": "EP-2026-0005",
        "dataset": "episcope/franka_pick_place_v2",
        "robot": "franka_panda",
        "task": "桌面杯具扶正（严重掉帧驳回样本）",
        "fps": 30.0,
        "duration": 12.0,
        "seed": 505,
        "anomalies": {"drop": True, "spike_joint": 1, "err_joint": 5},
        "status": QAStatus.REJECTED,
    },
    {
        "code": "EP-2026-0006",
        "dataset": "episcope/franka_drawer_open",
        "robot": "franka_panda",
        "task": "抽屉拉取标准示范（已审核通过）",
        "fps": 30.0,
        "duration": 15.0,
        "seed": 612,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    {
        "code": "EP-2026-0007",
        "dataset": "lerobot/aloha_sim_insertion_human",
        "robot": "franka_panda",
        "task": "精细插销对齐（待检池）",
        "fps": 30.0,
        "duration": 16.0,
        "seed": 729,
        "anomalies": {"drop": True, "spike_joint": 2, "err_joint": None},
        "status": QAStatus.PENDING,
    },
    {
        "code": "EP-2026-0008",
        "dataset": "episcope/franka_peg_insertion",
        "robot": "franka_panda",
        "task": "柔顺力控装配基准（已审核通过）",
        "fps": 30.0,
        "duration": 14.0,
        "seed": 888,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    # --- ALOHA 14-DoF Bimanual Towel Folding Dataset ---
    {
        "code": "EP-2026-0009",
        "dataset": "aloha/bimanual_towel_fold",
        "robot": "aloha_bimanual",
        "task": "双臂协同折叠毛巾（高质量示范样本）",
        "fps": 30.0,
        "duration": 16.0,
        "seed": 1009,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
        "video": True,
    },
    {
        "code": "EP-2026-0010",
        "dataset": "aloha/bimanual_towel_fold",
        "robot": "aloha_bimanual",
        "task": "双臂折叠毛巾（右臂速度尖峰异常）",
        "fps": 30.0,
        "duration": 15.0,
        "seed": 1010,
        "anomalies": {"drop": False, "spike_joint": 9, "err_joint": None},
        "status": QAStatus.PENDING,
    },
    {
        "code": "EP-2026-0011",
        "dataset": "aloha/bimanual_towel_fold",
        "robot": "aloha_bimanual",
        "task": "双臂铺平与对折（左夹爪跟踪滞后）",
        "fps": 30.0,
        "duration": 18.0,
        "seed": 1011,
        "anomalies": {"drop": True, "spike_joint": None, "err_joint": 5},
        "status": QAStatus.IN_REVIEW,
    },
    {
        "code": "EP-2026-0012",
        "dataset": "aloha/bimanual_towel_fold",
        "robot": "aloha_bimanual",
        "task": "双臂叠衣收边（已通过训练基准）",
        "fps": 30.0,
        "duration": 14.0,
        "seed": 1012,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    # --- ALOHA 14-DoF Kitchen Pour & Place Dataset ---
    {
        "code": "EP-2026-0013",
        "dataset": "aloha/kitchen_pour_and_place",
        "robot": "aloha_bimanual",
        "task": "双臂持壶倒水与扶杯（高清双目基准）",
        "fps": 30.0,
        "duration": 15.0,
        "seed": 1013,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
        "video": True,
    },
    {
        "code": "EP-2026-0014",
        "dataset": "aloha/kitchen_pour_and_place",
        "robot": "aloha_bimanual",
        "task": "厨房递杯与托盘摆放（掉帧与右肘突变）",
        "fps": 30.0,
        "duration": 16.0,
        "seed": 1014,
        "anomalies": {"drop": True, "spike_joint": 8, "err_joint": 2},
        "status": QAStatus.REJECTED,
    },
    {
        "code": "EP-2026-0015",
        "dataset": "aloha/kitchen_pour_and_place",
        "robot": "aloha_bimanual",
        "task": "双臂开瓶盖与倒液（待复核）",
        "fps": 30.0,
        "duration": 17.0,
        "seed": 1015,
        "anomalies": {"drop": False, "spike_joint": 3, "err_joint": None},
        "status": QAStatus.PENDING,
    },
    {
        "code": "EP-2026-0016",
        "dataset": "aloha/kitchen_pour_and_place",
        "robot": "aloha_bimanual",
        "task": "桌面餐具收纳归位（已通过）",
        "fps": 30.0,
        "duration": 13.0,
        "seed": 1016,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    # --- Expanded Franka Industrial & Articulation Datasets ---
    {
        "code": "EP-2026-0017",
        "dataset": "episcope/franka_pick_place_v2",
        "robot": "franka_panda",
        "task": "多物体杂乱桌面分拣（已审核通过）",
        "fps": 30.0,
        "duration": 16.0,
        "seed": 1017,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
        "video": True,
    },
    {
        "code": "EP-2026-0018",
        "dataset": "episcope/franka_pick_place_v2",
        "robot": "franka_panda",
        "task": "彩色积木塔三层堆叠（待复核）",
        "fps": 30.0,
        "duration": 19.0,
        "seed": 1018,
        "anomalies": {"drop": True, "spike_joint": None, "err_joint": 3},
        "status": QAStatus.PENDING,
    },
    {
        "code": "EP-2026-0019",
        "dataset": "episcope/franka_peg_insertion",
        "robot": "franka_panda",
        "task": "USB-C 接口高频盲插（50Hz 已通过）",
        "fps": 50.0,
        "duration": 12.0,
        "seed": 1019,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    {
        "code": "EP-2026-0020",
        "dataset": "episcope/franka_peg_insertion",
        "robot": "franka_panda",
        "task": "工业接插件插拔（力控接触尖峰驳回）",
        "fps": 50.0,
        "duration": 13.0,
        "seed": 1020,
        "anomalies": {"drop": True, "spike_joint": 5, "err_joint": 2},
        "status": QAStatus.REJECTED,
    },
    {
        "code": "EP-2026-0021",
        "dataset": "episcope/franka_drawer_open",
        "robot": "franka_panda",
        "task": "三层柜中层抽屉拉取置物（复核中）",
        "fps": 30.0,
        "duration": 15.0,
        "seed": 1021,
        "anomalies": {"drop": False, "spike_joint": 2, "err_joint": None},
        "status": QAStatus.IN_REVIEW,
    },
    {
        "code": "EP-2026-0022",
        "dataset": "episcope/franka_drawer_open",
        "robot": "franka_panda",
        "task": "微波炉门拉手开启与关闭（已通过）",
        "fps": 30.0,
        "duration": 14.0,
        "seed": 1022,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    {
        "code": "EP-2026-0023",
        "dataset": "lerobot/aloha_sim_insertion_human",
        "robot": "aloha_bimanual",
        "task": "双臂精密插销对接（人类遥操作基准）",
        "fps": 50.0,
        "duration": 12.0,
        "seed": 1023,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
    },
    {
        "code": "EP-2026-0024",
        "dataset": "lerobot/aloha_sim_insertion_human",
        "robot": "aloha_bimanual",
        "task": "双臂协同穿线对齐（待复核池）",
        "fps": 50.0,
        "duration": 14.0,
        "seed": 1024,
        "anomalies": {"drop": True, "spike_joint": 10, "err_joint": None},
        "status": QAStatus.PENDING,
    },
    # --- UR5e 工业 6-DoF 机械臂 + 并行夹爪 ---
    {
        "code": "EP-2026-0025",
        "dataset": "ur5e/industrial_bin_pick",
        "robot": "ur5e",
        "task": "UR5e 工业料箱无序分拣与码垛（6-DoF + 夹爪）",
        "fps": 30.0,
        "duration": 16.0,
        "seed": 1025,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
        "video": True,
    },
    {
        "code": "EP-2026-0026",
        "dataset": "ur5e/industrial_bin_pick",
        "robot": "ur5e",
        "task": "UR5e 汽车线束插接（腕部速度突变待复核）",
        "fps": 30.0,
        "duration": 14.0,
        "seed": 1026,
        "anomalies": {"drop": False, "spike_joint": 3, "err_joint": 2},
        "status": QAStatus.PENDING,
    },
    # --- LeRobot SO-100 开源桌面 6-DoF 机械臂 ---
    {
        "code": "EP-2026-0027",
        "dataset": "so100/desktop_lego_sort",
        "robot": "so100",
        "task": "SO-100 开源桌面臂积木颜色分类（6-DoF 遥操）",
        "fps": 30.0,
        "duration": 15.0,
        "seed": 1027,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
        "video": True,
    },
    {
        "code": "EP-2026-0028",
        "dataset": "so100/desktop_lego_sort",
        "robot": "so100",
        "task": "SO-100 桌面笔筒归位（轻微舵机跟踪滞后）",
        "fps": 30.0,
        "duration": 13.0,
        "seed": 1028,
        "anomalies": {"drop": True, "spike_joint": None, "err_joint": 2},
        "status": QAStatus.IN_REVIEW,
    },
    # --- Unitree G1 17-DoF 人形双臂+腰部躯干 ---
    {
        "code": "EP-2026-0029",
        "dataset": "unitree_g1/humanoid_box_handover",
        "robot": "unitree_g1",
        "task": "Unitree G1 人形双臂协同搬运与转向递送（17-DoF）",
        "fps": 50.0,
        "duration": 16.0,
        "seed": 1029,
        "anomalies": {"drop": False, "spike_joint": None, "err_joint": None},
        "status": QAStatus.APPROVED,
        "video": True,
    },
    {
        "code": "EP-2026-0030",
        "dataset": "unitree_g1/humanoid_box_handover",
        "robot": "unitree_g1",
        "task": "Unitree G1 货架高位抓取（左肘速度突变待复核）",
        "fps": 50.0,
        "duration": 14.0,
        "seed": 1030,
        "anomalies": {"drop": True, "spike_joint": 6, "err_joint": 13},
        "status": QAStatus.PENDING,
    },
]


def build_lerobot_parquet_bytes(
    *,
    fps: float,
    duration_sec: float,
    seed: int,
    anomalies: dict,
    dof: int = 8,
) -> bytes:
    rng = np.random.default_rng(seed)
    base_dt = 1.0 / fps
    raw_frames = int(round(duration_sec * fps))

    drop_set: set[int] = set()
    if anomalies.get("drop"):
        c1 = int(4.2 * fps)
        drop_set.update({c1, c1 + 1})
        if duration_sec >= 15.0:
            c2 = int(11.4 * fps)
            drop_set.update({c2, c2 + 1})

    kept = [i for i in range(raw_frames) if i not in drop_set]
    n = len(kept)

    if dof == 17:
        # Unitree G1 upper body: 3 waist + 7 left arm + 7 right arm
        base_pose = np.array(
            [
                0.0, 0.0, 0.06,
                -0.35, 0.22, 0.05, 0.65, 0.0, 0.15, 0.0,
                -0.35, -0.22, -0.05, 0.65, 0.0, 0.15, 0.0,
            ],
            dtype=np.float32,
        )
        amp = np.array(
            [
                0.28, 0.06, 0.08,
                0.42, 0.18, 0.22, 0.36, 0.25, 0.20, 0.18,
                0.42, 0.18, 0.22, 0.36, 0.25, 0.20, 0.18,
            ],
            dtype=np.float32,
        )
        freq = np.array(
            [
                0.15, 0.18, 0.14,
                0.24, 0.21, 0.27, 0.29, 0.31, 0.26, 0.22,
                0.24, 0.21, 0.27, 0.29, 0.31, 0.26, 0.22,
            ],
            dtype=np.float32,
        )
        phase = np.array(
            [
                0.0, 0.4, 0.8,
                0.0, 0.5, 1.1, 0.7, 1.3, 0.9, 1.5,
                1.0, 1.5, 2.1, 1.7, 2.3, 1.9, 2.5,
            ],
            dtype=np.float32,
        )
        gripper_indices: set[int] = set()
    elif dof == 14:
        base_pose = np.array(
            [0.0, -0.35, 0.82, 0.0, 0.42, 0.0, 0.035] * 2, dtype=np.float32
        )
        amp = np.array([0.48, 0.30, 0.34, 0.36, 0.32, 0.42, 0.015] * 2, dtype=np.float32)
        freq = np.array([0.21, 0.28, 0.25, 0.31, 0.27, 0.33, 0.17] * 2, dtype=np.float32)
        phase = np.array(
            [0.0, 0.5, 1.0, 0.3, 0.8, 1.4, 0.0, 1.2, 0.8, 1.5, 0.7, 1.1, 1.8, 0.4],
            dtype=np.float32,
        )
        gripper_indices = {6, 13}
    elif dof == 7:
        # UR5e 6-DoF + gripper
        base_pose = np.array([0.0, 0.45, 0.95, -0.55, 0.25, 0.0, 0.024], dtype=np.float32)
        amp = np.array([0.62, 0.34, 0.42, 0.38, 0.44, 0.55, 0.016], dtype=np.float32)
        freq = np.array([0.20, 0.27, 0.24, 0.31, 0.28, 0.34, 0.17], dtype=np.float32)
        phase = np.array([0.0, 0.6, 1.1, 0.4, 1.2, 0.8, 0.0], dtype=np.float32)
        gripper_indices = {6}
    elif dof == 6:
        # SO-100 6-DoF desktop arm
        base_pose = np.array([0.0, 0.35, 0.55, 0.32, 0.0, 0.25], dtype=np.float32)
        amp = np.array([0.58, 0.32, 0.40, 0.35, 0.52, 0.35], dtype=np.float32)
        freq = np.array([0.23, 0.29, 0.26, 0.32, 0.35, 0.19], dtype=np.float32)
        phase = np.array([0.0, 0.5, 1.2, 0.8, 1.5, 0.2], dtype=np.float32)
        gripper_indices = set()
    else:
        base_pose = np.array([0.0, -0.45, 0.0, -2.15, 0.0, 1.72, 0.78, 0.036], dtype=np.float32)
        amp = np.array([0.65, 0.40, 0.34, 0.44, 0.50, 0.36, 0.62, 0.018], dtype=np.float32)
        freq = np.array([0.22, 0.31, 0.27, 0.25, 0.35, 0.29, 0.33, 0.18], dtype=np.float32)
        phase = np.array([0.0, 0.6, 1.2, 0.3, 0.9, 1.7, 0.4, 0.0], dtype=np.float32)
        gripper_indices = {7}

    timestamps = np.zeros(n, dtype=np.float64)
    frame_indices = np.array(kept, dtype=np.int32)
    obs_rows: list[list[float]] = []
    act_rows: list[list[float]] = []

    spike_j = anomalies.get("spike_joint")
    err_j = anomalies.get("err_joint")

    for idx, raw_i in enumerate(kept):
        jitter = 0.0 if idx == 0 else float((rng.random() - 0.5) * 0.0014)
        t = max(0.0 if idx == 0 else timestamps[idx - 1] + 0.004, raw_i * base_dt + jitter)
        timestamps[idx] = t

        obs = np.zeros(dof, dtype=np.float32)
        act = np.zeros(dof, dtype=np.float32)
        for j in range(dof):
            w = 2.0 * math.pi * float(freq[j])
            if j in gripper_indices:
                cyc = (t % 9.0) / 9.0
                act[j] = 0.006 if 0.32 < cyc < 0.72 else 0.038
                lag_cyc = (max(t - 0.05, 0.0) % 9.0) / 9.0
                obs[j] = 0.007 if 0.32 < lag_cyc < 0.72 else 0.037
                continue

            t_lead = t + 0.032
            a_val = float(
                base_pose[j]
                + amp[j] * math.sin(w * t_lead + phase[j])
                + 0.11 * amp[j] * math.cos(2 * w * t_lead)
            )
            o_val = float(
                base_pose[j]
                + amp[j] * math.sin(w * t + phase[j])
                + 0.11 * amp[j] * math.cos(2 * w * t)
                + (rng.random() - 0.5) * 0.007
            )

            if spike_j is not None and j == spike_j and abs(t - 8.6) < 0.055:
                o_val += 0.25 if t >= 8.6 else -0.25
            if err_j is not None and j == err_j and 10.2 <= t <= 11.8:
                o_val -= 0.37

            act[j] = a_val
            obs[j] = o_val

        obs_rows.append(obs.tolist())
        act_rows.append(act.tolist())

    table = pa.table(
        {
            "timestamp": pa.array(timestamps, type=pa.float64()),
            "frame_index": pa.array(frame_indices, type=pa.int32()),
            "observation.state": pa.array(obs_rows, type=pa.list_(pa.float32())),
            "action": pa.array(act_rows, type=pa.list_(pa.float32())),
        }
    )
    buf = BytesIO()
    pq.write_table(table, buf, compression="snappy")
    return buf.getvalue()


def generate_short_gop_mp4_bytes(
    *,
    duration_sec: float,
    fps: float,
    camera_name: str,
    episode_code: str,
) -> bytes | None:
    """
    Generates a genuine H.264 MP4 with short GOP (keyint=15) and faststart moov atom
    for instant <16ms HTTP 206 Range scrubbing in browsers.
    """
    if shutil.which("ffmpeg") is None:
        return None

    bg = "0x111520" if camera_name == "top" else "0x151220"
    src = f"testsrc2=size=320x180:rate={int(fps)}:duration={duration_sec:.2f}"
    # Clean lightweight filter compatible with standard ffmpeg builds
    vf = f"eq=brightness=-0.18:saturation=0.75,drawbox=x=0:y=0:w=320:h=22:color={bg}@0.82:t=fill"

    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=True) as tmp:
        cmd = [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            src,
            "-vf",
            vf,
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            "-g",
            "15",
            "-keyint_min",
            "15",
            "-sc_threshold",
            "0",
            "-movflags",
            "+faststart",
            "-metadata",
            f"title={episode_code}_{camera_name}",
            tmp.name,
        ]
        try:
            subprocess.run(cmd, check=True, timeout=25)
            return Path(tmp.name).read_bytes()
        except Exception:
            return None


async def seed_all() -> None:
    storage_client.ensure_bucket()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(_ensure_additive_columns)

    async with AsyncSessionLocal() as db:
        # 1. Seed 3 RBAC demo users
        users_by_role: dict[UserRole, User] = {}
        for email, username, role in SEED_USERS:
            res = await db.execute(select(User).where(User.email == email))
            user = res.scalar_one_or_none()
            if user is None:
                user = User(
                    email=email,
                    username=username,
                    hashed_password=hash_password("EpiScope123!"),
                    role=role,
                    is_active=True,
                )
                db.add(user)
                await db.flush()
            users_by_role[role] = user

        admin_user = users_by_role[UserRole.ADMIN]
        reviewer_user = users_by_role[UserRole.REVIEWER]

        # 2. Seed Episodes + Parquet + Short-GOP MP4s (generate videos for first 2 episodes for fast boot)
        seeded_episodes: list[Episode] = []
        for idx, spec in enumerate(SEED_EPISODES):
            res = await db.execute(
                select(Episode).where(Episode.episode_code == spec["code"])
            )
            ep = res.scalar_one_or_none()
            if ep is not None:
                seeded_episodes.append(ep)
                continue

            robot_key = str(spec["robot"]).lower()
            urdf_key, joint_names, robot_dof = ROBOT_PROFILE_MAP.get(
                robot_key, ("/robots/panda/panda_primitive.urdf", PANDA_JOINTS, 8)
            )
            parquet_key = f"episodes/{spec['code']}/episode.parquet"
            pq_bytes = build_lerobot_parquet_bytes(
                fps=spec["fps"],
                duration_sec=spec["duration"],
                seed=spec["seed"],
                anomalies=spec["anomalies"],
                dof=robot_dof,
            )
            storage_client.put_bytes(parquet_key, pq_bytes, content_type="application/octet-stream")

            video_keys: dict[str, str] = {}
            if idx < 2 or spec.get("video"):
                for cam in ("top", "wrist"):
                    mp4_bytes = generate_short_gop_mp4_bytes(
                        duration_sec=spec["duration"],
                        fps=min(spec["fps"], 30.0),
                        camera_name=cam,
                        episode_code=spec["code"],
                    )
                    if mp4_bytes:
                        vkey = f"episodes/{spec['code']}/{cam}.mp4"
                        storage_client.put_bytes(vkey, mp4_bytes, content_type="video/mp4")
                        video_keys[cam] = vkey

            ep = Episode(
                episode_code=spec["code"],
                dataset_name=spec["dataset"],
                robot_type=spec["robot"],
                task_name=spec["task"],
                fps=spec["fps"],
                num_frames=0,
                duration_sec=spec["duration"],
                parquet_key=parquet_key,
                video_keys=video_keys,
                urdf_key=urdf_key,
                joint_names=joint_names,
                qa_status=spec["status"],
                assigned_reviewer_id=(
                    reviewer_user.id if spec["status"] != QAStatus.PENDING else None
                ),
                metadata_json={
                    "collector": f"{robot_key}_rig_01",
                    "seed_version": "2.2",
                },
            )
            db.add(ep)
            await db.flush()
            await run_episode_precheck(db, ep)

            # Initial ingest audit log
            db.add(
                AuditLog(
                    episode_id=ep.id,
                    actor_id=admin_user.id,
                    actor_role=admin_user.role,
                    action="episode_ingest",
                    from_status=None,
                    to_status=QAStatus.PENDING,
                    reason="系统初始化入库并完成自动预检",
                    payload_json={"parquet_key": parquet_key},
                )
            )
            if spec["status"] != QAStatus.PENDING:
                db.add(
                    AuditLog(
                        episode_id=ep.id,
                        actor_id=reviewer_user.id,
                        actor_role=reviewer_user.role,
                        action="status_transition",
                        from_status=QAStatus.PENDING,
                        to_status=spec["status"],
                        reason=(
                            "自动预检与人工抽检一致，符合训练入库标准"
                            if spec["status"] == QAStatus.APPROVED
                            else "检测到明显掉帧及跟踪偏移，驳回重新采集"
                            if spec["status"] == QAStatus.REJECTED
                            else "认领进入人工复核阶段"
                        ),
                        payload_json=(
                            {"rejection_tags": ["frame_drop", "tracking_drift"]}
                            if spec["status"] == QAStatus.REJECTED
                            else {}
                        ),
                    )
                )
            seeded_episodes.append(ep)

        # 3. Seed 5 sample Agent Traces so Observability dashboard is immediately rich
        existing_traces = (await db.execute(select(AgentTrace))).scalars().all()
        if not existing_traces and seeded_episodes:
            ep0 = seeded_episodes[0]
            sample_traces = [
                AgentTrace(
                    session_id=str(uuid.uuid4()),
                    user_id=reviewer_user.id,
                    episode_id=ep0.id,
                    user_prompt="帮我检索当前掉帧最严重的 3 条待质检 Episode",
                    assistant_reply="已为您检索到 3 条高风险待质检轨迹，其中 EP-2026-0001 存在 2 处掉帧与速度突变告警。",
                    provider="deepseek",
                    model_name="deepseek-chat",
                    tool_calls=[
                        {
                            "name": "query_episodes",
                            "args": {"filter": {"qa_status": "pending", "has_anomalies": True, "limit": 3}},
                            "result_summary": "命中 2 条待质检异常轨迹",
                            "latency_ms": 22,
                            "ok": True,
                        }
                    ],
                    client_actions=[],
                    total_latency_ms=1180,
                    llm_latency_ms=1158,
                    tool_latency_ms=22,
                    prompt_tokens=412,
                    completion_tokens=164,
                    total_tokens=576,
                    status=TraceStatus.SUCCESS,
                    feedback_score=1,
                    feedback_comment="检索准确快速",
                ),
                AgentTrace(
                    session_id=str(uuid.uuid4()),
                    user_id=reviewer_user.id,
                    episode_id=ep0.id,
                    user_prompt="分析当前 Episode 最严重的关节突变并帮我跳到那一帧",
                    assistant_reply="已分析 EP-2026-0001 预检报告，发现 panda_joint3 在 8.60s 处出现显著速度突变，已为您暂停并跳转至该异常帧。",
                    provider="deepseek",
                    model_name="deepseek-chat",
                    tool_calls=[
                        {
                            "name": "analyze_episode_qa",
                            "args": {"episode_id": ep0.episode_code},
                            "result_summary": "检出掉帧与 panda_joint3 速度突变",
                            "latency_ms": 18,
                            "ok": True,
                        },
                        {
                            "name": "seek_viewport",
                            "args": {"timestamp": 8.6, "highlight_joint": "panda_joint3"},
                            "result_summary": "已下发前端视口跳转指令",
                            "latency_ms": 4,
                            "ok": True,
                        },
                    ],
                    client_actions=[
                        {
                            "action": "seek_viewport",
                            "payload": {
                                "episode_id": ep0.id,
                                "timestamp": 8.6,
                                "highlight_joint": "panda_joint3",
                                "pause": True,
                            },
                        }
                    ],
                    total_latency_ms=1540,
                    llm_latency_ms=1518,
                    tool_latency_ms=22,
                    prompt_tokens=628,
                    completion_tokens=205,
                    total_tokens=833,
                    status=TraceStatus.SUCCESS,
                    feedback_score=1,
                ),
                AgentTrace(
                    session_id=str(uuid.uuid4()),
                    user_id=admin_user.id,
                    episode_id=ep0.id,
                    user_prompt="分析当前轨迹的跟踪误差分布",
                    assistant_reply="当前处于离线规则降级模式：EP-2026-0001 全局跟踪 RMSE 为 0.04 rad，panda_joint5 在 10.2s–11.8s 误差偏高。",
                    provider="fallback_rule",
                    model_name="deterministic-rule-v1",
                    tool_calls=[
                        {
                            "name": "analyze_episode_qa",
                            "args": {"episode_id": ep0.episode_code},
                            "result_summary": "规则引擎完成预检指标聚合",
                            "latency_ms": 11,
                            "ok": True,
                        }
                    ],
                    client_actions=[],
                    total_latency_ms=34,
                    llm_latency_ms=0,
                    tool_latency_ms=11,
                    prompt_tokens=0,
                    completion_tokens=0,
                    total_tokens=0,
                    status=TraceStatus.FALLBACK,
                    feedback_score=1,
                ),
            ]
            db.add_all(sample_traces)

        # 4. Seed sample TimelineEvents on EP-2026-0001 and 1 frozen DatasetVersion
        if seeded_episodes:
            ep0 = seeded_episodes[0]
            existing_events = (
                await db.execute(select(TimelineEvent).where(TimelineEvent.episode_id == ep0.id))
            ).scalars().all()
            if not existing_events:
                db.add_all(
                    [
                        TimelineEvent(
                            episode_id=ep0.id,
                            author_id=reviewer_user.id,
                            label="接近目标 (reach)",
                            start_time_sec=0.5,
                            end_time_sec=4.0,
                            color="#38bdf8",
                            note="机械臂从初始位姿平滑移动至目标方块上方",
                        ),
                        TimelineEvent(
                            episode_id=ep0.id,
                            author_id=reviewer_user.id,
                            label="抓取方块 (grasp)",
                            start_time_sec=4.5,
                            end_time_sec=9.2,
                            color="#a78bfa",
                            note="夹爪闭合抓取并抬升，期间 8.53s 出现 J3 速度尖峰",
                        ),
                        TimelineEvent(
                            episode_id=ep0.id,
                            author_id=reviewer_user.id,
                            label="放置归位 (place)",
                            start_time_sec=10.0,
                            end_time_sec=16.5,
                            color="#34d399",
                            note="末端移动至放置区并张开夹爪",
                        ),
                    ]
                )

            existing_vers = (await db.execute(select(DatasetVersion))).scalars().all()
            if not existing_vers:
                await create_dataset_version(
                    db,
                    DatasetVersionCreate(
                        name="franka-pick-place",
                        version_tag="v1.0-clean",
                        description="首批人工审核通过的 Franka Panda 高质量训练基线版本",
                        qa_status=QAStatus.APPROVED,
                    ),
                    admin_user,
                )

        # 5. Seed Enterprise Tenant: Default Organization, Members, Projects & Devices
        org = (
            await db.execute(select(Organization).where(Organization.slug == "acme-robotics"))
        ).scalar_one_or_none()
        if org is None:
            org = Organization(
                name="Acme Robotics Inc.",
                slug="acme-robotics",
                plan_tier=PlanTier.TEAM,
                seat_limit=50,
                storage_gb_limit=1024.0,
                ai_quota_monthly=5000,
            )
            db.add(org)
            await db.flush()

        for role, user in users_by_role.items():
            mem = (
                await db.execute(
                    select(OrganizationMember).where(
                        OrganizationMember.org_id == org.id,
                        OrganizationMember.user_id == user.id,
                    )
                )
            ).scalar_one_or_none()
            if mem is None:
                db.add(
                    OrganizationMember(
                        org_id=org.id,
                        user_id=user.id,
                        org_role="owner" if role == UserRole.ADMIN else role.value,
                    )
                )

        seed_projects = [
            (
                "franka-pick-line",
                "Franka 桌面抓取产线",
                "主产线遥操作与模仿学习抓取数据收集项目（30Hz/50Hz 多视角）",
                "franka_panda",
            ),
            (
                "aloha-bimanual",
                "ALOHA 双臂精细装配",
                "双臂精细插销、抽屉拉取与柔顺装配研究项目",
                "aloha_bimanual",
            ),
        ]
        proj_by_slug: dict[str, Project] = {}
        for slug, name, desc, robot_type in seed_projects:
            proj = (
                await db.execute(
                    select(Project).where(Project.org_id == org.id, Project.slug == slug)
                )
            ).scalar_one_or_none()
            if proj is None:
                proj = Project(
                    org_id=org.id,
                    name=name,
                    slug=slug,
                    description=desc,
                    default_robot_type=robot_type,
                )
                db.add(proj)
                await db.flush()
            proj_by_slug[slug] = proj

        seed_devices = [
            (
                "PANDA-RIG-01",
                "产线 1 号 Franka 遥操台",
                "franka_panda",
                "v2.4.1",
                DeviceStatus.ONLINE,
                "franka-pick-line",
            ),
            (
                "PANDA-RIG-02",
                "产线 2 号 Franka 遥操台",
                "franka_panda",
                "v2.4.1",
                DeviceStatus.ONLINE,
                "franka-pick-line",
            ),
            (
                "ALOHA-RIG-03",
                "实验室 ALOHA 双臂采集台",
                "aloha_bimanual",
                "v1.9.0",
                DeviceStatus.IDLE,
                "aloha-bimanual",
            ),
        ]
        now_utc = datetime.now(UTC)
        for sn, name, model, fw, st, pslug in seed_devices:
            dev = (
                await db.execute(
                    select(Device).where(Device.org_id == org.id, Device.serial_number == sn)
                )
            ).scalar_one_or_none()
            if dev is None:
                db.add(
                    Device(
                        org_id=org.id,
                        project_id=proj_by_slug[pslug].id,
                        serial_number=sn,
                        name=name,
                        robot_model=model,
                        firmware_version=fw,
                        status=st,
                        last_seen_at=now_utc,
                    )
                )

        # 6. Seed M4: BYOC Storage Bucket, VLM QA Job & Semantic Frame Embeddings
        existing_byoc = (
            await db.execute(select(ByocStorageConfig).where(ByocStorageConfig.org_id == org.id))
        ).scalars().all()
        if not existing_byoc:
            db.add(
                ByocStorageConfig(
                    org_id=org.id,
                    name="阿里云 OSS 华东1 具身私有数据湖",
                    provider=StorageProvider.ALIYUN_OSS,
                    bucket_name="acme-robotics-embodied-lake",
                    region="cn-hangzhou",
                    endpoint_url="https://oss-cn-hangzhou-internal.aliyuncs.com",
                    path_prefix="episcope/prod/",
                    access_key_masked="LTAI••••9K3P",
                    secret_fingerprint="seed_oss_sha256_fp",
                    encrypted_credentials=encrypt_byoc_credentials(
                        "LTAI5tDemoAccessKey9K3P", "DemoSecretKeyForSigV4TestingOnly123"
                    ),
                    is_active=True,
                    last_tested_at=now_utc,
                    last_test_status="healthy",
                    last_test_message="内网 VPC 直连校验通过（支持 HTTP 206 Range 与 Multipart 分片直传）",
                )
            )

        for ep in seeded_episodes:
            if ep.org_id is None:
                ep.org_id = org.id

        await db.commit()

        if seeded_episodes:
            existing_vlm = (await db.execute(select(VlmQaJob))).scalars().all()
            if not existing_vlm:
                await run_vlm_qa_job(
                    db,
                    seeded_episodes[0],
                    admin_user,
                    VlmQaRunRequest(sample_fps=1.0, auto_create_annotations=False),
                )
            for ep in seeded_episodes:
                has_emb = (
                    await db.execute(
                        select(FrameEmbedding.id).where(FrameEmbedding.episode_id == ep.id).limit(1)
                    )
                ).scalar_one_or_none()
                if has_emb is None:
                    await index_episode_frames(db, ep)

            aloha_ver = (
                await db.execute(
                    select(DatasetVersion).where(
                        DatasetVersion.name == "aloha-bimanual-clean",
                        DatasetVersion.version_tag == "v1.0.0",
                    )
                )
            ).scalar_one_or_none()
            if aloha_ver is None:
                await create_dataset_version(
                    db,
                    DatasetVersionCreate(
                        name="aloha-bimanual-clean",
                        version_tag="v1.0.0",
                        description="ALOHA 14-DoF 双臂协同（折叠毛巾 + 厨房倒水 + 精密插销）高质量审核通过子集",
                        qa_status=QAStatus.APPROVED,
                        robot_type="aloha_bimanual",
                    ),
                    admin_user,
                )

        print(
            f"[seed] 完成！已就绪 {len(SEED_USERS)} 个 RBAC 账号、{len(seeded_episodes)} 条 Episode（存储模式: {storage_client.backend}）。"
        )


if __name__ == "__main__":
    asyncio.run(seed_all())
