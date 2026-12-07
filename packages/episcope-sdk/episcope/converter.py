"""EpiScope 2.1 Embodied AI multi-format converter (.mcap / .hdf5 / .npz -> LeRobot v2 Parquet).

Converts real-world robot teleoperation recordings into canonical EpiScope / LeRobot v2
columnar Parquet (`timestamp`, `frame_index`, `episode_index`, `observation.state`, `action`):
  - ROS 2 `.mcap` (pure Python binary MCAP v0 parser + OMG CDR_LE JointState & JSON support)
  - ALOHA / ACT `.hdf5` / `.h5` (via optional `h5py`: `/observations/qpos`, `/action`)
  - NumPy `.npz` lab dumps (`qpos`/`observation.state` + `action`)
"""

from __future__ import annotations

import hashlib
import json
import struct
import zlib
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

MCAP_MAGIC = b"\x89MCAP0\r\n"


@dataclass(slots=True)
class ConversionResult:
    source_path: str
    output_path: str
    source_format: str
    num_frames: int
    dof: int
    fps: float
    duration_sec: float
    sha256: str
    joint_names: list[str]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _require_pyarrow_numpy() -> tuple[Any, Any, Any]:
    try:
        import numpy as np
        import pyarrow as pa
        import pyarrow.parquet as pq
    except ImportError as exc:
        raise RuntimeError(
            "转换 Parquet 需要安装可选依赖：pip install 'episcope-sdk[parquet]'"
        ) from exc
    return np, pa, pq


def _decode_cdr_joint_state(data: bytes) -> tuple[float, list[str], list[float]]:
    """Decodes ROS 2 OMG CDR_LE `sensor_msgs/msg/JointState` -> (stamp_sec, names, positions)."""
    if len(data) < 4:
        raise ValueError("CDR payload too short")
    endian = "<" if data[1] in (0x01, 0x03) else ">"
    off = 4

    def align(n: int) -> None:
        nonlocal off
        rem = (off - 4) % n
        if rem:
            off += n - rem

    def read_i32() -> int:
        nonlocal off
        align(4)
        val = struct.unpack_from(f"{endian}i", data, off)[0]
        off += 4
        return int(val)

    def read_u32() -> int:
        nonlocal off
        align(4)
        val = struct.unpack_from(f"{endian}I", data, off)[0]
        off += 4
        return int(val)

    def read_str() -> str:
        nonlocal off
        slen = read_u32()
        if slen == 0:
            return ""
        raw = data[off : off + slen]
        off += slen
        if raw.endswith(b"\x00"):
            raw = raw[:-1]
        return raw.decode("utf-8", errors="replace")

    sec = read_i32()
    nsec = read_u32()
    _frame_id = read_str()

    name_count = read_u32()
    names = [read_str() for _ in range(name_count)]

    pos_count = read_u32()
    if pos_count > 0:
        align(8)
        positions = list(struct.unpack_from(f"{endian}{pos_count}d", data, off))
        off += pos_count * 8
    else:
        positions = []

    return sec + nsec / 1e9, names, [float(v) for v in positions]


def _iter_mcap_records(buf: bytes) -> list[tuple[int, bytes]]:
    """Iterates MCAP v0 records (expanding uncompressed and zlib-compressed Chunks)."""
    records: list[tuple[int, bytes]] = []
    pos = 0
    total = len(buf)
    while pos + 9 <= total:
        if buf[pos : pos + 8] == MCAP_MAGIC:
            pos += 8
            continue
        opcode = buf[pos]
        rec_len = struct.unpack_from("<Q", buf, pos + 1)[0]
        pos += 9
        if pos + rec_len > total:
            break
        body = buf[pos : pos + rec_len]
        pos += rec_len

        if opcode == 0x06:  # Chunk record
            # message_start_time(8), message_end_time(8), uncompressed_size(8), crc(4),
            # compression(str: u32 len + bytes), records(u64 len + bytes)
            c_off = 28
            comp_len = struct.unpack_from("<I", body, c_off)[0]
            c_off += 4
            compression = body[c_off : c_off + comp_len].decode("ascii", errors="ignore")
            c_off += comp_len
            data_len = struct.unpack_from("<Q", body, c_off)[0]
            c_off += 8
            chunk_data = body[c_off : c_off + data_len]
            if compression in ("", "none"):
                records.extend(_iter_mcap_records(chunk_data))
            elif compression == "zlib":
                records.extend(_iter_mcap_records(zlib.decompress(chunk_data)))
            else:
                raise RuntimeError(f"暂不支持 MCAP Chunk 压缩格式: {compression}")
        else:
            records.append((opcode, body))
    return records


def write_lerobot_parquet(
    output_path: str | Path,
    *,
    timestamps: list[float],
    obs_states: list[list[float]],
    actions: list[list[float]],
    source_path: str | Path,
    source_format: str,
    joint_names: list[str] | None = None,
    episode_index: int = 0,
    fps_override: float | None = None,
) -> ConversionResult:
    """Writes canonical EpiScope / LeRobot v2 Parquet and computes SHA-256 & stats."""
    np, pa, pq = _require_pyarrow_numpy()
    n = len(obs_states)
    if n == 0:
        raise ValueError("源文件中未提取到任何有效的关节轨迹帧")
    dof = len(obs_states[0])
    if len(actions) != n:
        actions = [list(row) for row in obs_states]

    t0 = timestamps[0] if timestamps else 0.0
    rel_ts = [round(float(t - t0), 6) for t in timestamps]
    if len(rel_ts) != n:
        dt = 1.0 / (fps_override or 30.0)
        rel_ts = [round(i * dt, 6) for i in range(n)]

    duration = float(rel_ts[-1] - rel_ts[0]) if n > 1 else 0.0
    if fps_override and fps_override > 0:
        fps = float(fps_override)
    elif duration > 1e-6 and n > 1:
        fps = round((n - 1) / duration, 2)
    else:
        fps = 30.0

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    table = pa.table(
        {
            "timestamp": pa.array(np.asarray(rel_ts, dtype=np.float32), type=pa.float32()),
            "frame_index": pa.array(np.arange(n, dtype=np.int64), type=pa.int64()),
            "episode_index": pa.array(
                np.full(n, episode_index, dtype=np.int64), type=pa.int64()
            ),
            "observation.state": pa.array(obs_states, type=pa.list_(pa.float32())),
            "action": pa.array(actions, type=pa.list_(pa.float32())),
        }
    )
    pq.write_table(table, out, compression="snappy")
    sha256 = hashlib.sha256(out.read_bytes()).hexdigest()

    names = joint_names if joint_names else [f"joint_{i}" for i in range(dof)]
    return ConversionResult(
        source_path=str(source_path),
        output_path=str(out),
        source_format=source_format,
        num_frames=n,
        dof=dof,
        fps=fps,
        duration_sec=round(duration, 4),
        sha256=sha256,
        joint_names=names,
    )


def convert_mcap_to_parquet(
    mcap_path: str | Path,
    output_path: str | Path,
    *,
    fps: float | None = None,
    episode_index: int = 0,
) -> ConversionResult:
    """Converts a ROS 2 / Foxglove `.mcap` recording (CDR or JSON) to LeRobot v2 Parquet."""
    raw = Path(mcap_path).read_bytes()
    if not raw.startswith(MCAP_MAGIC):
        raise ValueError(f"非法 MCAP 文件魔数: {mcap_path}")

    schemas: dict[int, str] = {}
    channels: dict[int, tuple[str, str, str]] = {}  # id -> (topic, encoding, schema_name)
    state_frames: list[tuple[float, list[float]]] = []
    action_frames: list[tuple[float, list[float]]] = []
    joint_names: list[str] = []

    def _read_mcap_str(b: bytes, off: int) -> tuple[str, int]:
        slen = struct.unpack_from("<I", b, off)[0]
        off += 4
        return b[off : off + slen].decode("utf-8", errors="replace"), off + slen

    for opcode, body in _iter_mcap_records(raw):
        if opcode == 0x03:  # Schema
            schema_id = struct.unpack_from("<H", body, 0)[0]
            name, _ = _read_mcap_str(body, 2)
            schemas[schema_id] = name
        elif opcode == 0x04:  # Channel
            ch_id, schema_id = struct.unpack_from("<HH", body, 0)
            topic, off = _read_mcap_str(body, 4)
            encoding, _ = _read_mcap_str(body, off)
            channels[ch_id] = (topic, encoding, schemas.get(schema_id, ""))
        elif opcode == 0x05:  # Message
            ch_id, _seq, log_time_ns, _pub_time_ns = struct.unpack_from("<HIQQ", body, 0)
            payload = body[22:]
            meta = channels.get(ch_id)
            if not meta:
                continue
            topic, encoding, schema_name = meta
            ts = log_time_ns / 1e9
            lower_meta = f"{topic} {schema_name}".lower()

            if encoding == "cdr" and "joint" in lower_meta:
                stamp, names, pos = _decode_cdr_joint_state(payload)
                if names and not joint_names:
                    joint_names = names
                if pos:
                    state_frames.append((stamp if stamp > 0 else ts, pos))
            elif encoding == "json":
                try:
                    obj = json.loads(payload.decode("utf-8"))
                except Exception:
                    continue
                vec = obj.get("position") or obj.get("state") or obj.get("action")
                if isinstance(vec, list) and vec:
                    floats = [float(x) for x in vec]
                    if "action" in lower_meta or "command" in lower_meta:
                        action_frames.append((ts, floats))
                    else:
                        if isinstance(obj.get("name"), list) and not joint_names:
                            joint_names = [str(n) for n in obj["name"]]
                        state_frames.append((ts, floats))

    if not state_frames:
        raise ValueError("MCAP 文件中未找到可解析的 JointState 帧（支持 CDR 或 JSON）")

    state_frames.sort(key=lambda x: x[0])
    timestamps = [t for t, _ in state_frames]
    obs_states = [v for _, v in state_frames]

    if action_frames:
        action_frames.sort(key=lambda x: x[0])
        act_ts = [t for t, _ in action_frames]
        actions: list[list[float]] = []
        a_idx = 0
        for t in timestamps:
            while a_idx + 1 < len(act_ts) and abs(act_ts[a_idx + 1] - t) <= abs(act_ts[a_idx] - t):
                a_idx += 1
            actions.append(action_frames[a_idx][1])
    else:
        # Use 1-step lookahead next state as action target if no dedicated action topic exists
        actions = obs_states[1:] + [obs_states[-1]]

    return write_lerobot_parquet(
        output_path,
        timestamps=timestamps,
        obs_states=obs_states,
        actions=actions,
        source_path=mcap_path,
        source_format="mcap",
        joint_names=joint_names,
        episode_index=episode_index,
        fps_override=fps,
    )


def convert_hdf5_to_parquet(
    hdf5_path: str | Path,
    output_path: str | Path,
    *,
    fps: float = 30.0,
    episode_index: int = 0,
    state_key: str = "observations/qpos",
    action_key: str = "action",
) -> ConversionResult:
    """Converts an ALOHA / ACT `.hdf5` recording to canonical LeRobot v2 Parquet."""
    try:
        import h5py
    except ImportError as exc:
        raise RuntimeError(
            "转换 HDF5 需要安装可选依赖：pip install 'episcope-sdk[hdf5]'"
        ) from exc

    with h5py.File(str(hdf5_path), "r") as f:
        if state_key not in f:
            raise KeyError(f"HDF5 缺少状态数据集路径 '{state_key}'")
        qpos = f[state_key][:]
        act = f[action_key][:] if action_key in f else qpos
        raw_fps = float(f.attrs.get("fps", fps))
        if "timestamps" in f:
            timestamps = [float(x) for x in f["timestamps"][:]]
        else:
            timestamps = [round(i / max(raw_fps, 1.0), 6) for i in range(len(qpos))]

    return write_lerobot_parquet(
        output_path,
        timestamps=timestamps,
        obs_states=[[float(v) for v in row] for row in qpos],
        actions=[[float(v) for v in row] for row in act],
        source_path=hdf5_path,
        source_format="hdf5",
        episode_index=episode_index,
        fps_override=raw_fps,
    )


def convert_npz_to_parquet(
    npz_path: str | Path,
    output_path: str | Path,
    *,
    fps: float = 30.0,
    episode_index: int = 0,
) -> ConversionResult:
    """Converts a NumPy `.npz` trajectory dump (`qpos`/`observation.state` + `action`) to Parquet."""
    np, _, _ = _require_pyarrow_numpy()
    with np.load(str(npz_path), allow_pickle=False) as data:
        state_arr = None
        for k in ("observation.state", "qpos", "state", "joints"):
            if k in data:
                state_arr = data[k]
                break
        if state_arr is None:
            raise KeyError("NPZ 缺少关节状态数组（需包含 observation.state / qpos / state / joints）")
        action_arr = data["action"] if "action" in data else state_arr
        if "timestamp" in data:
            timestamps = [float(x) for x in data["timestamp"]]
        else:
            timestamps = [round(i / max(fps, 1.0), 6) for i in range(len(state_arr))]

    return write_lerobot_parquet(
        output_path,
        timestamps=timestamps,
        obs_states=[[float(v) for v in row] for row in state_arr],
        actions=[[float(v) for v in row] for row in action_arr],
        source_path=npz_path,
        source_format="npz",
        episode_index=episode_index,
        fps_override=fps,
    )


def convert_to_parquet(
    input_path: str | Path,
    output_path: str | Path | None = None,
    *,
    fps: float | None = None,
    episode_index: int = 0,
) -> ConversionResult:
    """Auto-detects `.mcap`, `.hdf5`/`.h5`, or `.npz` and converts to LeRobot v2 Parquet."""
    src = Path(input_path)
    out = Path(output_path) if output_path else src.with_suffix(".parquet")
    suffix = src.suffix.lower()

    if suffix == ".mcap":
        return convert_mcap_to_parquet(src, out, fps=fps, episode_index=episode_index)
    if suffix in (".hdf5", ".h5"):
        return convert_hdf5_to_parquet(
            src, out, fps=fps or 30.0, episode_index=episode_index
        )
    if suffix == ".npz":
        return convert_npz_to_parquet(
            src, out, fps=fps or 30.0, episode_index=episode_index
        )
    raise ValueError(f"暂不支持的源格式 '{suffix}'（支持 .mcap / .hdf5 / .h5 / .npz）")
