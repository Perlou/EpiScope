# `episcope-sdk` — EpiScope 2.0 官方 Python SDK 与 CLI

> **版本**：v2.1.0 · **Python 要求**：`>= 3.10` · **零重依赖**：核心仅依赖 `httpx`
> **适用场景**：ALOHA `.hdf5` / ROS 2 `.mcap` / `.npz` 多格式转标准 Parquet、边缘真机数采端断点续传上传、PyTorch / LeRobot 不可变数据集加载、自然语言视觉搜帧。

---

## 1. 安装

### 1.1 本地源码可编辑安装（推荐研发与私有化环境）

```bash
# 基础安装（包含 Python SDK + episcope CLI）
pip install -e ./packages/episcope-sdk

# 如需在训练脚本中直接用 pyarrow / numpy 读取或转换 MCAP/NPZ，安装可选依赖：
pip install -e "./packages/episcope-sdk[parquet]"

# 如需直接转换 ALOHA / ACT `.hdf5` 录包，安装 hdf5 扩展：
pip install -e "./packages/episcope-sdk[hdf5]"
```

使用 `uv` 时：

```bash
uv pip install -e "./packages/episcope-sdk[parquet]"
```

安装完成后验证 CLI 是否就绪：

```bash
episcope --help
```

---

## 2. 鉴权配置（Scoped API Key 或账号登录）

生产环境与自动化流水线强烈推荐使用 **组织级 Scoped API Key**（在 EpiScope Web → **企业控制台 → API Keys** 创建，前缀为 `epi_live_...`），支持按需授予最小权限范围：

| Scope | 允许操作 |
| :--- | :--- |
| `read` | 查询版本列表、拉取不可变数据集、自然语言视觉搜帧 |
| `write` | 分片断点续传上传 Parquet、创建冻结数据集版本 |
| `admin` | 组织治理、成员与 SSO、计费与审计导出 |

通过环境变量配置后，CLI 与 SDK 均可免密调用：

```bash
export EPISCOPE_BASE_URL="http://127.0.0.1:8001"   # 生产请替换为 https://studio.episcope.corp
export EPISCOPE_API_KEY="epi_live_xxxxxxxxxxxxxxxx"
```

---

## 3. Python SDK 快速上手

### 3.1 初始化客户端

支持 **Scoped API Key（推荐）** 或 **邮箱密码登录** 两种方式，并实现上下文管理器协议自动释放连接池：

```python
import os
from episcope import EpiScopeClient

# 方式 A：使用 Scoped API Key（推荐用于边缘数采机台与训练集群）
with EpiScopeClient(
    base_url=os.environ.get("EPISCOPE_BASE_URL", "http://127.0.0.1:8001"),
    token=os.environ["EPISCOPE_API_KEY"],
) as client:
    versions = client.list_dataset_versions()
    print(f"当前组织共有 {len(versions)} 个不可变数据集版本")

# 方式 B：使用账号密码登录（适合交互式 Notebook 探索）
client = EpiScopeClient(
    "http://127.0.0.1:8001",
    email="algo@episcope.dev",
    password="EpiScope123!",
)
```

### 3.2 边缘机台分片断点续传 + SHA-256 秒传去重

`upload_episode_parquet` 会自动计算文件 SHA-256：若云端已存在相同内容则直接触发秒传去重；否则按 `chunk_size` 切片逐块上传，支持断网后自动跳过已上传分片，并在合并完成后轮询异步入湖流水线（自动完成元数据提取、物理规则预检与状态入库）。

```python
from episcope import EpiScopeClient

with EpiScopeClient("http://127.0.0.1:8001", token="epi_live_...") as client:
    job = client.upload_episode_parquet(
        "./recordings/franka_pick_place_042.parquet",
        episode_code="ep_franka_042",
        dataset_name="franka/pick-place-v2",
        robot_type="franka_panda",
        task_name="Franka 机械臂精准抓取积木",
        fps=30.0,
        chunk_size=2 * 1024 * 1024,  # 2 MiB 分片
        wait=True,                   # 等待异步 Worker 完成入湖解析
        timeout_sec=120.0,
    )
    print("入湖状态:", job["status"], "Episode ID:", job.get("episode_id"))
```

### 3.3 冻结不可变数据集版本并直连 PyTorch / LeRobot 训练

```python
import pyarrow.parquet as pq
from episcope import EpiScopeClient

with EpiScopeClient("http://127.0.0.1:8001", token="epi_live_...") as client:
    # 1. 将所有已通过 QA 审核（approved）的轨迹冻结为不可变版本
    snap = client.create_dataset_version(
        name="franka-pick-place",
        version_tag="v2.1.0",
        description="双臂与 Franka 清洗后训练集，已剔除所有夹爪空抓与碰撞异常",
        qa_status="approved",
        robot_type="franka_panda",
    )
    print(f"冻结成功: {snap.name}@{snap.version_tag} | SHA256={snap.manifest_sha256[:16]}")

    # 2. 在训练节点按 version_id 复现拉取完全一致的数据快照
    ds = client.load_dataset_version(snap.version_id)
    local_paths = ds.download_to_dir("./data/franka_v2_1_0")
    print(f"已下载 {len(local_paths)} 条 Parquet 轨迹（总帧数 {ds.total_frames}）")

    # 3. 直接用 PyArrow 零拷贝读取送入 DataLoader
    table = pq.read_table(local_paths[0])
    print("列名:", table.column_names, "行数:", table.num_rows)
```

> 若无需落盘，也可直接调用 `ds.download_parquet_bytes(item)` 获取内存字节流。

### 3.4 自然语言视觉语义搜帧

支持中英文混合查询（底层自动命中 PostgreSQL `pgvector` 64 维双语向量索引），快速定位“夹爪打滑”、“碰撞异常”、“双臂协同”等关键帧片段：

```python
with EpiScopeClient("http://127.0.0.1:8001", token="epi_live_...") as client:
    res = client.search_frames("机械臂夹爪闭合抓取积木瞬间", top_k=5)
    for hit in res.get("hits", []):
        print(
            f"[{hit['score']:.3f}] {hit['episode_code']} "
            f"@ {hit['timestamp_sec']:.2f}s — {hit.get('caption', '')}"
        )
```

---

## 4. `episcope` CLI 命令参考

全局选项（也可通过环境变量 `EPISCOPE_BASE_URL` / `EPISCOPE_API_KEY` 提供）：

```bash
episcope [--base-url URL] [--api-key KEY] <command> [options]
```

### 4.0 `episcope convert` — 多格式（`.mcap` / `.hdf5` / `.npz`）转标准 Parquet 并一键入湖

```bash
# 将 ROS 2 二进制 CDR .mcap 转为标准 LeRobot v2 Parquet
episcope convert ./recordings/franka_001.mcap --out ./out/franka_001.parquet

# 将 ALOHA .hdf5 转换并直接分片断点续传入湖（需安装 [hdf5]）
episcope convert ./aloha/episode_0.hdf5 --upload \
  --dataset aloha/bimanual-fold --robot aloha_bimanual --task "双臂折叠毛巾"
```

### 4.1 `episcope upload` — 上传轨迹并触发异步入湖

```bash
episcope upload ./recordings/ep_001.parquet \
  --episode-code ep_franka_001 \
  --dataset franka/pick-place \
  --task "桌面目标抓取" \
  --fps 30.0
```

### 4.2 `episcope versions` — 查看不可变数据集版本列表

```bash
episcope versions
```

### 4.3 `episcope pull` — 拉取指定版本全部 Parquet 到本地

```bash
episcope pull <VERSION_UUID> --out ./datasets/v2_1_0
# 输出示例：
# [episcope] 已拉取 12 条轨迹至 ./datasets/v2_1_0 (SHA256: 9a4f2c1e8b307d51)
```

### 4.4 `episcope search` — 命令行自然语言搜帧

```bash
episcope search "夹爪空抓或物体滑落" --top-k 5
```

---

## 5. SDK 核心 API 速查表

| 类 / 方法 | 说明 |
| :--- | :--- |
| `EpiScopeClient(base_url, *, token, email, password, timeout)` | 创建同步客户端（支持上下文管理器与自定义 `httpx.BaseTransport` 单元测试注入） |
| `client.login(email, password) -> str` | 使用邮箱与密码换取 JWT 访问令牌 |
| `client.upload_episode_parquet(path, *, episode_code, dataset_name, robot_type, task_name, fps, chunk_size, wait, poll_interval_sec, timeout_sec)` | SHA-256 秒传去重 + 分片断点续传 + 自动等待入湖完成 |
| `client.wait_for_ingest_job(job_id, *, poll_interval_sec, timeout_sec)` | 轮询指定入湖任务直至 `ready` 或 `failed` |
| `client.list_dataset_versions() -> list[dict]` | 列出当前组织所有不可变数据集版本 |
| `client.create_dataset_version(name, version_tag, *, description, qa_status, robot_type, episode_ids) -> DatasetSnapshot` | 冻结新版本并返回带 `manifest_sha256` 的快照对象 |
| `client.load_dataset_version(version_id) -> DatasetSnapshot` | 加载已有不可变数据集版本快照 |
| `client.search_frames(query, *, top_k, episode_id) -> dict` | 自然语言语义检索关键帧 |
| `DatasetSnapshot.download_parquet_bytes(item) -> bytes` | 下载单条轨迹 Parquet 原始字节流 |
| `DatasetSnapshot.download_to_dir(output_dir) -> list[Path]` | 批量拉取快照内全部轨迹 Parquet 至本地目录 |
