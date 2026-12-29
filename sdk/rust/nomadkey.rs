// =====================================================================
// NomadKey Rust / Tauri v2 单文件离线授权与更新验签参考模块（MIT-0 / 公共领域）
// 可选单文件拷贝即用；也可完全不引入本文件，直接依据 spec/openapi.yaml 与 spec/PROTOCOL.md 接入
// 所需依赖（均为 MIT / Apache-2.0，零网络库绑定）：
//   base64 = "0.22"
//   ed25519-dalek = "2"
//   serde = { version = "1", features = ["derive"] }
//   serde_json = "1"
//   sha2 = "0.10"
// =====================================================================

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub const DEFAULT_GRACE_PERIOD_SECS: i64 = 7 * 86_400;
pub const DEFAULT_REFRESH_HINT_SECS: i64 = 7 * 86_400;
pub const ARTIFACT_SIG_DOMAIN: &str = "nomadkey:artifact:v1";

#[derive(Debug, Clone, Deserialize)]
pub struct LicensePayload {
    pub v: u8,
    pub iss: String,
    #[serde(default)]
    pub r#type: Option<String>,
    pub kid: String,
    pub app_id: String,
    pub lic_id: String,
    pub license_mode: String,
    pub tier: String,
    pub device_hash: String,
    pub iat: i64,
    pub exp: Option<i64>,
    pub updates_until: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LicenseStatus {
    Active { tier: String, needs_refresh: bool },
    GracePeriod { tier: String },
    UpdateExpired { tier: String, updates_until: i64 },
    Invalid(&'static str),
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReleaseArtifact {
    pub urls: Vec<String>,
    pub sha256: String,
    pub size_bytes: i64,
    #[serde(default)]
    pub installer_type: Option<String>,
    #[serde(default)]
    pub artifact_kid: Option<String>,
    #[serde(default)]
    pub artifact_sig: Option<String>,
    #[serde(default)]
    pub tauri_signature: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ReleaseNode {
    pub version: String,
    pub version_code: i64,
    pub build_ts: i64,
    pub is_bridge_release: bool,
    pub mandatory: bool,
    pub release_notes: String,
    pub published_at: i64,
    pub artifact: ReleaseArtifact,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LatestReleaseNotice {
    pub version: String,
    pub version_code: i64,
    pub build_ts: i64,
    pub release_notes: String,
    pub requires_update_renewal: bool,
    pub renewal_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateManifestPayload {
    pub v: u8,
    pub iss: String,
    pub r#type: String,
    pub kid: String,
    pub app_id: String,
    pub channel: String,
    pub platform: String,
    pub iat: i64,
    pub exp: i64,
    pub force_min_version: Option<String>,
    pub eligible_release: Option<ReleaseNode>,
    pub latest_release: Option<LatestReleaseNotice>,
}

#[derive(Debug, Clone)]
pub enum VerifyManifestResult {
    Valid(UpdateManifestPayload),
    Invalid(&'static str),
}

fn verify_ed25519_b64(
    message_bytes: &[u8],
    sig_b64: &str,
    pub_b64: &str,
) -> Result<(), &'static str> {
    let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(sig_b64) else {
        return Err("decode_failed");
    };
    let Ok(sig_arr): Result<[u8; 64], _> = sig_bytes.try_into() else {
        return Err("decode_failed");
    };
    let Ok(pub_bytes) = URL_SAFE_NO_PAD.decode(pub_b64) else {
        return Err("invalid_public_key");
    };
    let Ok(pub_arr): Result<[u8; 32], _> = pub_bytes.try_into() else {
        return Err("invalid_public_key");
    };
    let Ok(verifying_key) = VerifyingKey::from_bytes(&pub_arr) else {
        return Err("invalid_public_key");
    };
    verifying_key
        .verify(message_bytes, &Signature::from_bytes(&sig_arr))
        .map_err(|_| "bad_signature")
}

/// 计算隔离设备指纹：SHA-256(platform_machine_id + ":" + app_id) 小写 64 位 Hex。
pub fn compute_device_hash(platform_machine_id: &str, app_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(platform_machine_id.as_bytes());
    hasher.update(b":");
    hasher.update(app_id.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// 严格遵循 spec/PROTOCOL.md 第 5 节：直接对原始 PayloadBytes 执行 Ed25519 验签。
pub fn verify_offline_token(
    token: &str,
    app_id: &str,
    device_hash: &str,
    app_build_ts: i64,
    now_ts: i64,
    key_ring: &HashMap<&str, &str>,
) -> LicenseStatus {
    let Some((payload_b64, sig_b64)) = token.trim().split_once('.') else {
        return LicenseStatus::Invalid("malformed_structure");
    };
    let Ok(payload_bytes) = URL_SAFE_NO_PAD.decode(payload_b64) else {
        return LicenseStatus::Invalid("decode_failed");
    };
    let Ok(payload): Result<LicensePayload, _> = serde_json::from_slice(&payload_bytes) else {
        return LicenseStatus::Invalid("invalid_json");
    };

    let Some(pub_b64) = key_ring.get(payload.kid.as_str()) else {
        return LicenseStatus::Invalid("unknown_kid");
    };
    if let Err(reason) = verify_ed25519_b64(&payload_bytes, sig_b64, pub_b64) {
        return LicenseStatus::Invalid(reason);
    }

    if payload.v != 1 || payload.iss != "nomadkey" {
        return LicenseStatus::Invalid("bad_version_or_issuer");
    }
    if payload.r#type.is_some() {
        return LicenseStatus::Invalid("unexpected_non_license_token");
    }
    if payload.app_id != app_id {
        return LicenseStatus::Invalid("app_mismatch");
    }
    if payload.device_hash != device_hash {
        return LicenseStatus::Invalid("device_mismatch");
    }
    if !matches!(
        payload.license_mode.as_str(),
        "perpetual" | "subscription" | "trial"
    ) || payload.tier.is_empty()
        || payload.lic_id.is_empty()
        || payload.iat <= 0
    {
        return LicenseStatus::Invalid("invalid_claims");
    }

    if let Some(until) = payload.updates_until {
        if app_build_ts > until {
            return LicenseStatus::UpdateExpired {
                tier: payload.tier,
                updates_until: until,
            };
        }
    }

    match payload.exp {
        None => {
            if payload.license_mode != "perpetual" {
                return LicenseStatus::Invalid("null_exp_forbidden_for_non_perpetual");
            }
            LicenseStatus::Active {
                tier: payload.tier,
                needs_refresh: false,
            }
        }
        Some(exp) if now_ts <= exp => LicenseStatus::Active {
            tier: payload.tier,
            needs_refresh: now_ts >= payload.iat + DEFAULT_REFRESH_HINT_SECS,
        },
        Some(exp) if now_ts <= exp + DEFAULT_GRACE_PERIOD_SECS => {
            LicenseStatus::GracePeriod { tier: payload.tier }
        }
        Some(_) => LicenseStatus::Invalid("hard_expired"),
    }
}

/// 严格遵循 spec/PROTOCOL.md 第 8.3 节：验签远程更新清单（支持可选冷密钥 artifact_sig 双签）。
pub fn verify_update_manifest(
    signed_manifest: &str,
    app_id: &str,
    platform: &str,
    now_ts: i64,
    current_version_code: Option<i64>,
    local_updates_until: Option<i64>,
    key_ring: &HashMap<&str, &str>,
    release_key_ring: Option<&HashMap<&str, &str>>,
) -> VerifyManifestResult {
    let Some((manifest_b64, sig_b64)) = signed_manifest.trim().split_once('.') else {
        return VerifyManifestResult::Invalid("malformed_structure");
    };
    let Ok(manifest_bytes) = URL_SAFE_NO_PAD.decode(manifest_b64) else {
        return VerifyManifestResult::Invalid("decode_failed");
    };
    let Ok(manifest): Result<UpdateManifestPayload, _> = serde_json::from_slice(&manifest_bytes)
    else {
        return VerifyManifestResult::Invalid("invalid_json");
    };

    let Some(pub_b64) = key_ring.get(manifest.kid.as_str()) else {
        return VerifyManifestResult::Invalid("unknown_kid");
    };
    if let Err(reason) = verify_ed25519_b64(&manifest_bytes, sig_b64, pub_b64) {
        return VerifyManifestResult::Invalid(reason);
    }

    if manifest.v != 1 || manifest.iss != "nomadkey" || manifest.r#type != "update_manifest" {
        return VerifyManifestResult::Invalid("invalid_manifest_header");
    }
    if manifest.app_id != app_id {
        return VerifyManifestResult::Invalid("app_mismatch");
    }
    if manifest.platform != platform {
        return VerifyManifestResult::Invalid("platform_mismatch");
    }
    if manifest.iat <= 0 || manifest.exp <= 0 || now_ts > manifest.exp {
        return VerifyManifestResult::Invalid("manifest_expired");
    }

    if let Some(rel) = &manifest.eligible_release {
        if let Some(cur_code) = current_version_code {
            if rel.version_code <= cur_code {
                return VerifyManifestResult::Invalid("downgrade_rejected");
            }
        }
        if let Some(until) = local_updates_until {
            if rel.build_ts > until {
                return VerifyManifestResult::Invalid("exceeds_local_updates_until");
            }
        }
        if let Some(cold_ring) = release_key_ring {
            let (Some(art_kid), Some(art_sig)) =
                (&rel.artifact.artifact_kid, &rel.artifact.artifact_sig)
            else {
                return VerifyManifestResult::Invalid("missing_cold_artifact_sig");
            };
            let Some(cold_pub_b64) = cold_ring.get(art_kid.as_str()) else {
                return VerifyManifestResult::Invalid("unknown_release_kid");
            };
            let canonical = format!(
                "{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
                ARTIFACT_SIG_DOMAIN,
                manifest.app_id,
                rel.version,
                rel.version_code,
                rel.build_ts,
                manifest.platform,
                rel.artifact.sha256.to_lowercase(),
                rel.artifact.size_bytes,
            );
            if verify_ed25519_b64(canonical.as_bytes(), art_sig, cold_pub_b64).is_err() {
                return VerifyManifestResult::Invalid("bad_cold_artifact_signature");
            }
        }
    }

    VerifyManifestResult::Valid(manifest)
}

/*
1) 联网激活 / 静默续期（使用任意 HTTP 客户端如 reqwest，强制设置 5-8 秒超时）：
   POST https://license.yourdomain.com/api/v1/activate
   JSON: { "app_id": "YOUR_APP_ID", "license_key": "NK-...", "device_hash": device_hash, "platform": "windows-x64", "app_build_ts": BUILD_TS }
   仅在 /api/v1/refresh 明确返回 HTTP 403 且 error_code == "ERR_LICENSE_REVOKED" 时删除本地凭证。

2) Tauri v2 tauri.conf.json 自动更新接入示例（直接替换域名与 APP_ID）：
{
  "plugins": {
    "updater": {
      "endpoints": [
        "https://license.yourdomain.com/api/v1/apps/YOUR_APP_ID/updates/tauri/{{target}}/{{arch}}/{{current_version}}"
      ],
      "pubkey": "YOUR_TAURI_UPDATER_PUBLIC_KEY"
    }
  }
}
*/
