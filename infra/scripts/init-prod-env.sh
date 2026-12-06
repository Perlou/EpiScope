#!/usr/bin/env bash
# EpiScope 2.0 生产环境变量与 Ed25519 非对称密钥一键初始化脚本
# 用法：
#   bash infra/scripts/init-prod-env.sh --domain studio.example.com --out .env.prod
set -euo pipefail

DOMAIN="studio.episcope.corp"
OUT_FILE=".env.prod"
PRIV_FILE=".ed25519.vendor.private"
FORCE="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain)
      DOMAIN="${2:?缺少 --domain 参数}"
      shift 2
      ;;
    --out)
      OUT_FILE="${2:?缺少 --out 参数}"
      shift 2
      ;;
    --private-key-out)
      PRIV_FILE="${2:?缺少 --private-key-out 参数}"
      shift 2
      ;;
    --force)
      FORCE="true"
      shift
      ;;
    -h|--help)
      echo "用法: bash infra/scripts/init-prod-env.sh [--domain studio.example.com] [--out .env.prod] [--force]"
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      exit 2
      ;;
  esac
done

if [[ -f "$OUT_FILE" && "$FORCE" != "true" ]]; then
  echo "错误：目标文件 $OUT_FILE 已存在。如需覆盖请追加 --force" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PYTHON_BIN="python3"
if [[ -x "$REPO_ROOT/apps/api/.venv/bin/python" ]]; then
  PYTHON_BIN="$REPO_ROOT/apps/api/.venv/bin/python"
fi

# 使用 Python 生成高熵随机密码 + 真实 Ed25519 密钥对（避免依赖不同平台 openssl 差异）
SECRETS_JSON="$("$PYTHON_BIN" - <<'PY'
import base64
import json
import secrets

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)

def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

priv = Ed25519PrivateKey.generate()
priv_b64 = b64url(priv.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption()))
pub_b64 = b64url(priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw))

print(json.dumps({
    "pg_pass": secrets.token_hex(20),
    "minio_pass": secrets.token_hex(20),
    "jwt_secret": secrets.token_hex(32),
    "stripe_secret": "whsec_" + secrets.token_hex(24),
    "ed_priv": priv_b64,
    "ed_pub": pub_b64,
}))
PY
)"

PG_PASS="$(printf '%s' "$SECRETS_JSON" | "$PYTHON_BIN" -c 'import json,sys; print(json.load(sys.stdin)["pg_pass"])')"
MINIO_PASS="$(printf '%s' "$SECRETS_JSON" | "$PYTHON_BIN" -c 'import json,sys; print(json.load(sys.stdin)["minio_pass"])')"
JWT_SECRET="$(printf '%s' "$SECRETS_JSON" | "$PYTHON_BIN" -c 'import json,sys; print(json.load(sys.stdin)["jwt_secret"])')"
STRIPE_SECRET="$(printf '%s' "$SECRETS_JSON" | "$PYTHON_BIN" -c 'import json,sys; print(json.load(sys.stdin)["stripe_secret"])')"
ED_PRIV="$(printf '%s' "$SECRETS_JSON" | "$PYTHON_BIN" -c 'import json,sys; print(json.load(sys.stdin)["ed_priv"])')"
ED_PUB="$(printf '%s' "$SECRETS_JSON" | "$PYTHON_BIN" -c 'import json,sys; print(json.load(sys.stdin)["ed_pub"])')"

umask 077
cat > "$OUT_FILE" <<EOF
# ==============================================================================
# EpiScope 2.0 生产环境变量配置（由 init-prod-env.sh 自动生成）
# 警告：此文件包含高敏生产密钥，严禁提交至 Git 仓库！
# ==============================================================================

# PostgreSQL (pgvector/pgvector:pg16)
POSTGRES_USER=episcope
POSTGRES_PASSWORD=${PG_PASS}
POSTGRES_DB=episcope
DATABASE_URL=postgresql+asyncpg://episcope:${PG_PASS}@postgres:5432/episcope

# Redis
REDIS_URL=redis://redis:6379/0

# MinIO / S3 对象存储
MINIO_ROOT_USER=episcope_minio
MINIO_ROOT_PASSWORD=${MINIO_PASS}
MINIO_BUCKET=episcope-data
MINIO_INTERNAL_ENDPOINT=http://minio:9000
MINIO_PUBLIC_ENDPOINT=https://${DOMAIN}/s3

# 核心安全密钥（JWT + BYOC Fernet 派生根密钥）
JWT_SECRET_KEY=${JWT_SECRET}
JWT_ACCESS_TOKEN_EXPIRE_MINUTES=240
CORS_ORIGINS=https://${DOMAIN}

# Stripe Webhook 签名密钥（上线 SaaS 时请替换为 Stripe Dashboard 真实 whsec_...）
STRIPE_WEBHOOK_SECRET=${STRIPE_SECRET}

# Ed25519 非对称离线 License 公钥（客户私有化机房仅需注入此公钥，绝不注入私钥）
LICENSE_ED25519_PUBLIC_KEY_B64=${ED_PUB}

# EpiCopilot / VLM 模型（OpenAI 兼容接口；留空时自动降级确定性规则模式）
LLM_PROVIDER=deepseek
LLM_BASE_URL=https://api.deepseek.com/v1
LLM_API_KEY=
LLM_MODEL=deepseek-chat
LLM_TIMEOUT_SECONDS=15

# 前端构建指向（同域 Nginx 反代时留空即可）
VITE_API_BASE_URL=
EOF
chmod 600 "$OUT_FILE"

cat > "$PRIV_FILE" <<EOF
# ⚠️ 厂商离线保管私钥（严禁上传至任何服务器或 Git 仓库）
# 用于给私有化客户签发 EPILIC2.<payload>.<sig> 离线授权令牌
LICENSE_ED25519_PRIVATE_KEY_B64=${ED_PRIV}
EOF
chmod 600 "$PRIV_FILE"

echo "✅ 已生成生产环境文件：$OUT_FILE (权限 0600)"
echo "🔐 已独立导出厂商 Ed25519 私钥：$PRIV_FILE (权限 0600，请转移至离线密码库保管)"
echo "下一步："
echo "  1. 按需补充 $OUT_FILE 中的 LLM_API_KEY 与真实 STRIPE_WEBHOOK_SECRET"
echo "  2. docker compose -f infra/docker-compose.yml --env-file $OUT_FILE up -d --build"
echo "  3. docker compose -f infra/docker-compose.yml exec api python -m alembic upgrade head"
