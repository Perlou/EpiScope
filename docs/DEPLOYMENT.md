# EpiScope 2.0 生产与私有化部署运维手册

> **版本**：v2.0 (Production-Ready RC)
> **适用对象**：DevOps / SRE / 私有化交付工程师 / 具身智能数采基础设施团队
> **关联文档**：[README.md](../README.md) · [ARCHITECTURE_PLAN.md](../ARCHITECTURE_PLAN.md) · [DESIGN.md](./DESIGN.md) · [ENTERPRISE_ROADMAP.md](./ENTERPRISE_ROADMAP.md)

---

## 1. 部署拓扑与资源规划

EpiScope 2.0 采用 **无状态 Web/API + 独立异步 Worker + PostgreSQL (`pgvector`) + Redis + 对象存储（MinIO / BYOC S3 / 阿里云 OSS）** 架构，支持公有云 SaaS 集群与政企/头部具身公司 **完全断网（Air-Gapped）私有化机房** 部署。

### 1.1 推荐硬件规格

| 部署规模 | 适用场景 | API 副本 | Worker 副本 | PostgreSQL (`pgvector`) | Redis | 存储后端 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **轻量评估 / PoC** | 单机 Docker Compose，10 人以内 | 1× (2C 4G) | 1× (2C 4G) | 2C 4G + 100GB SSD | 1C 1G | 内置 MinIO |
| **标准数采团队 (Team)** | 50 席位，日入湖 1,000+ 条轨迹 | 2× (4C 8G) | 2× (4C 8G) | 4C 16G + 500GB NVMe | 2C 4G | 阿里云 OSS / AWS S3 (BYOC) |
| **企业私有化 (Enterprise)** | 500 席位，K8s HPA 弹性伸缩 | 3–10× (4C 8G) | 4–16× (4C 8G) | 8C 32G 主从高可用 | 哨兵 / 集群 | 内网对象存储 / Ceph RGW |

> **关键依赖提示**：`api` 与 `worker` 镜像均内置 `ffmpeg`，用于 **5×4 时间轴雪碧图生成** 与 **VLM 2×2 拼图质检抽帧**；建议为 Worker 节点预留充足的临时磁盘空间（`/tmp` 至少 20 GB）。

---

## 2. 环境变量清单与安全基线

复制根目录 [`.env.example`](../.env.example) 为 `.env`，并在生产环境务必替换所有默认密钥：

| 变量名 | 必填 | 说明与生产安全要求 |
| :--- | :--- | :--- |
| `DATABASE_URL` | ✅ | 异步 PostgreSQL 连接串：`postgresql+asyncpg://user:pass@host:5432/episcope` |
| `REDIS_URL` | ✅ | Redis 地址：`redis://:password@host:6379/0` |
| `JWT_SECRET_KEY` | ✅ | 至少 32 字节强随机密钥（如 `openssl rand -hex 32`），同时派生 BYOC Fernet 凭证加密密钥 |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` | 可选 | JWT 过期时间（默认 `720` 分钟，高敏环境建议设为 `120`） |
| `STORAGE_BACKEND` | ✅ | 生产必须设为 `s3`（兼容 MinIO / AWS S3 / 阿里云 OSS / Ceph） |
| `MINIO_INTERNAL_ENDPOINT` | ✅ | 容器内网访问对象存储地址（如 `http://minio:9000`） |
| `MINIO_PUBLIC_ENDPOINT` | ✅ | 浏览器与边缘 SDK 可达的外部域名（如 `https://s3.episcope.corp`），避免 SigV4 签名 Host 漂移 |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | ✅ | 主存储桶访问凭证 |
| `MINIO_BUCKET` | ✅ | 主存储桶名称（默认 `episcope-data`） |
| `CORS_ORIGINS` | ✅ | 允许的前端来源列表，逗号分隔（如 `https://studio.episcope.corp`） |
| `LICENSE_ED25519_PUBLIC_KEY_B64` | 私有化必填 | **32 字节 Ed25519 公钥（URL-safe Base64 无填充）**，私有化环境仅注入公钥，绝不存放私钥 |
| `LICENSE_ED25519_PRIVATE_KEY_B64` | 仅签发端 | 仅在厂商离线签发机上使用，**严禁配置在客户集群或公开仓库中** |
| `STRIPE_WEBHOOK_SECRET` | SaaS 必填 | Stripe 控制台生成的 Webhook Signing Secret (`whsec_...`)，用于 HMAC-SHA256 验签 |
| `LLM_PROVIDER` / `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 可选 | OpenAI 兼容模型（支持 DeepSeek / Gemini / 内网 vLLM）；留空时自动降级至确定性规则引擎 |
| `LLM_TIMEOUT_SECONDS` | 可选 | 单次 LLM 请求超时秒数（默认 `15`） |
| `VITE_API_BASE_URL` | 前端构建 | 前端指向的后端 API 根地址（同域反代时留空或设为 `/`） |

---

## 3. 方式一：Docker Compose 生产部署

仓库内置完整的 [`infra/docker-compose.yml`](../infra/docker-compose.yml)，包含 7 个协同服务：`postgres` (`pgvector/pgvector:pg16`)、`redis`、`minio`、`minio-init`、`api`、`worker`、`web`。

### 3.1 启动步骤

```bash
# 1. 一键生成强随机生产环境文件（自动生成 64 位 JWT 密钥 + 独立导出的 Ed25519 密钥对）
bash infra/scripts/init-prod-env.sh --domain studio.episcope.corp --out .env.prod
# 按需补充 .env.prod 中的 LLM_API_KEY 与真实 STRIPE_WEBHOOK_SECRET

# 2. 构建并后台拉起全栈服务（自动包含独立 worker 进程）
docker compose -f infra/docker-compose.yml --env-file .env.prod up -d --build

# 3. 执行 Alembic 全量数据库迁移（0001 → 0004，自动为 Postgres 启用 pgvector 扩展与 HNSW 索引）
docker compose -f infra/docker-compose.yml exec api \
  python -m alembic upgrade head

# 4. 运行全链路生产上线冒烟验收（健康、Prometheus、登录、HTTP 206 Range、5×4 雪碧图、计费与搜帧）
python3 apps/api/scripts/smoke_test.py --base-url http://127.0.0.1:8000 --web-url http://127.0.0.1:3000
```

### 3.2 Nginx / TLS 反向代理关键配置

仓库已内置开箱即用的生产 HTTPS 反向代理模板：[`infra/nginx/nginx.prod.tls.conf`](../infra/nginx/nginx.prod.tls.conf)（含 TLS 1.2/1.3、HSTS、301 跳转与安全头）。若自行编写 Nginx / ALB 配置，必须注意 **3 条硬性配置**（否则会导致 SSE 流式对话缓冲卡死、大 Parquet 上传 413 报错、MP4 拖拽 Seek 失效）：

```nginx
server {
    listen 443 ssl http2;
    server_name studio.episcope.corp;

    # 1. 放开大文件分片上传限制
    client_max_body_size 0;

    # 前端静态资源
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    # 2. EpiCopilot SSE 流式响应：必须关闭缓冲并调高读取超时
    location = /api/v1/agent/chat {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding on;
        proxy_read_timeout 300s;
    }

    # 3. 常规 API 与 MP4/Parquet Range 206 流媒体透传
    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Range $http_range;
        proxy_set_header If-Range $http_if_range;
        proxy_force_ranges on;
    }

    # 4. 仅限内网 Prometheus 采集 /metrics，禁止公网访问
    location /metrics {
        allow 10.0.0.0/8;
        allow 172.16.0.0/12;
        allow 127.0.0.1;
        deny all;
        proxy_pass http://127.0.0.1:8000/metrics;
    }
}
```

---

## 4. 方式二：Kubernetes Helm Chart 私有化部署

仓库提供开箱即用的生产级 Helm Chart：[`infra/helm/episcope/`](../infra/helm/episcope/)。

### 4.1 Chart 结构清单

```text
infra/helm/episcope/
├── Chart.yaml
├── values.yaml                        # 镜像、副本、BYOC、Ingress、License 默认参数
└── templates/
    ├── deployment.yaml                # API 无状态工作负载（含 /api/v1/health 探针与 Prometheus 注解）
    ├── web-deployment.yaml            # 前端静态 Nginx 负载
    ├── worker-deployment.yaml         # 独立异步 Worker（python -m app.worker，负责入湖/雪碧图/视觉检索）
    ├── service.yaml                   # ClusterIP Service（api:8000 / web:80）
    ├── ingress.yaml                   # Nginx Ingress（默认 proxy-buffering: "off" & proxy-body-size: "0"）
    └── hpa.yaml                       # HorizontalPodAutoscaler（API 2–10 副本 / Worker 1–8 副本）
```

### 4.2 安装与升级命令

```bash
# 1. 创建命名空间与密钥 Secret（切勿把明文密码写入 values.yaml）
kubectl create namespace episcope

kubectl -n episcope create secret generic episcope-secrets \
  --from-literal=DATABASE_URL="postgresql+asyncpg://episcope:<STRONG_PASS>@episcope-pg:5432/episcope" \
  --from-literal=REDIS_URL="redis://episcope-redis:6379/0" \
  --from-literal=JWT_SECRET_KEY="$(openssl rand -hex 32)" \
  --from-literal=LICENSE_ED25519_PUBLIC_KEY_B64="<32字节公钥Base64URL>" \
  --from-literal=STRIPE_WEBHOOK_SECRET="<可选_whsec_...>"

# 2. 准备自定义 values-prod.yaml 覆盖内网镜像仓库与域名
cat <<'EOF' > values-prod.yaml
replicaCount:
  api: 3
  web: 2
image:
  api:
    repository: harbor.internal.corp/episcope/episcope-api
    tag: "2.0.0"
  web:
    repository: harbor.internal.corp/episcope/episcope-web
    tag: "2.0.0"
enterprise:
  licenseKey: "EPILIC2.<payload>.<ed25519_sig>"
  byoc:
    enabled: true
    provider: "aliyun_oss"
    bucket: "corp-embodied-lake"
    region: "cn-hangzhou"
    endpoint: "https://oss-cn-hangzhou-internal.aliyuncs.com"
ingress:
  enabled: true
  className: nginx
  hosts:
    - host: episcope.internal.corp
      paths:
        - path: /
          pathType: Prefix
EOF

# 3. 部署或滚动升级
helm upgrade --install episcope ./infra/helm/episcope \
  -n episcope \
  -f values-prod.yaml

# 4. 执行数据库迁移（首次部署或升级后）
kubectl -n episcope exec deploy/episcope-api -- python -m alembic upgrade head
```

### 4.3 断网（Air-Gapped）环境镜像导出与导入

```bash
# 在有网构建机导出镜像包
docker save \
  registry.episcope.dev/episcope-api:2.0.0 \
  registry.episcope.dev/episcope-web:2.0.0 \
  pgvector/pgvector:pg16 \
  redis:7-alpine \
  minio/minio:latest \
  -o episcope-2.0-airgapped-images.tar

# 拷贝至内网跳板机后导入并推送至企业私有 Harbor
docker load -i episcope-2.0-airgapped-images.tar
```

---

## 5. Ed25519 非对称离线 License 密钥生成与签发

EpiScope 2.0 私有化授权采用 **Ed25519 非对称椭圆曲线数字签名**（格式：`EPILIC2.<payload_b64url>.<sig_b64url>`），实现 **“签发私钥绝对离线、客户机房仅持公钥验签、零外网回调”**。

### 5.1 厂商端生成一次性密钥对（离线安全机执行）

仓库内置专用命令行工具 [`apps/api/scripts/license_cli.py`](../apps/api/scripts/license_cli.py)（也可执行 `make license-keygen`）：

```bash
cd apps/api && .venv/bin/python scripts/license_cli.py keygen --out-dir /secure/offline-keys
```

### 5.2 厂商端离线签发与验签客户 License

```bash
# 使用离线私钥签发
LICENSE_ED25519_PRIVATE_KEY_B64="<厂商离线私钥>" \
  .venv/bin/python scripts/license_cli.py sign \
    --org-name "智元/星海具身研发中心" \
    --max-seats 200 \
    --storage-gb 50000 \
    --valid-days 365

# 仅使用公钥离线复核令牌（与客户机房验签逻辑一致）
LICENSE_ED25519_PUBLIC_KEY_B64="<32字节公钥>" \
  .venv/bin/python scripts/license_cli.py verify "EPILIC2.<payload>.<ed25519_sig>"
```

### 5.3 客户机房激活与验签

1. 运维在客户 K8s Secret / `.env` 中**仅配置** `LICENSE_ED25519_PUBLIC_KEY_B64`。
2. 管理员登录 EpiScope Web → **企业控制台 (`EnterpriseConsoleModal`)** → **离线 License** 标签页，粘贴 `EPILIC2....` 令牌点击验证并激活（或调用 `POST /api/v1/enterprise/license/verify`）。
3. 任意篡改载荷字段（如扩容 `max_seats` 或延长 `expires_at`）都会立即触发 Ed25519 验签拒绝。

---

## 6. BYOC 客户自有对象存储（AWS S3 / 阿里云 OSS）接入

EpiScope 支持 **BYOC（Bring Your Own Cloud）** 挂载客户自有存储桶：
- 客户输入的 `AccessKey` / `SecretKey` 在入库前通过 **Fernet 对称加密** 持久化至 `byoc_buckets.secret_key_encrypted`，所有 API 响应仅返回掩码（如 `AKIA****7890`）。
- 前端播放视频与读取 Parquet 时，后端 `POST /api/v1/byoc/buckets/{bucket_id}/presign` 实时解密凭证并通过 `boto3` 生成短时效 **AWS SigV4 预签名 URL**，数据流量直接从客户存储桶直达浏览器，不经过 EpiScope API 中转。

### 6.1 推荐最小权限 IAM Policy（AWS S3 示例）

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "EpiScopeByocBucketAccess",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:AbortMultipartUpload",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::corp-embodied-lake",
        "arn:aws:s3:::corp-embodied-lake/*"
      ]
    }
  ]
}
```

### 6.2 存储桶 CORS 配置要求

为允许 EpiScope Web 的 `hyparquet`（HTTP Range 读取）与 `<video>` 直接请求预签名 URL，必须在目标桶配置如下 CORS 规则：
- **AllowedOrigins**: `["https://studio.episcope.corp"]`
- **AllowedMethods**: `["GET", "HEAD", "PUT"]`
- **AllowedHeaders**: `["*"]`
- **ExposeHeaders**: `["ETag", "Content-Range", "Accept-Ranges", "Content-Length"]`

---

## 7. 企业 OIDC SSO 与 Stripe 商业闭环配置

### 7.1 企业 OIDC SSO（飞书 / 钉钉 / Okta / GitHub）

1. 在企业身份提供商（IdP）中创建 OIDC 应用，配置回调 URI（Redirect URI）：
   ```text
   https://studio.episcope.corp/api/v1/auth/sso/callback
   ```
2. 组织管理员在 **企业控制台 → 成员与 SSO** 中录入 `issuer_url`、`client_id`、`client_secret`（服务端 Fernet 加密存储）与邮箱域名映射，或调用 `PUT /api/v1/enterprise/sso`。
3. 成员访问登录弹窗点击企业 SSO，经 `GET /api/v1/auth/sso/authorize?org_slug=<slug>` 跳转 IdP 授权后自动完成账号签发或首次加入组织（自动校验组织席位配额）。

### 7.2 Stripe Webhook 生产接入（SaaS 模式）

1. 在 Stripe Dashboard → Developers → Webhooks 添加 Endpoint：
   ```text
   https://studio.episcope.corp/api/v1/enterprise/webhooks/stripe
   ```
2. 订阅事件：`checkout.session.completed`、`invoice.paid`、`customer.subscription.deleted`。
3. 将生成的 Signing Secret 写入 `STRIPE_WEBHOOK_SECRET`。后端对 `Stripe-Signature` 请求头执行 `HMAC-SHA256` 常量时间比对（`hmac.compare_digest`），严防伪造升级请求。

---

## 8. 监控告警与备份恢复

### 8.1 Prometheus 采集配置

API 服务内置零依赖 Prometheus 文本格式端点 `GET /metrics`（同时暴露 `/api/v1/metrics`），核心指标包括：
- `episcope_http_requests_total{method,path,status}` — HTTP 请求总量
- `episcope_http_request_duration_seconds` — 请求耗时直方图
- `episcope_http_requests_in_flight` — 当前并发在途请求数
- `episcope_worker_jobs_total{status}` — 异步 Worker 任务成功/失败计数
- `episcope_process_uptime_seconds` — 服务运行时长

```yaml
scrape_configs:
  - job_name: episcope-api
    metrics_path: /metrics
    scrape_interval: 15s
    static_configs:
      - targets: ["episcope-api.episcope.svc.cluster.local:8000"]
```

**推荐核心告警阈值**：
- API 5xx 错误率 > 1% 持续 5 分钟 → P1 告警
- `/api/v1/episodes` P95 延迟 > 1.5s 持续 5 分钟 → P2 告警
- Worker 队列积压或 `failed` 任务率 > 5% → P2 告警

### 8.2 数据库与对象存储备份恢复

```bash
# 每日定时备份 PostgreSQL（包含 pgvector 向量索引定义与审计日志）
pg_dump "$DATABASE_URL_PSYCOPG" --format=custom --compress=9 \
  -f "/backups/episcope_$(date +%Y%m%d_%H%M).dump"

# 灾难恢复演练命令
pg_restore --clean --if-exists --dbname="$TARGET_DB_URL" /backups/episcope_YYYYMMDD_HHMM.dump
```

- **对象存储**：对包含不可变数据集快照的 Bucket 建议开启 **版本控制（Versioning）+ 合规保留策略**，确保 `manifest_sha256` 指向的 Parquet 历史文件永不被误删。
- **审计日志合规**：`audit_logs` 表为 Append-Only 设计，支持管理员通过 `GET /api/v1/enterprise/audit-logs/export` 定期归档 SOC2 CSV 审计报表。
