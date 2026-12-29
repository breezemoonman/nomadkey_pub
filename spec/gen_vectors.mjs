#!/usr/bin/env node
/**
 * NomadKey v1.0 黄金测试向量生成与契约自检脚本（零第三方依赖）
 *
 * 运行要求: Node.js >= 20（使用与 Cloudflare Workers 100% 一致的原生 Web Crypto Ed25519）
 *
 * 用法:
 *   node spec/gen_vectors.mjs          # 生成并自检 spec/vectors.json
 *   node spec/gen_vectors.mjs --check  # CI 漂移校验：核对现有 spec/vectors.json 是否与规范完全一致
 */

import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { generateUpdateManifestVectors } from './gen_manifest_vectors.mjs';

const { subtle } = webcrypto;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUTPUT_PATH = path.join(__dirname, 'vectors.json');

const SPEC_VERSION = '1.0';
const GRACE_PERIOD_SECS = 7 * 86_400; // 604800 秒
const REFRESH_HINT_SECS = 7 * 86_400;

// 固定基准时间（UTC 2025-12-13 16:00:00），确保向量在任何年份测试均确定性通过
const BASE_TS = 1765641600;
const DAY = 86_400;
const YEAR_2099_TS = 4070908800;

// 仅用于生成黄金测试向量的公开固定 32 字节测试私钥种子（严禁用于任何真实生产应用）
const TEST_SEEDS = Object.freeze({
  app_a_k1: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
  app_a_k2: '2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40',
  app_b_k1: 'a1a2a3a4a5a6a7a8a9aaabacadaeafb0b1b2b3b4b5b6b7b8b9babbbcbdbebfc0',
  app_a_rel_c1: 'b1b2b3b4b5b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0',
});

// RFC 8410 Ed25519 PKCS#8 DER 固定 16 字节前缀 + 32 字节原始种子
const ED25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function b64urlEncode(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function b64urlDecode(str) {
  if (typeof str !== 'string' || str.length === 0 || !/^[A-Za-z0-9\-_]+$/.test(str)) {
    return null;
  }
  const padLen = (4 - (str.length % 4)) % 4;
  if (padLen === 3) return null;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen);
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

async function sha256Hex(text) {
  const digest = await subtle.digest('SHA-256', encoder.encode(text));
  return Buffer.from(digest).toString('hex');
}

async function importDeterministicKeyPair(seedHex) {
  const seedBytes = Uint8Array.from(Buffer.from(seedHex, 'hex'));
  if (seedBytes.length !== 32) {
    throw new Error('Ed25519 私钥种子必须为 32 字节');
  }

  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + seedBytes.length);
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(seedBytes, ED25519_PKCS8_PREFIX.length);

  const privateKey = await subtle.importKey('pkcs8', pkcs8, 'Ed25519', true, ['sign']);
  const jwk = await subtle.exportKey('jwk', privateKey);
  if (!jwk.x) {
    throw new Error('从 Ed25519 私钥导出 JWK 公钥坐标 x 失败');
  }

  const publicKeyRaw = b64urlDecode(jwk.x);
  if (!publicKeyRaw || publicKeyRaw.length !== 32) {
    throw new Error('Ed25519 原始公钥长度必须为 32 字节');
  }

  const publicKey = await subtle.importKey('raw', publicKeyRaw, 'Ed25519', true, ['verify']);
  return {
    privateKey,
    publicKey,
    publicKeyB64Url: b64urlEncode(publicKeyRaw),
  };
}

async function signRawPayloadUtf8(rawPayloadStr, privateKey) {
  const payloadBytes = encoder.encode(rawPayloadStr);
  const sigBuf = await subtle.sign('Ed25519', privateKey, payloadBytes);
  return `${b64urlEncode(payloadBytes)}.${b64urlEncode(new Uint8Array(sigBuf))}`;
}

/**
 * 严格遵循 spec/PROTOCOL.md 第 5 节的参考离线验签实现，用于在生成后自检全部向量。
 */
async function referenceVerifyToken(token, ctx, keyRings) {
  if (typeof token !== 'string') {
    return { status: 'Invalid', reason: 'token_not_string' };
  }

  const parts = token.trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { status: 'Invalid', reason: 'malformed_structure' };
  }

  const payloadBytes = b64urlDecode(parts[0]);
  const sigBytes = b64urlDecode(parts[1]);
  if (!payloadBytes || !sigBytes || sigBytes.length !== 64) {
    return { status: 'Invalid', reason: 'decode_failed' };
  }

  let payload;
  try {
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { status: 'Invalid', reason: 'invalid_json' };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'Invalid', reason: 'payload_not_object' };
  }

  const ring = keyRings[ctx.key_ring_id];
  const pubKeyB64 = ring && typeof payload.kid === 'string' ? ring[payload.kid] : null;
  if (!pubKeyB64) {
    return { status: 'Invalid', reason: 'unknown_kid' };
  }

  const pubRaw = b64urlDecode(pubKeyB64);
  const pubKey = await subtle.importKey('raw', pubRaw, 'Ed25519', false, ['verify']);
  // 严格对原始 payloadBytes 字节验签，严禁对 JSON.stringify(payload) 验签
  const sigOk = await subtle.verify('Ed25519', pubKey, sigBytes, payloadBytes);
  if (!sigOk) {
    return { status: 'Invalid', reason: 'bad_signature' };
  }

  if (payload.v !== 1 || payload.iss !== 'nomadkey') {
    return { status: 'Invalid', reason: 'bad_version_or_issuer' };
  }
  if (payload.type !== undefined) {
    return { status: 'Invalid', reason: 'unexpected_non_license_token' };
  }
  if (payload.app_id !== ctx.app_id) {
    return { status: 'Invalid', reason: 'app_mismatch' };
  }
  if (payload.device_hash !== ctx.device_hash) {
    return { status: 'Invalid', reason: 'device_mismatch' };
  }
  if (
    !['perpetual', 'subscription', 'trial'].includes(payload.license_mode) ||
    typeof payload.tier !== 'string' ||
    payload.tier.length === 0 ||
    typeof payload.lic_id !== 'string' ||
    payload.lic_id.length === 0 ||
    !Number.isInteger(payload.iat) ||
    payload.iat <= 0
  ) {
    return { status: 'Invalid', reason: 'invalid_claims' };
  }

  // 永久回退：版本更新权校验
  if (payload.updates_until !== null && payload.updates_until !== undefined) {
    if (!Number.isInteger(payload.updates_until)) {
      return { status: 'Invalid', reason: 'invalid_updates_until' };
    }
    if (ctx.app_build_ts > payload.updates_until) {
      return { status: 'UpdateExpired', tier: payload.tier, needs_refresh: false };
    }
  }

  // 永久买断真·离线永久分支
  if (payload.exp === null) {
    if (payload.license_mode !== 'perpetual') {
      return { status: 'Invalid', reason: 'null_exp_forbidden_for_non_perpetual' };
    }
    return { status: 'Active', tier: payload.tier, needs_refresh: false };
  }

  if (!Number.isInteger(payload.exp)) {
    return { status: 'Invalid', reason: 'invalid_exp_type' };
  }

  if (ctx.now_ts <= payload.exp) {
    return {
      status: 'Active',
      tier: payload.tier,
      needs_refresh: ctx.now_ts >= payload.iat + REFRESH_HINT_SECS,
    };
  }

  if (ctx.now_ts <= payload.exp + GRACE_PERIOD_SECS) {
    return { status: 'GracePeriod', tier: payload.tier, needs_refresh: true };
  }

  return { status: 'Invalid', reason: 'hard_expired' };
}

async function generateVectorsDocument() {
  const appAK1 = await importDeterministicKeyPair(TEST_SEEDS.app_a_k1);
  const appAK2 = await importDeterministicKeyPair(TEST_SEEDS.app_a_k2);
  const appBK1 = await importDeterministicKeyPair(TEST_SEEDS.app_b_k1);
  const appARelC1 = await importDeterministicKeyPair(TEST_SEEDS.app_a_rel_c1);

  const keyRings = {
    app_a: {
      k1: appAK1.publicKeyB64Url,
      k2: appAK2.publicKeyB64Url,
    },
    app_b: {
      k1: appBK1.publicKeyB64Url,
    },
  };

  const machineId1 = '7C9E6679-7425-40DE-944B-E07FC1F90AE7';
  const machineId2 = '2B1A4410-9F88-4C31-A812-55CC991100EE';

  const deviceHashA1 = await sha256Hex(`${machineId1}:app_a`);
  const deviceHashA2 = await sha256Hex(`${machineId2}:app_a`);
  const deviceHashB1 = await sha256Hex(`${machineId1}:app_b`);

  const basePayload = (overrides = {}) => ({
    v: 1,
    iss: 'nomadkey',
    kid: 'k1',
    app_id: 'app_a',
    lic_id: 'LIC_01JFK8A9B2C3D4E5',
    license_mode: 'subscription',
    tier: 'pro',
    device_hash: deviceHashA1,
    iat: BASE_TS,
    exp: BASE_TS + 30 * DAY,
    updates_until: null,
    ...overrides,
  });

  // 1. 标准有效租约凭证
  const tokValidActive = await signRawPayloadUtf8(
    JSON.stringify(basePayload()),
    appAK1.privateKey
  );

  // 2. 非规范格式 JSON（乱序键 + 多余空格 + 换行），专门测试客户端是否对原始字节验签
  const nonCanonicalJson =
    '{\n  "tier" : "pro" ,  "exp": ' +
    String(BASE_TS + 30 * DAY) +
    ', "updates_until": null, "app_id":"app_a", "v": 1, "iss": "nomadkey", ' +
    '"kid": "k1", "lic_id": "LIC_01JFK8A9B2C3D4E5", "license_mode": "subscription", ' +
    `"device_hash": "${deviceHashA1}", "iat": ${BASE_TS} }`;
  const tokNonCanonical = await signRawPayloadUtf8(nonCanonicalJson, appAK1.privateKey);

  // 3. 含未来未知扩展字段 + 使用轮换密钥 k2 签发
  const tokUnknownFieldsK2 = await signRawPayloadUtf8(
    JSON.stringify(
      basePayload({
        kid: 'k2',
        seat_count: 5,
        future_ext: { offline_audit: true, tags: ['vip'] },
      })
    ),
    appAK2.privateKey
  );

  // 4. 宽限期与硬过期共用同一张有效签名凭证（改变验证时间 now_ts）
  const tokExpirable = tokValidActive;

  // 5. 篡改载荷（tier 改为 enterprise，保留原签名）
  const [origPayloadB64, origSigB64] = tokValidActive.split('.');
  const tamperedPayloadBytes = encoder.encode(
    JSON.stringify(basePayload({ tier: 'enterprise' }))
  );
  const tokTamperedPayload = `${b64urlEncode(tamperedPayloadBytes)}.${origSigB64}`;

  // 6. 篡改签名（翻转最后一个字节的最低位）
  const flippedSig = b64urlDecode(origSigB64);
  flippedSig[flippedSig.length - 1] ^= 0x01;
  const tokTamperedSig = `${origPayloadB64}.${b64urlEncode(flippedSig)}`;

  // 7. 真·离线永久买断凭证（exp=null, updates_until=null）
  const tokPerpetualForever = await signRawPayloadUtf8(
    JSON.stringify(
      basePayload({
        license_mode: 'perpetual',
        exp: null,
        updates_until: null,
      })
    ),
    appAK1.privateKey
  );

  // 8. 永久回退买断凭证（exp=null, updates_until 设在基准时间 + 365 天）
  const tokPerpetualFallbackOk = await signRawPayloadUtf8(
    JSON.stringify(
      basePayload({
        license_mode: 'perpetual',
        exp: null,
        updates_until: BASE_TS + 365 * DAY,
      })
    ),
    appAK1.privateKey
  );

  // 9. 永久回退但版本过新（updates_until 早于当前客户端构建时间）
  const tokPerpetualBuildTooNew = await signRawPayloadUtf8(
    JSON.stringify(
      basePayload({
        license_mode: 'perpetual',
        exp: null,
        updates_until: BASE_TS - 30 * DAY,
      })
    ),
    appAK1.privateKey
  );

  // 10. 安全回归：非买断模式携带 exp=null（即便签名合法也必须被客户端拒绝）
  const tokIllegalNullExp = await signRawPayloadUtf8(
    JSON.stringify(
      basePayload({
        license_mode: 'subscription',
        exp: null,
      })
    ),
    appAK1.privateKey
  );

  // 11. 安全回归：跨协议域混淆（合法签名载荷携带 type="update_manifest"，严禁当作授权凭证接受）
  const tokDomainConfusion = await signRawPayloadUtf8(
    JSON.stringify(
      basePayload({
        type: 'update_manifest',
        license_mode: 'perpetual',
        exp: null,
      })
    ),
    appAK1.privateKey
  );

  const cases = [
    {
      id: 'valid_active',
      description: '标准有效凭证，当前时间早于 exp 且未满 7 天续期提示阈值',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 2 * DAY,
      },
      token: tokValidActive,
      expected: { status: 'Active', tier: 'pro', needs_refresh: false },
    },
    {
      id: 'valid_non_canonical_json',
      description: '乱序键与多余空白字符的原始字节签名，防止客户端先反序列化再重拼 JSON 验签',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 10 * DAY,
      },
      token: tokNonCanonical,
      expected: { status: 'Active', tier: 'pro', needs_refresh: true },
    },
    {
      id: 'valid_unknown_fields_and_kid_rotation',
      description: '携带未来未知扩展字段且由轮换密钥 k2 签发，验证向后兼容与多密钥环',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokUnknownFieldsK2,
      expected: { status: 'Active', tier: 'pro', needs_refresh: false },
    },
    {
      id: 'valid_grace_period',
      description: '超过 exp 但处于 7 天离线宽限期内（过期后第 3 天）',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 33 * DAY,
      },
      token: tokExpirable,
      expected: { status: 'GracePeriod', tier: 'pro', needs_refresh: true },
    },
    {
      id: 'invalid_hard_expired',
      description: '超过 exp + 7 天宽限期（过期后第 8 天），必须硬拦截',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 38 * DAY,
      },
      token: tokExpirable,
      expected: { status: 'Invalid' },
    },
    {
      id: 'invalid_tampered_payload',
      description: '篡改载荷内 tier 为 enterprise 但保留原签名，必须验签失败',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokTamperedPayload,
      expected: { status: 'Invalid' },
    },
    {
      id: 'invalid_tampered_sig',
      description: '合法载荷但签名翻转 1 比特，必须验签失败',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokTamperedSig,
      expected: { status: 'Invalid' },
    },
    {
      id: 'invalid_app_mismatch',
      description: '用应用 A 私钥签发的凭证丢给应用 B 客户端验签，验证物理跨应用隔离',
      verify_context: {
        key_ring_id: 'app_b',
        app_id: 'app_b',
        device_hash: deviceHashB1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokValidActive,
      expected: { status: 'Invalid' },
    },
    {
      id: 'invalid_device_mismatch',
      description: '将合法凭证复制到另一台硬件指纹不同的电脑，必须拒绝',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA2,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokValidActive,
      expected: { status: 'Invalid' },
    },
    {
      id: 'valid_perpetual_forever',
      description: '真·离线永久买断（exp=null, updates_until=null），在 2099 年断网仍返回 Active 且无需续期',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS + 180 * DAY,
        now_ts: YEAR_2099_TS,
      },
      token: tokPerpetualForever,
      expected: { status: 'Active', tier: 'pro', needs_refresh: false },
    },
    {
      id: 'valid_perpetual_fallback_ok',
      description: '永久回退买断（exp=null, 客户端构建时间早于 updates_until），在 2099 年仍永久可用',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS + 100 * DAY,
        now_ts: YEAR_2099_TS,
      },
      token: tokPerpetualFallbackOk,
      expected: { status: 'Active', tier: 'pro', needs_refresh: false },
    },
    {
      id: 'invalid_perpetual_build_too_new',
      description: '永久回退买断但用户安装了超过 updates_until 的新大版本，返回 UpdateExpired',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 10 * DAY,
      },
      token: tokPerpetualBuildTooNew,
      expected: { status: 'UpdateExpired', tier: 'pro', needs_refresh: false },
    },
    {
      id: 'invalid_non_perpetual_null_exp',
      description: '非买断模式（subscription）携带 exp=null，即便签名有效也必须拒绝',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokIllegalNullExp,
      expected: { status: 'Invalid' },
    },
    {
      id: 'invalid_non_license_type_domain_confusion',
      description: '跨协议域混淆攻击：携带 type="update_manifest" 的合法签名载荷严禁当作离线授权凭证通过',
      verify_context: {
        key_ring_id: 'app_a',
        app_id: 'app_a',
        device_hash: deviceHashA1,
        app_build_ts: BASE_TS,
        now_ts: BASE_TS + 1 * DAY,
      },
      token: tokDomainConfusion,
      expected: { status: 'Invalid' },
    },
  ];

  // 自检：使用规范参考实现跑通全部 14 条离线授权向量，确保产出零错误
  for (const tc of cases) {
    const actual = await referenceVerifyToken(tc.token, tc.verify_context, keyRings);
    const statusOk = actual.status === tc.expected.status;
    const tierOk = tc.expected.tier === undefined || actual.tier === tc.expected.tier;
    const refreshOk =
      tc.expected.needs_refresh === undefined ||
      actual.needs_refresh === tc.expected.needs_refresh;

    if (!statusOk || !tierOk || !refreshOk) {
      throw new Error(
        `黄金向量自检失败 [${tc.id}]: 期望 ${JSON.stringify(tc.expected)}，实际 ${JSON.stringify(actual)}`
      );
    }
  }

  const { releaseKeyRings, updateManifestCases } = await generateUpdateManifestVectors({
    baseTs: BASE_TS,
    daySecs: DAY,
    appAK1,
    appARelC1,
    tokValidActive,
    keyRings,
    b64urlEncode,
    b64urlDecode,
    signRawPayloadUtf8,
  });

  return {
    spec_version: SPEC_VERSION,
    algorithm: 'Ed25519',
    public_key_encoding: 'raw_32bytes_base64url_nopad',
    grace_period_secs: GRACE_PERIOD_SECS,
    fingerprint_vectors: [
      {
        platform_machine_id: machineId1,
        app_id: 'app_a',
        expected_device_hash: deviceHashA1,
      },
      {
        platform_machine_id: machineId1,
        app_id: 'app_b',
        expected_device_hash: deviceHashB1,
      },
    ],
    key_rings: keyRings,
    release_key_rings: releaseKeyRings,
    cases,
    update_manifest_cases: updateManifestCases,
  };
}

async function main() {
  const checkMode = process.argv.includes('--check');
  const doc = await generateVectorsDocument();
  const formatted = JSON.stringify(doc, null, 2) + '\n';

  if (checkMode) {
    if (!fs.existsSync(OUTPUT_PATH)) {
      console.error(`❌ 缺少黄金测试向量文件: ${OUTPUT_PATH}`);
      process.exit(1);
    }
    const existing = fs.readFileSync(OUTPUT_PATH, 'utf8').replace(/\r\n/g, '\n');
    if (existing !== formatted) {
      console.error('❌ spec/vectors.json 与 gen_vectors.mjs 产出不一致，请重新运行 node spec/gen_vectors.mjs');
      process.exit(1);
    }
    console.log(
      `✅ spec/vectors.json 契约漂移校验通过（共 ${doc.cases.length} 条授权用例 + ${doc.fingerprint_vectors.length} 条指纹用例 + ${doc.update_manifest_cases.length} 条更新清单用例）。`
    );
    return;
  }

  fs.writeFileSync(OUTPUT_PATH, formatted, 'utf8');
  console.log(`✅ 已生成并自检通过 ${OUTPUT_PATH}`);
  console.log(`   - 跨语言指纹向量: ${doc.fingerprint_vectors.length} 条`);
  console.log(`   - 离线验签黄金向量: ${doc.cases.length} 条（含永久买断、密钥轮换与跨协议域隔离）`);
  console.log(`   - 更新清单黄金向量: ${doc.update_manifest_cases.length} 条（含离线冷签名双签与防降级）`);
}

main().catch((err) => {
  console.error('❌ 黄金向量生成失败:', err);
  process.exit(1);
});
