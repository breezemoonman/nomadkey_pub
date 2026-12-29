/**
 * NomadKey v1.0 远程更新清单（含离线冷签名 artifact_sig）黄金测试向量生成与自检模块
 */

import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

const ARTIFACT_SIG_DOMAIN = 'nomadkey:artifact:v1';

function buildArtifactCanonicalMessage(input) {
  return encoder.encode(
    [
      ARTIFACT_SIG_DOMAIN,
      input.app_id,
      input.version,
      String(input.version_code),
      String(input.build_ts),
      input.platform,
      input.sha256.toLowerCase(),
      String(input.size_bytes),
    ].join('\n')
  );
}

/**
 * 严格遵循 spec/PROTOCOL.md 第 8.3 节的参考更新清单双签验签实现，用于在生成后自检全部向量。
 */
export async function referenceVerifyUpdateManifest(
  signedManifest,
  ctx,
  keyRings,
  releaseKeyRings,
  b64urlDecode
) {
  if (typeof signedManifest !== 'string') return { ok: false, reason: 'manifest_not_string' };
  const parts = signedManifest.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'malformed_structure' };
  }
  const manifestBytes = b64urlDecode(parts[0]);
  const sigBytes = b64urlDecode(parts[1]);
  if (!manifestBytes || !sigBytes || sigBytes.length !== 64) {
    return { ok: false, reason: 'decode_failed' };
  }
  let manifest;
  try {
    manifest = JSON.parse(decoder.decode(manifestBytes));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'payload_not_object' };
  }

  const ring = keyRings[ctx.key_ring_id];
  const pubB64 = ring && typeof manifest.kid === 'string' ? ring[manifest.kid] : null;
  if (!pubB64) return { ok: false, reason: 'unknown_kid' };
  const pubKey = await subtle.importKey('raw', b64urlDecode(pubB64), 'Ed25519', false, ['verify']);
  const sigOk = await subtle.verify('Ed25519', pubKey, sigBytes, manifestBytes);
  if (!sigOk) return { ok: false, reason: 'bad_signature' };

  if (manifest.v !== 1 || manifest.iss !== 'nomadkey' || manifest.type !== 'update_manifest') {
    return { ok: false, reason: 'invalid_manifest_header' };
  }
  if (manifest.app_id !== ctx.app_id) return { ok: false, reason: 'app_mismatch' };
  if (manifest.platform !== ctx.platform) return { ok: false, reason: 'platform_mismatch' };
  if (!Number.isInteger(manifest.iat) || !Number.isInteger(manifest.exp) || ctx.now_ts > manifest.exp) {
    return { ok: false, reason: 'manifest_expired' };
  }

  const rel = manifest.eligible_release;
  if (rel !== null && rel !== undefined) {
    if (ctx.current_version_code !== undefined && rel.version_code <= ctx.current_version_code) {
      return { ok: false, reason: 'downgrade_rejected' };
    }
    if (ctx.local_updates_until !== undefined && ctx.local_updates_until !== null && rel.build_ts > ctx.local_updates_until) {
      return { ok: false, reason: 'exceeds_local_updates_until' };
    }
    if (ctx.release_key_ring_id) {
      const coldRing = releaseKeyRings[ctx.release_key_ring_id];
      const art = rel.artifact;
      if (!art?.artifact_kid || !art?.artifact_sig) {
        return { ok: false, reason: 'missing_cold_artifact_sig' };
      }
      const coldPubB64 = coldRing?.[art.artifact_kid];
      if (!coldPubB64) return { ok: false, reason: 'unknown_release_kid' };
      const coldSig = b64urlDecode(art.artifact_sig);
      if (!coldSig || coldSig.length !== 64) {
        return { ok: false, reason: 'invalid_cold_artifact_sig_format' };
      }
      const coldKey = await subtle.importKey('raw', b64urlDecode(coldPubB64), 'Ed25519', false, ['verify']);
      const msg = buildArtifactCanonicalMessage({
        app_id: manifest.app_id,
        version: rel.version,
        version_code: rel.version_code,
        build_ts: rel.build_ts,
        platform: manifest.platform,
        sha256: art.sha256,
        size_bytes: art.size_bytes,
      });
      const coldOk = await subtle.verify('Ed25519', coldKey, coldSig, msg);
      if (!coldOk) return { ok: false, reason: 'bad_cold_artifact_signature' };
    }
  }

  return { ok: true, eligible_version: rel?.version ?? null };
}

export async function generateUpdateManifestVectors(params) {
  const {
    baseTs,
    daySecs,
    appAK1,
    appARelC1,
    tokValidActive,
    keyRings,
    b64urlEncode,
    b64urlDecode,
    signRawPayloadUtf8,
  } = params;

  const releaseKeyRings = {
    app_a: {
      rel_c1: appARelC1.publicKeyB64Url,
    },
  };

  const sampleSha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const buildTs = baseTs + 15 * daySecs;
  const canonicalMsg = buildArtifactCanonicalMessage({
    app_id: 'app_a',
    version: '1.5.0',
    version_code: 10500,
    build_ts: buildTs,
    platform: 'windows-x64',
    sha256: sampleSha256,
    size_bytes: 18452910,
  });
  const coldSigBuf = await subtle.sign('Ed25519', appARelC1.privateKey, canonicalMsg);
  const coldSigB64 = b64urlEncode(new Uint8Array(coldSigBuf));

  const badColdSigBytes = b64urlDecode(coldSigB64);
  badColdSigBytes[badColdSigBytes.length - 1] ^= 0x01;
  const badColdSigB64 = b64urlEncode(badColdSigBytes);

  const makeManifestPayload = (artifactSig) => ({
    v: 1,
    iss: 'nomadkey',
    type: 'update_manifest',
    kid: 'k1',
    app_id: 'app_a',
    channel: 'stable',
    platform: 'windows-x64',
    iat: baseTs + 20 * daySecs,
    exp: baseTs + 20 * daySecs + 3600,
    force_min_version: '1.0.0',
    eligible_release: {
      version: '1.5.0',
      version_code: 10500,
      build_ts: buildTs,
      is_bridge_release: true,
      mandatory: false,
      release_notes: 'Bridge release with offline cold artifact signature.',
      published_at: buildTs + 600,
      artifact: {
        urls: ['https://dl.example.com/app_a/1.5.0/app_a-1.5.0-x64.exe'],
        sha256: sampleSha256,
        size_bytes: 18452910,
        installer_type: 'nsis',
        artifact_kid: 'rel_c1',
        artifact_sig: artifactSig,
      },
    },
    latest_release: null,
  });

  const signedManifestValid = await signRawPayloadUtf8(
    JSON.stringify(makeManifestPayload(coldSigB64)),
    appAK1.privateKey
  );
  const signedManifestBadCold = await signRawPayloadUtf8(
    JSON.stringify(makeManifestPayload(badColdSigB64)),
    appAK1.privateKey
  );

  const updateManifestCases = [
    {
      id: 'valid_manifest_with_cold_sig',
      description: '有效远程更新清单（热密钥清单签名 + 离线冷密钥 artifact_sig 双签均通过）',
      verify_context: {
        key_ring_id: 'app_a',
        release_key_ring_id: 'app_a',
        app_id: 'app_a',
        platform: 'windows-x64',
        current_version_code: 10200,
        local_updates_until: baseTs + 365 * daySecs,
        now_ts: baseTs + 20 * daySecs + 300,
      },
      signed_manifest: signedManifestValid,
      expected: { ok: true, eligible_version: '1.5.0' },
    },
    {
      id: 'invalid_manifest_expired',
      description: '更新清单超过短期 exp 有效期，防止攻击者重放已撤回的旧清单',
      verify_context: {
        key_ring_id: 'app_a',
        release_key_ring_id: 'app_a',
        app_id: 'app_a',
        platform: 'windows-x64',
        current_version_code: 10200,
        local_updates_until: baseTs + 365 * daySecs,
        now_ts: baseTs + 20 * daySecs + 7200,
      },
      signed_manifest: signedManifestValid,
      expected: { ok: false, reason: 'manifest_expired' },
    },
    {
      id: 'invalid_manifest_downgrade',
      description: '目标版本 version_code 不高于当前已安装版本，必须防降级拦截',
      verify_context: {
        key_ring_id: 'app_a',
        release_key_ring_id: 'app_a',
        app_id: 'app_a',
        platform: 'windows-x64',
        current_version_code: 10500,
        local_updates_until: baseTs + 365 * daySecs,
        now_ts: baseTs + 20 * daySecs + 300,
      },
      signed_manifest: signedManifestValid,
      expected: { ok: false, reason: 'downgrade_rejected' },
    },
    {
      id: 'invalid_manifest_cross_protocol_license_token',
      description: '拿合法签名的离线授权凭证冒充更新清单，必须因缺少 type="update_manifest" 被拒',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        platform: 'windows-x64',
        current_version_code: 10000,
        now_ts: baseTs + 20 * daySecs + 300,
      },
      signed_manifest: tokValidActive,
      expected: { ok: false, reason: 'invalid_manifest_header' },
    },
    {
      id: 'invalid_manifest_bad_cold_sig',
      description: '热密钥清单签名合法但离线冷签名 artifact_sig 翻转 1 比特，必须拦截供应链投毒',
      verify_context: {
        key_ring_id: 'app_a',
        release_key_ring_id: 'app_a',
        app_id: 'app_a',
        platform: 'windows-x64',
        current_version_code: 10200,
        local_updates_until: baseTs + 365 * daySecs,
        now_ts: baseTs + 20 * daySecs + 300,
      },
      signed_manifest: signedManifestBadCold,
      expected: { ok: false, reason: 'bad_cold_artifact_signature' },
    },
  ];

  for (const tc of updateManifestCases) {
    const actual = await referenceVerifyUpdateManifest(
      tc.signed_manifest,
      tc.verify_context,
      keyRings,
      releaseKeyRings,
      b64urlDecode
    );
    const okMatch = actual.ok === tc.expected.ok;
    const verMatch =
      tc.expected.eligible_version === undefined ||
      actual.eligible_version === tc.expected.eligible_version;
    const reasonMatch =
      tc.expected.reason === undefined || actual.reason === tc.expected.reason;
    if (!okMatch || !verMatch || !reasonMatch) {
      throw new Error(
        `更新清单黄金向量自检失败 [${tc.id}]: 期望 ${JSON.stringify(tc.expected)}，实际 ${JSON.stringify(actual)}`
      );
    }
  }

  return { releaseKeyRings, updateManifestCases };
}
