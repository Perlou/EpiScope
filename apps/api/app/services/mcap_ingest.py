"""Server-side ROS 2 / Foxglove `.mcap` binary decoder & LeRobot v2 Parquet normalizer.

Enables direct cloud ingestion of `.mcap` files uploaded via multipart upload or recorded live
from Foxglove WebSocket (`foxglove.websocket.v1`) in the browser Studio.
"""

from __future__ import annotations

import json
import struct
import zlib
from dataclasses import dataclass
from io import BytesIO

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

MCAP_MAGIC = b"\x89MCAP0\r\n"


@dataclass(slots=True)
class McapConversionOutput:
    parquet_bytes: bytes
    num_frames: int
    fps: float
    dof: int
    joint_names: list[str]
    topics: list[str]


def _decode_cdr_joint_state(data: bytes) -> tuple[float, list[str], list[float]]:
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
        v = struct.unpack_from(f"{endian}i", data, off)[0]
        off += 4
        return int(v)

    def read_u32() -> int:
        nonlocal off
        align(4)
        v = struct.unpack_from(f"{endian}I", data, off)[0]
        off += 4
        return int(v)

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
    return sec + nsec / 1e9, names, [float(x) for x in positions]


def _iter_mcap_records(buf: bytes) -> list[tuple[int, bytes]]:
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

        if opcode == 0x06:  # Chunk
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
                raise ValueError(f"暂不支持 MCAP Chunk 压缩格式: {compression}")
        else:
            records.append((opcode, body))
    return records


def convert_mcap_bytes_to_parquet(
    raw_bytes: bytes, *, fps_hint: float | None = None
) -> McapConversionOutput:
    """Converts binary `.mcap` bytes (ROS 2 CDR or JSON JointState) into LeRobot v2 Parquet bytes."""
    if not raw_bytes.startswith(MCAP_MAGIC):
        raise ValueError("非法 MCAP 文件头（未匹配 MCAP0 魔数）")

    schemas: dict[int, str] = {}
    channels: dict[int, tuple[str, str, str]] = {}
    state_frames: list[tuple[float, list[float]]] = []
    action_frames: list[tuple[float, list[float]]] = []
    joint_names: list[str] = []

    def _read_str(b: bytes, off: int) -> tuple[str, int]:
        slen = struct.unpack_from("<I", b, off)[0]
        off += 4
        return b[off : off + slen].decode("utf-8", errors="replace"), off + slen

    for opcode, body in _iter_mcap_records(raw_bytes):
        if opcode == 0x03:
            sid = struct.unpack_from("<H", body, 0)[0]
            name, _ = _read_str(body, 2)
            schemas[sid] = name
        elif opcode == 0x04:
            ch_id, sid = struct.unpack_from("<HH", body, 0)
            topic, off = _read_str(body, 4)
            enc, _ = _read_str(body, off)
            channels[ch_id] = (topic, enc, schemas.get(sid, ""))
        elif opcode == 0x05:
            ch_id, _seq, log_ns, _pub_ns = struct.unpack_from("<HIQQ", body, 0)
            payload = body[22:]
            meta = channels.get(ch_id)
            if not meta:
                continue
            topic, enc, schema = meta
            ts = log_ns / 1e9
            lower = f"{topic} {schema}".lower()
            if enc == "cdr" and "joint" in lower:
                try:
                    stamp, names, pos = _decode_cdr_joint_state(payload)
                except Exception:
                    continue
                if names and not joint_names:
                    joint_names = names
                if pos:
                    state_frames.append((stamp if stamp > 0 else ts, pos))
            elif enc == "json":
                try:
                    obj = json.loads(payload.decode("utf-8"))
                except Exception:
                    continue
                vec = obj.get("position") or obj.get("state") or obj.get("action")
                if isinstance(vec, list) and vec:
                    floats = [float(x) for x in vec]
                    if "action" in lower or "command" in lower:
                        action_frames.append((ts, floats))
                    else:
                        if isinstance(obj.get("name"), list) and not joint_names:
                            joint_names = [str(n) for n in obj["name"]]
                        state_frames.append((ts, floats))

    if not state_frames:
        raise ValueError("MCAP 中未解析到有效的 JointState 帧（需包含 ROS 2 CDR 或 JSON 关节状态）")

    state_frames.sort(key=lambda item: item[0])
    t0 = state_frames[0][0]
    rel_ts = [round(float(t - t0), 6) for t, _ in state_frames]
    obs_states = [v for _, v in state_frames]
    n = len(obs_states)
    dof = len(obs_states[0])

    if action_frames:
        action_frames.sort(key=lambda item: item[0])
        act_ts = [t for t, _ in action_frames]
        actions: list[list[float]] = []
        idx = 0
        for t, _ in state_frames:
            while idx + 1 < len(act_ts) and abs(act_ts[idx + 1] - t) <= abs(act_ts[idx] - t):
                idx += 1
            actions.append(action_frames[idx][1])
    else:
        actions = obs_states[1:] + [obs_states[-1]]

    duration = float(rel_ts[-1] - rel_ts[0]) if n > 1 else 0.0
    if duration > 1e-6 and n > 1:
        fps = round((n - 1) / duration, 2)
    else:
        fps = float(fps_hint or 30.0)

    table = pa.table(
        {
            "timestamp": pa.array(np.asarray(rel_ts, dtype=np.float32), type=pa.float32()),
            "frame_index": pa.array(np.arange(n, dtype=np.int64), type=pa.int64()),
            "episode_index": pa.array(np.zeros(n, dtype=np.int64), type=pa.int64()),
            "observation.state": pa.array(obs_states, type=pa.list_(pa.float32())),
            "action": pa.array(actions, type=pa.list_(pa.float32())),
        }
    )
    buf = BytesIO()
    pq.write_table(table, buf, compression="snappy")
    names = joint_names if joint_names else [f"joint_{i}" for i in range(dof)]
    topics = sorted({t for t, _, _ in channels.values()})
    return McapConversionOutput(
        parquet_bytes=buf.getvalue(),
        num_frames=n,
        fps=fps,
        dof=dof,
        joint_names=names,
        topics=topics,
    )
