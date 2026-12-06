"""EpiScope 2.0 Ed25519 Offline License Keygen / Sign / Verify CLI.

Usage:
    # 1. Generate a fresh Ed25519 keypair (run on an air-gapped vendor machine)
    python scripts/license_cli.py keygen

    # 2. Sign a customer offline license token (EPILIC2.<payload>.<sig>)
    LICENSE_ED25519_PRIVATE_KEY_B64=<priv> python scripts/license_cli.py sign \
        --org-name "Acme Robotics" --max-seats 200 --storage-gb 50000 --valid-days 365

    # 3. Verify a token using ONLY the public key (same logic as customer cluster)
    LICENSE_ED25519_PUBLIC_KEY_B64=<pub> python scripts/license_cli.py verify "EPILIC2...."
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from cryptography.hazmat.primitives.serialization import (
    Encoding,
    NoEncryption,
    PrivateFormat,
    PublicFormat,
)

DEFAULT_FEATURES = ["byoc_storage", "oidc_sso", "vlm_qa", "unlimited_fleets"]


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode(text + pad)


def generate_ed25519_keypair() -> tuple[str, str]:
    """Returns (private_key_b64url, public_key_b64url) using 32-byte raw Ed25519 keys."""
    priv = Ed25519PrivateKey.generate()
    priv_raw = priv.private_bytes(Encoding.Raw, PrivateFormat.Raw, NoEncryption())
    pub_raw = priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    return _b64url_encode(priv_raw), _b64url_encode(pub_raw)


def sign_license_token(
    *,
    private_key_b64: str,
    org_name: str,
    max_seats: int,
    storage_gb: float,
    valid_days: int = 365,
    features: list[str] | None = None,
) -> str:
    """Signs a tamper-proof EPILIC2.<payload>.<ed25519_sig> offline license token."""
    raw_priv = _b64url_decode(private_key_b64.strip())
    if len(raw_priv) < 32:
        raise ValueError("Ed25519 私钥字节长度不足 32 字节")
    priv = Ed25519PrivateKey.from_private_bytes(raw_priv[:32])
    now = datetime.now(UTC)
    payload: dict[str, Any] = {
        "alg": "Ed25519",
        "org_name": org_name,
        "plan": "enterprise",
        "max_seats": max_seats,
        "storage_gb": storage_gb,
        "features": features if features is not None else list(DEFAULT_FEATURES),
        "issued_at": now.isoformat(),
        "expires_at": (now + timedelta(days=valid_days)).isoformat(),
    }
    payload_b64 = _b64url_encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    sig = priv.sign(payload_b64.encode("ascii"))
    return f"EPILIC2.{payload_b64}.{_b64url_encode(sig)}"


def verify_license_token(*, public_key_b64: str, token: str) -> dict[str, Any]:
    """Verifies an EPILIC2 token with ONLY the public key and returns decoded payload."""
    parts = token.strip().split(".")
    if len(parts) != 3 or parts[0] != "EPILIC2":
        raise ValueError("License 格式非法（必须为 EPILIC2.<payload>.<signature>）")
    _, payload_b64, sig_b64 = parts

    raw_pub = _b64url_decode(public_key_b64.strip())
    if len(raw_pub) < 32:
        raise ValueError("Ed25519 公钥字节长度不足 32 字节")
    pub = Ed25519PublicKey.from_public_bytes(raw_pub[:32])

    try:
        pub.verify(_b64url_decode(sig_b64), payload_b64.encode("ascii"))
    except (InvalidSignature, ValueError) as exc:
        raise ValueError("Ed25519 验签失败：License 已被篡改或公钥不匹配") from exc

    payload: dict[str, Any] = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    expires_at = datetime.fromisoformat(payload["expires_at"])
    remaining = expires_at - datetime.now(UTC)
    payload["_expired"] = remaining.total_seconds() <= 0
    payload["_remaining_days"] = max(int(remaining.total_seconds() // 86400), 0)
    return payload


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="license_cli",
        description="EpiScope 2.0 Ed25519 非对称离线 License 密钥生成、签发与验签工具",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_gen = sub.add_parser("keygen", help="生成全新 Ed25519 非对称密钥对")
    p_gen.add_argument(
        "--out-dir",
        default=None,
        help="可选：将私钥(0600)与公钥分别写入目录中的 ed25519_private.key / ed25519_public.key",
    )
    p_gen.add_argument("--json", action="store_true", help="以 JSON 格式输出密钥对")

    p_sign = sub.add_parser("sign", help="使用离线私钥签发客户 EPILIC2 离线 License")
    p_sign.add_argument("--org-name", required=True, help="客户组织名称")
    p_sign.add_argument("--max-seats", type=int, default=200, help="授权最大席位数（默认 200）")
    p_sign.add_argument(
        "--storage-gb", type=float, default=50000.0, help="授权存储配额 GB（默认 50000）"
    )
    p_sign.add_argument("--valid-days", type=int, default=365, help="有效天数（默认 365）")
    p_sign.add_argument(
        "--private-key-b64",
        default=os.environ.get("LICENSE_ED25519_PRIVATE_KEY_B64", ""),
        help="32 字节 Ed25519 私钥 Base64URL（默认读取 env LICENSE_ED25519_PRIVATE_KEY_B64）",
    )

    p_ver = sub.add_parser("verify", help="仅使用公钥校验 EPILIC2 License 令牌")
    p_ver.add_argument("token", help="待验签的 EPILIC2.<payload>.<sig> 令牌")
    p_ver.add_argument(
        "--public-key-b64",
        default=os.environ.get("LICENSE_ED25519_PUBLIC_KEY_B64", ""),
        help="32 字节 Ed25519 公钥 Base64URL（默认读取 env LICENSE_ED25519_PUBLIC_KEY_B64）",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "keygen":
        priv_b64, pub_b64 = generate_ed25519_keypair()
        if args.out_dir:
            out_dir = Path(args.out_dir)
            out_dir.mkdir(parents=True, exist_ok=True)
            priv_path = out_dir / "ed25519_private.key"
            pub_path = out_dir / "ed25519_public.key"
            priv_path.write_text(priv_b64 + "\n", encoding="utf-8")
            os.chmod(priv_path, 0o600)
            pub_path.write_text(pub_b64 + "\n", encoding="utf-8")
        if args.json:
            print(
                json.dumps(
                    {
                        "LICENSE_ED25519_PRIVATE_KEY_B64": priv_b64,
                        "LICENSE_ED25519_PUBLIC_KEY_B64": pub_b64,
                    },
                    indent=2,
                )
            )
        else:
            print("# ⚠️ 私钥仅由厂商离线保存，严禁部署到客户服务器：")
            print(f"LICENSE_ED25519_PRIVATE_KEY_B64={priv_b64}")
            print("# ✅ 公钥注入客户私有化集群 .env / K8s Secret：")
            print(f"LICENSE_ED25519_PUBLIC_KEY_B64={pub_b64}")
        return 0

    if args.command == "sign":
        if not args.private_key_b64:
            print(
                "错误：缺少私钥，请传入 --private-key-b64 或设置 LICENSE_ED25519_PRIVATE_KEY_B64",
                file=sys.stderr,
            )
            return 2
        token = sign_license_token(
            private_key_b64=args.private_key_b64,
            org_name=args.org_name,
            max_seats=args.max_seats,
            storage_gb=args.storage_gb,
            valid_days=args.valid_days,
        )
        print(token)
        return 0

    if args.command == "verify":
        if not args.public_key_b64:
            print(
                "错误：缺少公钥，请传入 --public-key-b64 或设置 LICENSE_ED25519_PUBLIC_KEY_B64",
                file=sys.stderr,
            )
            return 2
        try:
            payload = verify_license_token(public_key_b64=args.public_key_b64, token=args.token)
        except ValueError as exc:
            print(f"[FAILED] {exc}", file=sys.stderr)
            return 1
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 1 if payload.get("_expired") else 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
