from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.core.config import get_settings
from app.services.enterprise_service import verify_enterprise_license
from scripts import license_cli


def test_ed25519_license_cli_keygen_sign_verify_and_tamper_rejection(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # 1. Keygen writing 0600 private key + public key files
    rc = license_cli.main(["keygen", "--out-dir", str(tmp_path), "--json"])
    assert rc == 0
    keys = json.loads(capsys.readouterr().out)
    priv_b64 = keys["LICENSE_ED25519_PRIVATE_KEY_B64"]
    pub_b64 = keys["LICENSE_ED25519_PUBLIC_KEY_B64"]
    assert (tmp_path / "ed25519_private.key").read_text(encoding="utf-8").strip() == priv_b64
    assert (tmp_path / "ed25519_public.key").read_text(encoding="utf-8").strip() == pub_b64
    assert ((tmp_path / "ed25519_private.key").stat().st_mode & 0o777) == 0o600

    # 2. Sign customer offline license using ONLY the offline private key
    rc_sign = license_cli.main(
        [
            "sign",
            "--org-name",
            "星海具身研发中心",
            "--max-seats",
            "300",
            "--storage-gb",
            "100000",
            "--valid-days",
            "365",
            "--private-key-b64",
            priv_b64,
        ]
    )
    assert rc_sign == 0
    token = capsys.readouterr().out.strip()
    assert token.startswith("EPILIC2.")

    # 3. Verify using ONLY the public key via CLI
    rc_ver = license_cli.main(["verify", token, "--public-key-b64", pub_b64])
    assert rc_ver == 0
    verified = json.loads(capsys.readouterr().out)
    assert verified["org_name"] == "星海具身研发中心"
    assert verified["max_seats"] == 300
    assert verified["_expired"] is False

    # 4. Cross-verify directly against backend enterprise_service using ONLY public key env
    monkeypatch.setenv("LICENSE_ED25519_PUBLIC_KEY_B64", pub_b64)
    monkeypatch.delenv("LICENSE_ED25519_PRIVATE_KEY_B64", raising=False)
    get_settings.cache_clear()
    try:
        backend_payload = verify_enterprise_license(token)
        assert backend_payload["org_name"] == "星海具身研发中心"
        assert backend_payload["max_seats"] == 300
    finally:
        get_settings.cache_clear()

    # 5. Tampering with payload must fail Ed25519 verification
    head, payload_b64, sig_b64 = token.split(".")
    tampered_char = "A" if payload_b64[-1] != "A" else "B"
    tampered = f"{head}.{payload_b64[:-1]}{tampered_char}.{sig_b64}"
    rc_bad = license_cli.main(["verify", tampered, "--public-key-b64", pub_b64])
    assert rc_bad == 1

    # 6. Wrong public key must also fail verification
    _, other_pub_b64 = license_cli.generate_ed25519_keypair()
    rc_wrong_key = license_cli.main(["verify", token, "--public-key-b64", other_pub_b64])
    assert rc_wrong_key == 1
