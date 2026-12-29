"""NomadKey Python 3.10+ 单文件参考接入客户端（MIT-0 / 公共领域）。

可选单文件拷贝即用；也可完全不引入本文件，直接依据 spec/openapi.yaml 与 spec/PROTOCOL.md 接入。
仅依赖标准库 + `cryptography`（Apache-2.0 / BSD，执行 Ed25519 离线验签）。
pip install cryptography
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

PROTOCOL_VERSION = 1
PROTOCOL_ISSUER = "nomadkey"
UPDATE_MANIFEST_TYPE = "update_manifest"
ARTIFACT_SIG_DOMAIN = "nomadkey:artifact:v1"
DEFAULT_GRACE_PERIOD_SECS = 7 * 86400
DEFAULT_REFRESH_HINT_SECS = 7 * 86400
DEFAULT_TIMEOUT_SECS = 8.0

_B64URL_RE = re.compile(r"^[A-Za-z0-9_-]+$")


class NomadKeyClientError(Exception):
    """NomadKey 结构化协议异常，支持通过 is_revoked 精准判定 HTTP 403 + ERR_LICENSE_REVOKED。"""

    def __init__(self, code: str, message: str, status: int) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status

    @property
    def is_revoked(self) -> bool:
        return self.status == 403 and self.code == "ERR_LICENSE_REVOKED"


def _b64url_decode(raw: str | None) -> bytes | None:
    if not isinstance(raw, str) or not raw or not _B64URL_RE.match(raw):
        return None
    pad = "=" * ((4 - len(raw) % 4) % 4)
    try:
        return base64.urlsafe_b64decode(raw + pad)
    except Exception:
        return None


def compute_device_hash(platform_machine_id: str, app_id: str) -> str:
    """计算隔离设备指纹：SHA-256(platform_machine_id + ':' + app_id) 小写 64 位 Hex。"""
    return hashlib.sha256(f"{platform_machine_id}:{app_id}".encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class VerifyResult:
    status: str
    tier: str = ""
    license_mode: str = ""
    needs_refresh: bool = False
    reason: str = ""
    payload: dict[str, Any] | None = None


@dataclass(frozen=True)
class VerifyManifestResult:
    ok: bool
    reason: str = ""
    manifest: dict[str, Any] | None = None


def verify_offline_token(
    token: str,
    *,
    app_id: str,
    device_hash: str,
    app_build_ts: int,
    key_ring: dict[str, str],
    now_ts: int | None = None,
    grace_period_secs: int = DEFAULT_GRACE_PERIOD_SECS,
    refresh_hint_secs: int = DEFAULT_REFRESH_HINT_SECS,
) -> VerifyResult:
    """严格遵循 spec/PROTOCOL.md 第 5 节，直接对原始 PayloadBytes 执行 Ed25519 验签。"""
    if not isinstance(token, str):
        return VerifyResult(status="Invalid", reason="token_not_string")
    parts = token.strip().split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return VerifyResult(status="Invalid", reason="malformed_structure")

    payload_bytes = _b64url_decode(parts[0])
    sig_bytes = _b64url_decode(parts[1])
    if payload_bytes is None or sig_bytes is None or len(sig_bytes) != 64:
        return VerifyResult(status="Invalid", reason="decode_failed")

    try:
        parsed = json.loads(payload_bytes.decode("utf-8"))
    except Exception:
        return VerifyResult(status="Invalid", reason="invalid_json")
    if not isinstance(parsed, dict):
        return VerifyResult(status="Invalid", reason="payload_not_object")

    kid = parsed.get("kid")
    pub_b64 = key_ring.get(kid) if isinstance(kid, str) else None
    pub_raw = _b64url_decode(pub_b64) if pub_b64 else None
    if pub_raw is None or len(pub_raw) != 32:
        return VerifyResult(status="Invalid", reason="unknown_kid")

    try:
        Ed25519PublicKey.from_public_bytes(pub_raw).verify(sig_bytes, payload_bytes)
    except InvalidSignature:
        return VerifyResult(status="Invalid", reason="bad_signature")

    if parsed.get("v") != PROTOCOL_VERSION or parsed.get("iss") != PROTOCOL_ISSUER:
        return VerifyResult(status="Invalid", reason="bad_version_or_issuer")
    if parsed.get("type") is not None:
        return VerifyResult(status="Invalid", reason="unexpected_non_license_token")
    if parsed.get("app_id") != app_id:
        return VerifyResult(status="Invalid", reason="app_mismatch")
    if parsed.get("device_hash") != device_hash:
        return VerifyResult(status="Invalid", reason="device_mismatch")

    mode = parsed.get("license_mode")
    tier = parsed.get("tier")
    lic_id = parsed.get("lic_id")
    iat = parsed.get("iat")
    exp = parsed.get("exp")
    updates_until = parsed.get("updates_until")
    if (
        mode not in ("perpetual", "subscription", "trial")
        or not isinstance(tier, str)
        or not tier
        or not isinstance(lic_id, str)
        or not lic_id
        or type(iat) is not int
        or iat <= 0
    ):
        return VerifyResult(status="Invalid", reason="invalid_claims")

    if updates_until is not None and type(updates_until) is not int:
        return VerifyResult(status="Invalid", reason="invalid_updates_until")
    if type(updates_until) is int and app_build_ts > updates_until:
        return VerifyResult(
            status="UpdateExpired",
            tier=tier,
            license_mode=mode,
            needs_refresh=False,
            payload=parsed,
        )

    if exp is None:
        if mode != "perpetual":
            return VerifyResult(status="Invalid", reason="null_exp_forbidden_for_non_perpetual")
        return VerifyResult(status="Active", tier=tier, license_mode=mode, payload=parsed)

    if type(exp) is not int:
        return VerifyResult(status="Invalid", reason="invalid_exp_type")

    now = int(time.time()) if now_ts is None else now_ts
    if now <= exp:
        return VerifyResult(
            status="Active",
            tier=tier,
            license_mode=mode,
            needs_refresh=now >= iat + refresh_hint_secs,
            payload=parsed,
        )
    if now <= exp + grace_period_secs:
        return VerifyResult(
            status="GracePeriod",
            tier=tier,
            license_mode=mode,
            needs_refresh=True,
            payload=parsed,
        )
    return VerifyResult(status="Invalid", reason="hard_expired")


def verify_update_manifest(
    signed_manifest: str,
    *,
    app_id: str,
    platform: str,
    key_ring: dict[str, str],
    now_ts: int | None = None,
    current_version_code: int | None = None,
    local_updates_until: int | None = None,
    release_key_ring: dict[str, str] | None = None,
    require_cold_artifact_sig: bool | None = None,
) -> VerifyManifestResult:
    """严格遵循 spec/PROTOCOL.md 第 8.3 节执行 6 步更新清单验签（支持可选冷密钥双签）。"""
    if not isinstance(signed_manifest, str):
        return VerifyManifestResult(ok=False, reason="manifest_not_string")
    parts = signed_manifest.strip().split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return VerifyManifestResult(ok=False, reason="malformed_structure")
    manifest_bytes = _b64url_decode(parts[0])
    sig_bytes = _b64url_decode(parts[1])
    if manifest_bytes is None or sig_bytes is None or len(sig_bytes) != 64:
        return VerifyManifestResult(ok=False, reason="decode_failed")

    try:
        parsed = json.loads(manifest_bytes.decode("utf-8"))
    except Exception:
        return VerifyManifestResult(ok=False, reason="invalid_json")
    if not isinstance(parsed, dict):
        return VerifyManifestResult(ok=False, reason="payload_not_object")

    kid = parsed.get("kid")
    pub_b64 = key_ring.get(kid) if isinstance(kid, str) else None
    pub_raw = _b64url_decode(pub_b64) if pub_b64 else None
    if pub_raw is None or len(pub_raw) != 32:
        return VerifyManifestResult(ok=False, reason="unknown_kid")

    try:
        Ed25519PublicKey.from_public_bytes(pub_raw).verify(sig_bytes, manifest_bytes)
    except InvalidSignature:
        return VerifyManifestResult(ok=False, reason="bad_signature")

    if (
        parsed.get("v") != PROTOCOL_VERSION
        or parsed.get("iss") != PROTOCOL_ISSUER
        or parsed.get("type") != UPDATE_MANIFEST_TYPE
    ):
        return VerifyManifestResult(ok=False, reason="invalid_manifest_header")
    if parsed.get("app_id") != app_id:
        return VerifyManifestResult(ok=False, reason="app_mismatch")
    if parsed.get("platform") != platform:
        return VerifyManifestResult(ok=False, reason="platform_mismatch")

    iat = parsed.get("iat")
    exp = parsed.get("exp")
    now = int(time.time()) if now_ts is None else now_ts
    if type(iat) is not int or type(exp) is not int or now > exp:
        return VerifyManifestResult(ok=False, reason="manifest_expired")

    rel = parsed.get("eligible_release")
    if isinstance(rel, dict):
        if current_version_code is not None and rel.get("version_code", 0) <= current_version_code:
            return VerifyManifestResult(ok=False, reason="downgrade_rejected")
        if local_updates_until is not None and rel.get("build_ts", 0) > local_updates_until:
            return VerifyManifestResult(ok=False, reason="exceeds_local_updates_until")
        enforce_cold = (
            require_cold_artifact_sig
            if require_cold_artifact_sig is not None
            else (release_key_ring is not None)
        )
        if enforce_cold:
            if not release_key_ring:
                return VerifyManifestResult(ok=False, reason="missing_release_key_ring")
            art = rel.get("artifact") or {}
            art_kid = art.get("artifact_kid")
            art_sig = art.get("artifact_sig")
            if not isinstance(art_kid, str) or not isinstance(art_sig, str) or not art_kid or not art_sig:
                return VerifyManifestResult(ok=False, reason="missing_cold_artifact_sig")
            cold_pub_b64 = release_key_ring.get(art_kid)
            if not cold_pub_b64:
                return VerifyManifestResult(ok=False, reason="unknown_release_kid")
            cold_pub_raw = _b64url_decode(cold_pub_b64)
            cold_sig_raw = _b64url_decode(art_sig)
            if cold_pub_raw is None or len(cold_pub_raw) != 32 or cold_sig_raw is None or len(cold_sig_raw) != 64:
                return VerifyManifestResult(ok=False, reason="invalid_cold_artifact_sig_format")
            canonical = "\n".join(
                [
                    ARTIFACT_SIG_DOMAIN,
                    str(parsed["app_id"]),
                    str(rel["version"]),
                    str(rel["version_code"]),
                    str(rel["build_ts"]),
                    str(parsed["platform"]),
                    str(art.get("sha256", "")).lower(),
                    str(art.get("size_bytes", "")),
                ]
            ).encode("utf-8")
            try:
                Ed25519PublicKey.from_public_bytes(cold_pub_raw).verify(cold_sig_raw, canonical)
            except InvalidSignature:
                return VerifyManifestResult(ok=False, reason="bad_cold_artifact_signature")

    return VerifyManifestResult(ok=True, manifest=parsed)


class NomadKeyClient:
    def __init__(
        self,
        base_url: str,
        app_id: str,
        key_ring: dict[str, str],
        *,
        release_key_ring: dict[str, str] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECS,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.app_id = app_id
        self.key_ring = dict(key_ring)
        self.release_key_ring = dict(release_key_ring) if release_key_ring else None
        self.timeout = timeout

    def build_checkout_url(
        self,
        *,
        plan_id: str | None = None,
        email: str | None = None,
        channel_id: str | None = None,
        intent: str | None = None,
        license_key: str | None = None,
        embed: bool = False,
    ) -> str:
        params: dict[str, str] = {}
        if plan_id:
            params["plan"] = plan_id
        if email:
            params["email"] = email
        if channel_id:
            params["channel"] = channel_id
        if intent:
            params["intent"] = intent
        if license_key:
            params["license_key"] = license_key
        if embed:
            params["embed"] = "1"
        base = f"{self.base_url}/buy/{urllib.parse.quote(self.app_id)}"
        return f"{base}?{urllib.parse.urlencode(params)}" if params else base

    def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="ignore")
            code = "ERR_NETWORK"
            msg = f"HTTP {exc.code}"
            try:
                parsed = json.loads(raw)
                code = parsed.get("error_code") or (parsed.get("error") or {}).get("code") or code
                msg = parsed.get("message") or (parsed.get("error") or {}).get("message") or msg
            except Exception:
                if raw:
                    msg = raw
            raise NomadKeyClientError(code, msg, exc.code) from exc
        except urllib.error.URLError as exc:
            raise NomadKeyClientError("ERR_NETWORK", str(exc.reason), 0) from exc

    def activate(
        self,
        *,
        license_key: str,
        machine_id: str,
        device_name: str = "Python Desktop",
        platform: str = "linux-x64",
        app_version: str | None = None,
        app_build_ts: int | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "app_id": self.app_id,
            "license_key": license_key.strip(),
            "device_hash": compute_device_hash(machine_id, self.app_id),
            "device_name": device_name,
            "platform": platform,
        }
        if app_version:
            body["app_version"] = app_version
        if app_build_ts is not None:
            body["app_build_ts"] = app_build_ts
        return self._post("/api/v1/activate", body)

    def refresh(
        self, *, token: str, machine_id: str, app_build_ts: int | None = None
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "app_id": self.app_id,
            "token": token,
            "device_hash": compute_device_hash(machine_id, self.app_id),
        }
        if app_build_ts is not None:
            body["app_build_ts"] = app_build_ts
        return self._post("/api/v1/refresh", body)

    def deactivate(self, *, token: str, machine_id: str) -> dict[str, Any]:
        return self._post(
            "/api/v1/deactivate",
            {
                "app_id": self.app_id,
                "token": token,
                "device_hash": compute_device_hash(machine_id, self.app_id),
            },
        )

    def check_update(
        self,
        *,
        current_version: str,
        platform: str,
        current_version_code: int | None = None,
        current_build_ts: int | None = None,
        channel: str = "stable",
        machine_id: str | None = None,
        device_hash: str | None = None,
        token: str | None = None,
        local_updates_until: int | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "app_id": self.app_id,
            "current_version": current_version,
            "platform": platform,
            "channel": channel,
        }
        if current_version_code is not None:
            body["current_version_code"] = current_version_code
        if current_build_ts is not None:
            body["current_build_ts"] = current_build_ts
        resolved_hash = device_hash or (
            compute_device_hash(machine_id, self.app_id) if machine_id else None
        )
        if resolved_hash:
            body["device_hash"] = resolved_hash
        if token:
            body["token"] = token

        data = self._post("/api/v1/updates/check", body)
        signed = data.get("signed_manifest")
        verified = (
            verify_update_manifest(
                signed,
                app_id=self.app_id,
                platform=platform,
                key_ring=self.key_ring,
                current_version_code=current_version_code,
                local_updates_until=local_updates_until,
                release_key_ring=self.release_key_ring,
            )
            if isinstance(signed, str)
            else VerifyManifestResult(ok=False, reason="missing_signed_manifest")
        )
        return {**data, "verified_manifest": verified}
