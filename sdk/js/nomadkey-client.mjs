// =====================================================================
// NomadKey 官方零依赖多运行时参考客户端（MIT-0 / 公共领域）
// 可选单文件拷贝即用；也可完全不引入本文件，直接依据 spec/openapi.yaml 接入
// 兼容 Node.js 20+/22+、Electron、Deno、Cloudflare Workers 与现代浏览器
// 零第三方依赖：纯标准 fetch + Web Crypto API（Ed25519 + SHA-256 + 公钥缓存）
// =====================================================================

const PROTOCOL_VERSION = 1;
const PROTOCOL_ISSUER = 'nomadkey';
const UPDATE_MANIFEST_TYPE = 'update_manifest';
const ARTIFACT_SIG_DOMAIN = 'nomadkey:artifact:v1';
const DEFAULT_GRACE_PERIOD_SECS = 7 * 86_400;
const DEFAULT_REFRESH_HINT_SECS = 7 * 86_400;
const DEFAULT_TIMEOUT_MS = 8_000;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const publicKeyCache = new Map();

function b64urlDecode(input) {
  if (typeof input !== 'string' || input.length === 0) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padLen = (4 - (input.length % 4)) % 4;
  const std = input.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(padLen);
  try {
    const bin = atob(std);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function importCachedPublicKey(pubKeyB64) {
  const cached = publicKeyCache.get(pubKeyB64);
  if (cached) return cached;
  const raw = b64urlDecode(pubKeyB64);
  if (!raw || raw.byteLength !== 32) return null;
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'Ed25519' },
    false,
    ['verify']
  );
  if (publicKeyCache.size >= 128) {
    const oldest = publicKeyCache.keys().next().value;
    if (oldest !== undefined) publicKeyCache.delete(oldest);
  }
  publicKeyCache.set(pubKeyB64, key);
  return key;
}

/** 计算隔离设备指纹：SHA-256(platformMachineId + ":" + appId) 小写 64 位 Hex。 */
export async function computeDeviceHash(platformMachineId, appId) {
  const bytes = utf8Encoder.encode(`${platformMachineId}:${appId}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 严格遵循 spec/PROTOCOL.md 第 5 节的 7 步原始字节 Ed25519 离线验签器。 */
export async function verifyOfflineToken(token, ctx, keyRing) {
  if (typeof token !== 'string') return { status: 'Invalid', reason: 'token_not_string' };
  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { status: 'Invalid', reason: 'malformed_structure' };
  }

  const payloadBytes = b64urlDecode(parts[0]);
  const sigBytes = b64urlDecode(parts[1]);
  if (!payloadBytes || !sigBytes || sigBytes.byteLength !== 64) {
    return { status: 'Invalid', reason: 'decode_failed' };
  }

  let parsed;
  try {
    parsed = JSON.parse(utf8Decoder.decode(payloadBytes));
  } catch {
    return { status: 'Invalid', reason: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { status: 'Invalid', reason: 'payload_not_object' };
  }

  const kid = typeof parsed.kid === 'string' ? parsed.kid : '';
  const pubKeyB64 = keyRing[kid];
  if (!pubKeyB64) return { status: 'Invalid', reason: 'unknown_kid' };

  const publicKey = await importCachedPublicKey(pubKeyB64);
  if (!publicKey) return { status: 'Invalid', reason: 'invalid_public_key' };

  const sigOk = await globalThis.crypto.subtle.verify(
    { name: 'Ed25519' },
    publicKey,
    sigBytes,
    payloadBytes
  );
  if (!sigOk) return { status: 'Invalid', reason: 'bad_signature' };

  if (parsed.v !== PROTOCOL_VERSION || parsed.iss !== PROTOCOL_ISSUER) {
    return { status: 'Invalid', reason: 'bad_version_or_issuer' };
  }
  if (parsed.type !== undefined) {
    return { status: 'Invalid', reason: 'unexpected_non_license_token' };
  }
  if (parsed.app_id !== ctx.appId) return { status: 'Invalid', reason: 'app_mismatch' };
  if (parsed.device_hash !== ctx.deviceHash) {
    return { status: 'Invalid', reason: 'device_mismatch' };
  }

  const validModes = new Set(['perpetual', 'subscription', 'trial']);
  if (
    !validModes.has(parsed.license_mode) ||
    typeof parsed.tier !== 'string' ||
    parsed.tier.length === 0 ||
    typeof parsed.lic_id !== 'string' ||
    parsed.lic_id.length === 0 ||
    !Number.isInteger(parsed.iat) ||
    parsed.iat <= 0
  ) {
    return { status: 'Invalid', reason: 'invalid_claims' };
  }

  const updatesUntil = parsed.updates_until === undefined ? null : parsed.updates_until;
  if (updatesUntil !== null && !Number.isInteger(updatesUntil)) {
    return { status: 'Invalid', reason: 'invalid_updates_until' };
  }
  if (parsed.exp !== null && !Number.isInteger(parsed.exp)) {
    return { status: 'Invalid', reason: 'invalid_exp_type' };
  }

  if (updatesUntil !== null && ctx.appBuildTs > updatesUntil) {
    return {
      status: 'UpdateExpired',
      tier: parsed.tier,
      updatesUntil,
      needsRefresh: false,
      payload: parsed,
    };
  }

  if (parsed.exp === null) {
    if (parsed.license_mode !== 'perpetual') {
      return { status: 'Invalid', reason: 'null_exp_forbidden_for_non_perpetual' };
    }
    return {
      status: 'Active',
      tier: parsed.tier,
      licenseMode: parsed.license_mode,
      needsRefresh: false,
      payload: parsed,
    };
  }

  const graceSecs = ctx.gracePeriodSecs ?? DEFAULT_GRACE_PERIOD_SECS;
  const refreshHintSecs = ctx.refreshHintSecs ?? DEFAULT_REFRESH_HINT_SECS;
  if (ctx.nowTs <= parsed.exp) {
    return {
      status: 'Active',
      tier: parsed.tier,
      licenseMode: parsed.license_mode,
      needsRefresh: ctx.nowTs >= parsed.iat + refreshHintSecs,
      payload: parsed,
    };
  }
  if (ctx.nowTs <= parsed.exp + graceSecs) {
    return {
      status: 'GracePeriod',
      tier: parsed.tier,
      licenseMode: parsed.license_mode,
      needsRefresh: true,
      payload: parsed,
    };
  }
  return { status: 'Invalid', reason: 'hard_expired' };
}

/** 严格遵循 spec/PROTOCOL.md 第 8.3 节：验签远程更新清单（支持可选冷密钥 artifact_sig 双签校验）。 */
export async function verifyUpdateManifest(signedManifest, ctx, keyRing) {
  if (typeof signedManifest !== 'string') {
    return { ok: false, reason: 'manifest_not_string' };
  }
  const parts = signedManifest.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'malformed_structure' };
  }
  const manifestBytes = b64urlDecode(parts[0]);
  const sigBytes = b64urlDecode(parts[1]);
  if (!manifestBytes || !sigBytes || sigBytes.byteLength !== 64) {
    return { ok: false, reason: 'decode_failed' };
  }

  let parsed;
  try {
    parsed = JSON.parse(utf8Decoder.decode(manifestBytes));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'payload_not_object' };
  }

  const kid = typeof parsed.kid === 'string' ? parsed.kid : '';
  const pubKeyB64 = keyRing[kid];
  if (!pubKeyB64) return { ok: false, reason: 'unknown_kid' };
  const publicKey = await importCachedPublicKey(pubKeyB64);
  if (!publicKey) return { ok: false, reason: 'invalid_public_key' };

  const sigOk = await globalThis.crypto.subtle.verify(
    { name: 'Ed25519' },
    publicKey,
    sigBytes,
    manifestBytes
  );
  if (!sigOk) return { ok: false, reason: 'bad_signature' };

  if (
    parsed.v !== PROTOCOL_VERSION ||
    parsed.iss !== PROTOCOL_ISSUER ||
    parsed.type !== UPDATE_MANIFEST_TYPE
  ) {
    return { ok: false, reason: 'invalid_manifest_header' };
  }
  if (parsed.app_id !== ctx.appId) return { ok: false, reason: 'app_mismatch' };
  if (parsed.platform !== ctx.platform) return { ok: false, reason: 'platform_mismatch' };

  const nowTs = ctx.nowTs ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(parsed.iat) || !Number.isInteger(parsed.exp) || nowTs > parsed.exp) {
    return { ok: false, reason: 'manifest_expired' };
  }

  const rel = parsed.eligible_release;
  if (rel !== null && rel !== undefined) {
    if (ctx.currentVersionCode !== undefined && rel.version_code <= ctx.currentVersionCode) {
      return { ok: false, reason: 'downgrade_rejected' };
    }
    if (
      ctx.localUpdatesUntil !== undefined &&
      ctx.localUpdatesUntil !== null &&
      rel.build_ts > ctx.localUpdatesUntil
    ) {
      return { ok: false, reason: 'exceeds_local_updates_until' };
    }
    const enforceCold = ctx.requireColdArtifactSig ?? ctx.releaseKeyRing !== undefined;
    if (enforceCold) {
      if (!ctx.releaseKeyRing) return { ok: false, reason: 'missing_release_key_ring' };
      const art = rel.artifact;
      if (!art?.artifact_kid || !art?.artifact_sig) {
        return { ok: false, reason: 'missing_cold_artifact_sig' };
      }
      const coldPubB64 = ctx.releaseKeyRing[art.artifact_kid];
      if (!coldPubB64) return { ok: false, reason: 'unknown_release_kid' };
      const coldKey = await importCachedPublicKey(coldPubB64);
      const coldSig = b64urlDecode(art.artifact_sig);
      if (!coldKey || !coldSig || coldSig.byteLength !== 64) {
        return { ok: false, reason: 'invalid_cold_artifact_sig_format' };
      }
      const canonical = [
        ARTIFACT_SIG_DOMAIN,
        parsed.app_id,
        rel.version,
        String(rel.version_code),
        String(rel.build_ts),
        parsed.platform,
        String(art.sha256).toLowerCase(),
        String(art.size_bytes),
      ].join('\n');
      const coldOk = await globalThis.crypto.subtle.verify(
        { name: 'Ed25519' },
        coldKey,
        coldSig,
        utf8Encoder.encode(canonical)
      );
      if (!coldOk) return { ok: false, reason: 'bad_cold_artifact_signature' };
    }
  }

  return { ok: true, manifest: parsed };
}

export class NomadKeyClientError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'NomadKeyClientError';
    this.code = code;
    this.status = status;
  }

  get isRevoked() {
    return this.status === 403 && this.code === 'ERR_LICENSE_REVOKED';
  }
}

/** 创建第三方应用快速接入客户端实例（激活/离线验签/静默续期/停用/远程更新双签验签/收银与续费链接）。 */
export function createNomadKeyClient(options) {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const appId = options.appId;
  const keyRing = { ...options.keyRing };
  const releaseKeyRing = options.releaseKeyRing ? { ...options.releaseKeyRing } : undefined;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function postJson(path, body) {
    const controller =
      typeof AbortController !== 'undefined' && timeoutMs > 0 ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchFn(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: controller?.signal,
      });
    } catch (err) {
      if (err && typeof err === 'object' && err.name === 'AbortError') {
        throw new NomadKeyClientError('ERR_TIMEOUT', `请求超时 (${timeoutMs}ms)`, 408);
      }
      throw new NomadKeyClientError(
        'ERR_NETWORK',
        err instanceof Error ? err.message : '网络请求失败',
        0
      );
    } finally {
      if (timer !== null) clearTimeout(timer);
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      const code = data.error_code ?? data.error?.code ?? 'ERR_NETWORK';
      const msg = data.message ?? data.error?.message ?? `HTTP ${res.status}`;
      throw new NomadKeyClientError(code, msg, res.status);
    }
    return data;
  }

  async function resolveDeviceHash(params) {
    if (params.deviceHash) return params.deviceHash;
    if (!params.machineId) {
      throw new NomadKeyClientError('ERR_INVALID_REQUEST', '必须提供 machineId 或 deviceHash', 400);
    }
    return computeDeviceHash(params.machineId, appId);
  }

  return {
    computeDeviceHash: (machineId) => computeDeviceHash(machineId, appId),

    /** 构造收银台链接（支持新购 / 老客续费 renew_updates / 增购席位 add_seats / 内嵌 embed=1）。 */
    buildCheckoutUrl(params = {}) {
      const url = new URL(`${baseUrl}/buy/${encodeURIComponent(appId)}`);
      if (params.planId) url.searchParams.set('plan', params.planId);
      if (params.email) url.searchParams.set('email', params.email);
      if (params.channelId) url.searchParams.set('channel', params.channelId);
      if (params.intent) url.searchParams.set('intent', params.intent);
      if (params.licenseKey) url.searchParams.set('license_key', params.licenseKey);
      if (params.embed) url.searchParams.set('embed', '1');
      return url.toString();
    },

    /** 核销激活码并立即在本地完成 Ed25519 离线验签确认。 */
    async activate(params) {
      const deviceHash = await resolveDeviceHash(params);
      const data = await postJson('/api/v1/activate', {
        app_id: appId,
        license_key: params.licenseKey.trim(),
        device_hash: deviceHash,
        device_name: params.deviceName,
        platform: params.platform,
        app_version: params.appVersion,
        app_build_ts: params.appBuildTs,
      });
      const verified = await verifyOfflineToken(
        data.token,
        {
          appId,
          deviceHash,
          appBuildTs: params.appBuildTs ?? data.server_ts ?? Math.floor(Date.now() / 1000),
          nowTs: data.server_ts ?? Math.floor(Date.now() / 1000),
        },
        keyRing
      );
      return { ...data, device_hash: deviceHash, verified };
    },

    /** 纯离线本地验签（启动秒级执行，零网络请求）。 */
    async verifyLocal(params) {
      const deviceHash = await resolveDeviceHash(params);
      return verifyOfflineToken(
        params.token,
        {
          appId,
          deviceHash,
          appBuildTs: params.appBuildTs,
          nowTs: params.nowTs ?? Math.floor(Date.now() / 1000),
          gracePeriodSecs: params.gracePeriodSecs,
          refreshHintSecs: params.refreshHintSecs,
        },
        keyRing
      );
    },

    /** 静默续期（两阶段买断冷静期满自动升级为 exp=null 永久离线凭证）。 */
    async refresh(params) {
      const deviceHash = await resolveDeviceHash(params);
      return postJson('/api/v1/refresh', {
        app_id: appId,
        token: params.token,
        device_hash: deviceHash,
        app_build_ts: params.appBuildTs,
      });
    },

    /** 主动停用当前设备并释放授权席位。 */
    async deactivate(params) {
      const deviceHash = await resolveDeviceHash(params);
      return postJson('/api/v1/deactivate', {
        app_id: appId,
        token: params.token,
        device_hash: deviceHash,
      });
    },

    /** 独立验签服务端返回的 signed_manifest（支持热清单 + 可选冷密钥双签校验）。 */
    verifyUpdateManifest(signedManifest, params) {
      return verifyUpdateManifest(
        signedManifest,
        {
          appId,
          platform: params.platform,
          nowTs: params.nowTs,
          currentVersionCode: params.currentVersionCode,
          localUpdatesUntil: params.localUpdatesUntil,
          releaseKeyRing: params.releaseKeyRing ?? releaseKeyRing,
          requireColdArtifactSig: params.requireColdArtifactSig,
        },
        keyRing
      );
    },

    /** 检查远程更新并自动执行 signed_manifest Ed25519 本地验签（返回 verifiedManifest）。 */
    async checkUpdate(params) {
      const deviceHash =
        params.deviceHash ??
        (params.machineId ? await computeDeviceHash(params.machineId, appId) : undefined);
      const data = await postJson('/api/v1/updates/check', {
        app_id: appId,
        current_version: params.currentVersion,
        current_version_code: params.currentVersionCode,
        current_build_ts: params.currentBuildTs,
        platform: params.platform,
        channel: params.channel ?? 'stable',
        device_hash: deviceHash,
        token: params.token,
      });
      const verifiedManifest =
        typeof data.signed_manifest === 'string'
          ? await verifyUpdateManifest(
              data.signed_manifest,
              {
                appId,
                platform: params.platform,
                nowTs: params.nowTs ?? Math.floor(Date.now() / 1000),
                currentVersionCode: params.currentVersionCode,
                localUpdatesUntil: params.localUpdatesUntil,
                releaseKeyRing: params.releaseKeyRing ?? releaseKeyRing,
                requireColdArtifactSig: params.requireColdArtifactSig,
              },
              keyRing
            )
          : { ok: false, reason: 'missing_signed_manifest' };
      return { ...data, verifiedManifest };
    },
  };
}
