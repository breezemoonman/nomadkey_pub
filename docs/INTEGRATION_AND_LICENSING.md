# NomadKey 第三方应用接入与离线授权完整开发指南

> 适用版本：**v1.0.0（协议 v1.0 Frozen）**  
> 底层规范参照：[`spec/PROTOCOL.md`](../spec/PROTOCOL.md) · [`spec/openapi.yaml`](../spec/openapi.yaml) · [`spec/vectors.json`](../spec/vectors.json)  
> AI 编程助手开箱提示词：[`docs/AI_INTEGRATION_PROMPTS.md`](AI_INTEGRATION_PROMPTS.md)（按功能 / 全功能 / 8 大开发语言定制）

本文档面向需要接入 NomadKey 的第三方软件开发者（桌面应用、CLI 工具、插件、IDE 扩展、独立 SaaS 客户端等），完整覆盖**授权模式选型、离线验签算法、多语言实战代码、收银台内嵌与续费/增购闭环、远程更新联动、支付 Webhook 对接、已发布应用重新授权与两阶段平滑密钥轮换**以及上线前强制验收清单。

---

## 目录

1. [授权核心理念与商业模式选型](#1-授权核心理念与商业模式选型)
2. [接入前准备与设备指纹规范](#2-接入前准备与设备指纹规范)
3. [授权全生命周期流程与离线验签规则](#3-授权全生命周期流程与离线验签规则)
4. [多语言客户端完整接入实战](#4-多语言客户端完整接入实战)
5. [收银台接入：新购、内嵌模式、老客续费与增购席位](#5-收银台接入新购内嵌模式老客续费与增购席位)
6. [远程更新与 Tauri v2 Updater 接入](#6-远程更新与-tauri-v2-updater-接入)
7. [已发布应用如何重新授权与两阶段平滑密钥轮换](#7-已发布应用如何重新授权与两阶段平滑密钥轮换)
8. [第三方支付网关 Webhook 回调接入规范](#8-第三方支付网关-webhook-回调接入规范)
9. [冻结接口速查与错误码处理矩阵](#9-冻结接口速查与错误码处理矩阵)
10. [客户端上线前强制验收清单](#10-客户端上线前强制验收清单)

---

## 1. 授权核心理念与商业模式选型

NomadKey 的授权体系建立在 **非对称密码学（Ed25519）** 之上，客户端**不内置私钥、不内置 AppSecret、不强依赖专有 SDK**：
- **应用级信任根（`APP_ID` + `KEY_RING`）**：写死在客户端编译产物中，用来验证离线凭证确实由你的 NomadKey 服务端签发。
- **用户级激活码（`license_key`）**：如 `NK-XWPRO-7K9M-3X2P-8Q4W-9D2F`，买家付款后获得，用于首次联网核销并绑定设备槽位。
- **离线授权凭证（`token`，建议本地保存为 `license.dat`）**：服务端签发的两段式字符串 `<Base64Url(PayloadBytes)>.<Base64Url(SignatureBytes)>`，客户端冷启动时纯本地 0 网络延迟验签。

### 支持的 5 种授权策略对照

| 授权模式 (`license_mode`) | 离线策略 (`offline_policy`) | 签发 `exp` 行为 | 适用商业场景 |
| :--- | :--- | :--- | :--- |
| `perpetual` | `forever` | 首次激活即签发 `exp: null` | **真·离线永久买断**：激活后彻底断网、修改系统时间、哪怕服务器关停仍永久可用。 |
| `perpetual` | `two_stage_forever`（**推荐默认**） | 订单冷静期（默认 7 天）内签发短期凭证（默认 14 天）；满期后首次 `/refresh` 自动升级为 `exp: null` | 兼顾“7 天无理由退款吊销窗口”与“过冷静期真永久离线”的最佳平衡。 |
| `perpetual` | `lease_180d` | 每次签发 `iat + 180 天`（含 7 天宽限期），无总到期日 | 需要保留长期可控吊销能力，同时允许半年完全离线使用的买断软件。 |
| `perpetual` + `updates_months` | 配合上述任意策略 | `updates_until` 设为购买时间 + N 个月 | **JetBrains 式永久回退买断**：`APP_BUILD_TS <= updates_until` 的老版本永久可用；更新版本引导用户续费更新权。 |
| `subscription` / `trial` | `lease_30d` | 每次签发 `min(订阅到期日, iat + 30 天)` | 按月/按年订阅制或限时试用（严格禁止签发 `exp: null`）。 |

---

## 2. 接入前准备与设备指纹规范

### 2.1 在控制台获取应用信任根
1. 登录 `/admin` → **「应用中心」** → 注册应用（如 `id: "my_app"`，`key_prefix: "MYAPP"`）。
2. 进入该应用详情 → **「密钥与接入」**，记录：
   - **API 生产域名**（强烈建议绑定自有域名如 `https://license.yourdomain.com`，严禁将临时 `*.workers.dev` 硬编码进已分发客户端）
   - **`APP_ID`**：例如 `"my_app"`
   - **`KEY_RING`**：例如 `{ "k1": "32字节原始Ed25519公钥的Base64Url" }`
   - **`APP_BUILD_TS`**：客户端每次编译打包时注入的 10 位 UTC Unix 秒级时间戳常量

### 2.2 跨平台设备指纹计算公式（`device_hash`）
所有平台必须严格按如下公式计算 **64 位全小写十六进制字符串**（正则 `^[0-9a-f]{64}$`）：

```text
device_hash = lowercase_hex(SHA-256(platform_machine_id + ":" + app_id))
```

| 操作系统 | 推荐稳定硬件 ID 来源 (`platform_machine_id`) | 严禁使用的不稳定标识 |
| :--- | :--- | :--- |
| **Windows** | 注册表 `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`（去除首尾空白与 `{}`） | 网卡 MAC（插拔扩展坞/VPN 会变）、局域网 IP、计算机名 |
| **macOS** | `ioreg -rd1 -c IOPlatformExpertDevice` 中的 `IOPlatformUUID` | 动态主机名、Wi-Fi MAC |
| **Linux** | `/etc/machine-id`（不存在时回退 `/var/lib/dbus/machine-id`） | 容器临时 IP、环境变量 |

> **为什么拼接 `":" + app_id`？** 确保同一台电脑上不同应用的设备指纹彼此隔离，保护终端用户隐私，同时防止跨应用重放。

---

## 3. 授权全生命周期流程与离线验签规则

```mermaid
sequenceDiagram
  autonumber
  participant User as 终端用户
  participant App as 第三方客户端内核
  participant Server as NomadKey 服务端

  Note over User,App: 阶段 A：首次激活
  User->>App: 输入激活码 NK-MYAPP-...
  App->>Server: POST /api/v1/activate { app_id, license_key, device_hash, app_build_ts }
  Server-->>App: 200 { token, license_mode, tier, is_permanent_offline, exp, updates_until }
  App->>App: 用内置 KEY_RING 对 token 原始字节执行 Ed25519 验签 -> 落盘 license.dat

  Note over User,App: 阶段 B：日常冷启动（零网络阻塞）
  App->>App: 读取 license.dat -> 执行 7 步离线验签
  alt Active (exp === null)
    App-->>User: 直接解锁功能（真永久离线，无需联网，跳过时钟回拨检测）
  else Active (needsRefresh === true) 或 GracePeriod
    App-->>User: 先立即解锁主界面（不阻塞启动）
    App--)Server: 后台异步 POST /api/v1/refresh { app_id, token, device_hash }
    alt 200 OK
      Server-->>App: 返回新 token（两阶段冷静期满自动升级为 exp=null）
      App->>App: 原子覆盖 license.dat
    else 403 ERR_LICENSE_REVOKED
      Server-->>App: 明确吊销指令
      App->>App: 删除 license.dat 并降级为未激活态
    else 网络超时 / DNS 失败 / 5xx / 503 维护窗
      App->>App: 保持本地 license.dat 与当前状态不变（弱网零误杀）
    end
  else UpdateExpired (APP_BUILD_TS > updates_until)
    App-->>User: 保留 license.dat！引导降级旧版或前往续费更新权
  end
```

### 3.1 离线凭证载荷结构 (`LicensePayload`)
对 `token.split('.')[0]` 执行无填充 Base64Url 解码后为 UTF-8 JSON：

```json
{
  "v": 1,
  "iss": "nomadkey",
  "kid": "k1",
  "app_id": "my_app",
  "lic_id": "LIC_01JFK8A9B2C3D4E5",
  "license_mode": "perpetual",
  "tier": "pro",
  "device_hash": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "iat": 1765641600,
  "exp": null,
  "updates_until": 1797177600
}
```

### 3.2 必须严格遵守的 7 步离线验签顺序
1. **切分格式**：`token.trim().split('.')` 长度必须为 2 且两段非空。
2. **严格 Base64Url 解码**：无 `=` 填充，解码得到原始字节 `payloadBytes` 与 64 字节 `sigBytes`。
3. **预提取 `kid`**：UTF-8 解析 JSON，从编译期 `KEY_RING` 查找 `kid` 对应的 32 字节公钥（**必须忽略 JSON 中的未知扩展字段**）。
4. **原始字节 Ed25519 验签**：直接对 **`payloadBytes` 原始字节** 执行 `Ed25519.verify(pubKey, payloadBytes, sigBytes)`。
5. **基础身份、域隔离与防串用校验**：校验 `v === 1`、`iss === "nomadkey"`、**`type === undefined`（拒绝更新清单等跨协议签名载荷）**、`app_id === APP_ID`、`device_hash === local_device_hash`、`license_mode` 合法、`tier` / `lic_id` 非空、`iat` 为正整数。
6. **永久回退版本权校验**：若 `updates_until !== null` 且 `APP_BUILD_TS > updates_until`，返回 **`UpdateExpired`**（**严禁删除本地凭证**，避免用户降回老版本时还要重新激活）。
7. **有效期与提权拦截**：
   - `exp === null`：仅当 `license_mode === "perpetual"` 时返回 `Active`（`needs_refresh = false`，跳过时钟回拨检测）；否则判为非法提权 `Invalid`。
   - `exp` 为整数：`now_ts <= exp` 返回 `Active`（且 `now_ts >= iat + 604800` 时 `needs_refresh = true`）；`exp < now_ts <= exp + 604800` 返回 `GracePeriod`（`needs_refresh = true`）；超过宽限期返回 `Invalid`。

---

## 4. 多语言客户端完整接入实战

NomadKey 仓库 [`sdk/`](../sdk/) 内置 4 种语言的开箱即用单文件模块（全部 `MIT-0` / 公有领域，可直接拷贝进商业闭源项目）：

| 语言 / 运行时 | 源码路径 | 外部依赖 |
| :--- | :--- | :--- |
| **JS / TS / Electron / Node 20+ / Deno / Workers** | [`sdk/js/nomadkey-client.mjs`](../sdk/js/nomadkey-client.mjs) + [`.d.mts`](../sdk/js/nomadkey-client.d.mts) | **0 依赖**（纯 WebCrypto + `fetch`） |
| **Go 1.21+** | [`sdk/go/nomadkey.go`](../sdk/go/nomadkey.go) | **0 依赖**（100% Go 标准库） |
| **Rust / Tauri v2** | [`sdk/rust/nomadkey.rs`](../sdk/rust/nomadkey.rs) | `ed25519-dalek`、`sha2`、`base64`、`serde` |
| **Python 3.10+** | [`sdk/python/nomadkey_client.py`](../sdk/python/nomadkey_client.py) | `cryptography`（Apache-2.0 / BSD） |

### 4.1 JavaScript / Electron / Node.js 完整生产范例

> **安全红线**：Electron 应用必须在 **Main 主进程**完成验签并控制业务能力，禁止仅靠 Renderer 渲染进程布尔值解锁。

```js
import fs from 'node:fs';
import path from 'node:path';
import { createNomadKeyClient, NomadKeyClientError } from './sdk/js/nomadkey-client.mjs';

const APP_ID = 'xuanwu_pro';
const APP_BUILD_TS = 1765641600; // 编译打包时注入当前版本的 UTC 秒级时间戳
const KEY_RING = {
  k1: 'REPLACE_WITH_32BYTE_PUBLIC_KEY_B64URL',
  // 两阶段平滑密钥轮换时，在发版前将待激活公钥追加到此处：
  // k2: 'NEXT_STAGED_PUBLIC_KEY_B64URL',
};

const nk = createNomadKeyClient({
  baseUrl: 'https://license.yourdomain.com',
  appId: APP_ID,
  keyRing: KEY_RING,
});

const licenseFile = path.join(getAppDataDir(), 'license.dat');
const clockFile = path.join(getAppDataDir(), 'last_seen.txt');

/** 1. 应用冷启动：秒级纯离线验签 + 异步静默续期 + 时钟回拨防护 */
export async function bootstrapLicense(machineId) {
  if (!fs.existsSync(licenseFile)) {
    return { unlocked: false, reason: 'not_activated' };
  }
  const token = fs.readFileSync(licenseFile, 'utf8').trim();
  const nowTs = Math.floor(Date.now() / 1000);
  const res = await nk.verifyLocal({
    token,
    machineId,
    appBuildTs: APP_BUILD_TS,
    nowTs,
  });

  if (res.status === 'UpdateExpired') {
    // 严禁删除本地凭证，引导续费更新权或回退旧版
    return {
      unlocked: false,
      reason: 'update_expired',
      updatesUntil: res.updatesUntil,
      renewUrl: nk.buildCheckoutUrl({ planId: 'pro_lifetime', intent: 'renew_updates' }),
    };
  }
  if (res.status === 'Invalid') {
    return { unlocked: false, reason: res.reason };
  }

  // 非永久凭证执行时钟回拨高水位检测（exp === null 真永久凭证跳过）
  let clockRollback = false;
  if (res.payload.exp !== null) {
    const lastSeen = fs.existsSync(clockFile) ? Number(fs.readFileSync(clockFile, 'utf8')) || 0 : 0;
    if (lastSeen > 0 && nowTs < lastSeen - 86_400) {
      clockRollback = true;
    } else if (nowTs > lastSeen) {
      fs.writeFileSync(clockFile, String(nowTs), 'utf8');
    }
  }

  // 后台静默续期（不阻塞主界面拉起）
  if (res.needsRefresh || clockRollback) {
    void silentRefreshInBackground(token, machineId);
  }

  return { unlocked: true, tier: res.tier, status: res.status, payload: res.payload };
}

async function silentRefreshInBackground(token, machineId) {
  try {
    const refreshed = await nk.refresh({ token, machineId, appBuildTs: APP_BUILD_TS });
    fs.writeFileSync(licenseFile, refreshed.token, 'utf8');
  } catch (err) {
    // 精准吊销原则：仅在明确收到 403 ERR_LICENSE_REVOKED 时清理本地凭证
    if (err instanceof NomadKeyClientError && err.status === 403 && err.code === 'ERR_LICENSE_REVOKED') {
      fs.rmSync(licenseFile, { force: true });
      notifyUiLicenseRevoked();
    }
    // 其余网络超时 / 5xx / 503 维护窗均静默忽略，零误杀
  }
}

/** 2. 用户输入激活码或更换新激活码 */
export async function activateOrReplaceLicense(licenseKey, machineId, deviceName) {
  const result = await nk.activate({
    licenseKey,
    machineId,
    deviceName,
    platform: `${process.platform}-${process.arch}`,
    appBuildTs: APP_BUILD_TS,
  });
  if (result.verified.status !== 'Active' && result.verified.status !== 'GracePeriod') {
    throw new Error(`本地验签未通过: ${result.verified.status}`);
  }
  fs.writeFileSync(licenseFile, result.token, 'utf8');
  return result;
}

/** 3. 用户主动解绑当前设备（释放名额供新电脑激活） */
export async function deactivateCurrentDevice(machineId) {
  if (!fs.existsSync(licenseFile)) return;
  const token = fs.readFileSync(licenseFile, 'utf8').trim();
  await nk.deactivate({ token, machineId });
  fs.rmSync(licenseFile, { force: true });
}
```

### 4.2 Rust / Tauri v2 完整接入范例

将 [`sdk/rust/nomadkey.rs`](../sdk/rust/nomadkey.rs) 复制到 `src-tauri/src/nomadkey.rs`，在 Rust 原生后端执行验签，只把最终受保护的业务结果暴露给前端 WebView：

```rust
mod nomadkey;

use nomadkey::{compute_device_hash, verify_offline_token, LicenseStatus};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

const APP_ID: &str = "xuanwu_pro";
const APP_BUILD_TS: i64 = 1_765_641_600;

fn build_key_ring() -> HashMap<&'static str, &'static str> {
    let mut ring = HashMap::new();
    ring.insert("k1", "REPLACE_WITH_32BYTE_PUBLIC_KEY_B64URL");
    ring
}

pub fn check_local_license(saved_token: &str, platform_machine_id: &str) -> LicenseStatus {
    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let device_hash = compute_device_hash(platform_machine_id, APP_ID);
    let key_ring = build_key_ring();
    verify_offline_token(saved_token, APP_ID, &device_hash, APP_BUILD_TS, now_ts, &key_ring)
}
```

### 4.3 Go 1.21+ 零依赖接入范例

复制 [`sdk/go/nomadkey.go`](../sdk/go/nomadkey.go) 至业务包即可（100% Go 标准库，零外部模块）：

```go
client := &nomadkey.Client{
    BaseURL: "https://license.yourdomain.com",
    AppID:   "xuanwu_pro",
    KeyRing: map[string]string{
        "k1": "REPLACE_WITH_32BYTE_PUBLIC_KEY_B64URL",
    },
}

// 1. 首次联网激活
resp, err := client.Activate(ctx, "NK-XWPRO-XXXX-XXXX-XXXX-XXXX", machineID, "Dev-Linux", "linux-x64")
if err != nil {
    return err
}
_ = os.WriteFile(tokenPath, []byte(resp.Token), 0o600)

// 2. 启动离线验签
res := nomadkey.VerifyOfflineToken(resp.Token, nomadkey.VerifyContext{
    AppID:      client.AppID,
    DeviceHash: nomadkey.ComputeDeviceHash(machineID, client.AppID),
    AppBuildTs: appBuildTs,
    NowTs:      time.Now().Unix(),
}, client.KeyRing)
if res.Status == "Active" || res.Status == "GracePeriod" {
    // 解锁专业功能；若 res.NeedsRefresh == true 则起 goroutine 调用 client.Refresh()
}
```

### 4.4 Python 3.10+ 接入范例

安装 `cryptography` 后直接引入 [`sdk/python/nomadkey_client.py`](../sdk/python/nomadkey_client.py)：

```python
import time
from nomadkey_client import NomadKeyClient, compute_device_hash, verify_offline_token

KEY_RING = {"k1": "REPLACE_WITH_32BYTE_PUBLIC_KEY_B64URL"}
client = NomadKeyClient(
    base_url="https://license.yourdomain.com",
    app_id="xuanwu_pro",
    key_ring=KEY_RING,
)

# 1. 激活
res = client.activate(
    license_key="NK-XWPRO-XXXX-XXXX-XXXX-XXXX",
    machine_id=machine_id,
    device_name="Workstation",
    platform="windows-x64",
)

# 2. 纯本地离线验签
checked = verify_offline_token(
    res["token"],
    app_id="xuanwu_pro",
    device_hash=compute_device_hash(machine_id, "xuanwu_pro"),
    app_build_ts=1765641600,
    key_ring=KEY_RING,
    now_ts=int(time.time()),
)
assert checked.status in ("Active", "GracePeriod")
```

---

## 5. 收银台接入：新购、内嵌模式、老客续费与增购席位

### 5.1 URL 参数预填规范

所有应用专属购买链接均支持以下查询参数组合：

```text
https://license.yourdomain.com/buy/<app_id>?plan=<plan_id>&email=<buyer_email>&channel=<channel_id>&intent=<order_intent>&license_key=<existing_key>&embed=1
```

| 参数 | 说明 | 典型场景 |
| :--- | :--- | :--- |
| `plan` | 预选套餐 ID（如 `pro_lifetime`） | 客户端内点击「升级 Pro」直接选中对应套餐 |
| `email` | 预填买家邮箱 | 已登录用户免重复输入 |
| `channel` | 预选付款通道 ID | 按地区默认选中微信/支付宝或 Stripe/USDT |
| `intent` | 购买意图：`new`（默认）/ `renew_updates`（老客续费更新权）/ `add_seats`（老客增购席位） | 当离线验签返回 `UpdateExpired` 或设备达到上限时直达续费/扩容页 |
| `license_key` | 当 `intent` 为 `renew_updates` 或 `add_seats` 时自动填入原激活码 | 支付放行后**直接延长原授权更新权或累加席位，不发新码** |
| `embed=1` | 开启精简无顶栏内嵌模式，支付成功后向经校验的宿主父窗口发送 `postMessage` | Electron / Tauri WebView / 官网弹窗 iframe 内嵌收银 |

> **安全说明**：出于防点击劫持与防明文激活码劫持考虑，收银台**不再信任 URL 参数传入的 `parent_origin`**。内嵌页仅使用浏览器原生提供的 `document.referrer` 来源（或同源 `window.location.origin`）作为 `postMessage` 目标 Origin；若无法获取合法来源，则不会外发明文激活码，买家仍可在订单页直接复制。

### 5.2 客户端内嵌收银台自动激活闭环

1. **放行跨站嵌入策略**（默认禁止跨站 `<iframe>`）：
   - 在服务端 `.env` 配置允许嵌入的宿主域名白名单：
     ```env
     NOMADKEY_EMBED_ORIGINS=https://app.yourdomain.com,https://tauri.localhost
     ```
   - 若使用 Cloudflare Workers Static Assets 托管前端，同时按需更新 [`web/public/_headers`](../web/public/_headers) 中对应路径的 `X-Frame-Options` 与 `Content-Security-Policy: frame-ancestors 'self' https://app.yourdomain.com`（自建 Caddy 反代同理调整响应头）。
   - 确保宿主页面加载 `<iframe>` 时保留来源头（例如 `<iframe src="..." referrerpolicy="strict-origin-when-cross-origin">`，切勿使用 `no-referrer`），否则浏览器不传 `document.referrer`，收银台将拒绝外发 `postMessage`。
2. 客户端监听支付成功事件并自动触发激活（或对续费/增购订单触发 `/refresh`）：

```js
const NOMADKEY_ORIGIN = 'https://license.yourdomain.com';

window.addEventListener('message', async (event) => {
  // 严格校验消息来源，严防跨站伪造
  if (event.origin !== NOMADKEY_ORIGIN) return;
  if (event.data?.type !== 'nomadkey:order_paid') return;

  const { license_key, app_id, order_id } = event.data;
  if (app_id !== 'xuanwu_pro' || !license_key) return;

  // 新购直接调用 activate；老客续费/增购调用 refresh 或重调 activate 获取最新离线凭证
  await activateOrReplaceLicense(license_key, getMachineId(), getDeviceName());
});
```

---

## 6. 远程更新与 Tauri v2 Updater 接入

### 6.1 通用客户端更新检查（`POST /api/v1/updates/check`）

> **多平台与全平台匹配规则**：服务端支持为同一版本号发布 **全平台通用包（`all`）** 或 **指定一个/多个平台安装包**（后台界面以「Windows (64位)」「macOS (Apple 芯片 · M 系列)」「Linux (64位)」等友好名称展示，底层按标准平台键精确匹配；若同时存在指定平台与 `all`，优先下发指定平台专属包）。

请求体（**严禁将离线 `token` 放入 URL Query**）：
```json
{
  "app_id": "xuanwu_pro",
  "current_version": "1.2.0",
  "current_version_code": 10200,
  "platform": "windows-x64",
  "channel": "stable",
  "device_hash": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "token": "<当前本地离线授权凭证，用于联动 updates_until>"
}
```

客户端收到响应后，必须严格按 [`spec/PROTOCOL.md` 第 8.3 节](../spec/PROTOCOL.md) 执行 **6 步安全验签**：
1. 拆分并 Base64Url 解码 `signed_manifest`；
2. 用内置 `KEY_RING[kid]` 对原始 `ManifestBytes` 执行 **Ed25519 验签**；
3. 校验 `v === 1`、`iss === "nomadkey"`、**`type === "update_manifest"`**、`app_id === APP_ID`、`platform === local_platform` 且 `now_ts <= exp`；
4. 检查 `eligible_release.version_code > APP_VERSION_CODE`（防降级攻击），并本地复核 `eligible_release.build_ts <= local_updates_until`；
5. 若 `eligible_release === null` 且 `latest_release.requires_update_renewal === true`，展示新版本更新亮点并引导用户前往 `?intent=renew_updates&license_key=...` 续费；
6. 仅通过 **HTTPS** 下载安装包（支持 `artifact.urls` 多镜像依次回退），安装前强校验本地文件 **SHA-256** 与清单 `artifact.sha256` 完全一致，不一致立刻删除并报错。

### 6.2 Tauri v2 Updater 零代码对接

在 `tauri.conf.json` 中直接指向 NomadKey 兼容端点（复用同一套灰度分桶、必经跳板与 `updates_until` 引擎）：

```json
{
  "plugins": {
    "updater": {
      "pubkey": "YOUR_TAURI_MINISIGN_PUBKEY",
      "endpoints": [
        "https://license.yourdomain.com/api/v1/apps/xuanwu_pro/updates/tauri/{{target}}/{{arch}}/{{current_version}}?channel=stable"
      ]
    }
  }
}
```

> 可在 Tauri Updater 请求头中附带 `X-NomadKey-Device-Hash`（参与确定性灰度分桶）与 `X-NomadKey-Token`（联动 `updates_until` 自动拦截超权大版本）。无可用升级时服务端返回标准 `HTTP 204 No Content`。

---

## 7. 已发布应用如何重新授权与两阶段平滑密钥轮换

### 7.1 用户侧重新授权的 4 种常见场景（均无需变更客户端公钥）

只要服务端仍持有应用 `KEY_RING` 对应的签发私钥，已发出的客户端可以随时重新授权：

1. **更换新激活码 / 试用转正式 / 换购高阶套餐**
   - 客户端设置页提供「更换激活码」入口：先可选调用 `/api/v1/deactivate` 释放旧槽位，再拿新码调 `/api/v1/activate`，用返回的新 `token` 覆盖本地 `license.dat`。
2. **重装系统或丢失本地凭证（同一激活码重签）**
   - 同设备指纹重调 `/api/v1/activate` 具备幂等性，**不会重复占用设备名额**；若更换了电脑，买家前往 `/portal` 邮箱 OTP 登录解绑旧设备（或在后台由管理员手动解绑，不消耗买家 30 日配额）后再激活。
3. **老客续费更新权或增购席位（无需换码）**
   - 买家通过 `?intent=renew_updates&license_key=...` 或 `?intent=add_seats&license_key=...` 完成下单履约后，客户端只需调用一次 `/api/v1/refresh`（或用原码重调 `/api/v1/activate`）即可拉取包含最新 `updates_until` 或最新席位的离线凭证。
4. **管理员后台误吊销恢复 / 手动赠送更新权**
   - 管理员在 `/admin` → **「订单与权证 → 已签发权证」** 点击 **「编辑」**，将状态改回 `active` 或直接延长 `updates_until` / 扩容 `max_devices`，客户端重新激活或刷新即可生效。

### 7.2 应用公私钥安全轮换标准作业流程（SOP）

平时**不需要**频繁轮换应用 Ed25519 密钥（静态落库安全通过 `ops.py rotate-kek` 轮换主密钥 `MASTER_KEK` 即可，客户端零感知）。确需更换应用 Ed25519 公私钥时，务必使用 **两阶段平滑轮换**：

1. **步骤 1（预生成下一代密钥）**：在 `/admin` → 应用详情 → **「密钥与接入」** 点击 **「预生成下一代密钥（平滑轮换）」**（`POST /api/v1/admin/apps/:appId/keys/stage`）。此时服务端生成 `k2` 并加密存库，但**仍继续用 `k1` 私钥签发所有凭证与更新清单**，线上老版本客户端 100% 零中断。
2. **步骤 2（客户端发版预埋双公钥）**：点击 **「复制 KEY_RING」**（已自动合并 `{ k1, k2 }`），将新版 `KEY_RING` 编译进客户端新版本并推送给老用户升级。
3. **步骤 3（正式切换签发密钥）**：确认目标用户群体已升级至包含 `k2` 公钥的版本后，回到后台点击 **「确认切换签发至 k2」**（`POST /api/v1/admin/apps/:appId/keys/promote`）。服务端即开始用 `k2` 签发，同时将 `k1` 公钥保留在历史密钥环中。
4. **应急止损（私钥已泄露）**：仅在确认私钥泄露时使用 **「应急立即轮换」**（需输入 `app_id` + TOTP 确认），同时发布移除旧 `k1` 公钥的强制安全更新版本。

---

## 8. 第三方支付网关 Webhook 回调接入规范

若你的收款通道采用 `engine_type: "webhook_gateway"`，回调端点固定为：

```text
POST https://license.yourdomain.com/api/v1/webhooks/<channel_code>
```

验签密钥读取优先级：**该通道单独配置的 `webhook_secret`（信封加密存库） > 环境变量 `NOMADKEY_STRIPE_WEBHOOK_SECRET`（Stripe 请求）/ `NOMADKEY_WEBHOOK_SECRET`**。

### 8.1 协议 A：NomadKey 标准 HMAC-SHA256 回调（适配任意自建/国内中转支付网关）

**请求头**：
- `Content-Type: application/json`
- `X-NomadKey-Timestamp`: 10 位 UTC Unix 秒级时间戳（允许 ±300 秒时钟偏差）
- `X-NomadKey-Signature`: `sha256=<lowercase_hex(HMAC-SHA256(secret, "${timestamp}.${rawBody}"))>`

**请求体 JSON**：
```json
{
  "event_id": "evt_pay_20261228_0001",
  "order_id": "ORD_8K9M2P4Q",
  "actual_amount": 199.0,
  "currency": "CNY",
  "external_tx_id": "alipay_20261228220014..."
}
```

### 8.2 协议 B：Stripe 原生 Webhook 兼容（零中间层直连）

在 Stripe Dashboard 将 Webhook URL 指向 `/api/v1/webhooks/<stripe_channel_code>`，订阅以下事件并在创建 Checkout Session / PaymentIntent 时写入 `metadata.order_id = "<ORD_xxx>"`（或 `client_reference_id`）：
- `checkout.session.completed`
- `payment_intent.succeeded`

服务端原生校验 `Stripe-Signature: t=<ts>,v1=<hex>`，自动将 `amount_total / 100` 折算为主货币单位并与订单核对。

### 8.3 风控与幂等保证
- **事件级幂等**：重复投递相同 `event_id` 直接返回 `200 { ok: true, idempotent: true }`，绝不重复发卡或重复叠加席位。
- **统一风控兜底**：即使签名合法，仍会经过 `globalAutoEnabled` 全局熔断、通道 `auto_approve_max_amount` 单笔自动上限与足额校验；超额、少付、熔断或卡密池缺货均安全转入 `reviewing` 人工队列并触发推送告警。

---

## 9. 冻结接口速查与错误码处理矩阵

### 9.1 客户端核心接口速查

| 端点 | 方法 | 核心用途 |
| :--- | :---: | :--- |
| `/health` | `GET` | 探活（返回 `ok`, `db_ok`, `kek_ready`, `maintenance_mode`, `server_ts`） |
| `/api/v1/activate` | `POST` | 首次激活码核销、绑定设备指纹并签发 Ed25519 离线凭证 |
| `/api/v1/refresh` | `POST` | 静默续期（两阶段冷静期满自动升级为 `exp: null` 永久凭证） |
| `/api/v1/deactivate` | `POST` | 主动解绑当前设备并释放设备配额槽位 |
| `/api/v1/updates/check` | `POST` | 通用跨语言远程更新检查（灰度 + 跳板 + `updates_until` + Ed25519 签名清单） |
| `/api/v1/apps/:appId/updates/tauri/:target/:arch/:ver` | `GET` | Tauri v2 Updater 原生兼容端点（无更新返回 `204`） |
| `/api/v1/public/apps/:appId/catalog` | `GET` | 获取公开套餐与脱敏通道目录 |
| `/api/v1/public/coupons/validate` | `POST` | 公开预览优惠码折后金额 |
| `/api/v1/orders` | `POST` | 创建锁价订单（支持新购、续费、增购与优惠码核销） |

### 9.2 客户端错误码处理矩阵

| HTTP | `error_code` | 语义 | 客户端推荐处理动作 |
| :---: | :--- | :--- | :--- |
| `400` | `ERR_INVALID_REQUEST` | 请求参数格式非法 | 检查 `device_hash` 是否 64 位小写 Hex、`token` 格式是否正确 |
| `403` | `ERR_INVALID_KEY` | 激活码不存在或本地凭证签名/格式无效 | 提示用户核对激活码（清除无效输入） |
| `403` | `ERR_APP_MISMATCH` | 激活码属于其他应用 | 提示该激活码不适用于当前软件 |
| `403` | `ERR_DEVICE_LIMIT` | 绑定设备数已达上限 | 提示引导用户前往 `/portal` 解绑旧机，或跳转 `?intent=add_seats` 增购席位 |
| `403` | `ERR_DEVICE_MISMATCH` | 当前设备已在门户被解绑 | 提示用户本机已解绑，需重新输入激活码激活 |
| `403` | `ERR_UPDATE_EXPIRED` | 客户端 `app_build_ts > updates_until` | **保留本地凭证！** 引导下载老版本或跳转 `?intent=renew_updates` 续费更新权 |
| `403` | `ERR_LICENSE_EXPIRED` | 订阅或试用授权已过期 | 提示授权到期并引导续费 |
| `403` | `ERR_LICENSE_REVOKED` | 授权已被退款/违规吊销 | **唯一触发删除本地 `license.dat` 并立即降级的错误码** |
| `429` | `ERR_RATE_LIMITED` | 触发限流 | 遵守 `Retry-After` 响应头退避重试，禁止死循环重试 |
| `503` | `ERR_MAINTENANCE_MODE` | 服务端处于只读维护窗 | 保留本地离线状态不打断用户（注：维护窗默认放行 `/refresh` 与 `/updates/check`） |

---

## 10. 客户端上线前强制验收清单

任何语言的客户端接入 NomadKey 上线前，必须 **100% 通过以下 6 项验收**：

1. **跑通全部黄金测试向量**：使用仓库 [`spec/vectors.json`](../spec/vectors.json) 编写客户端单元测试，覆盖 **21 条黄金向量**——14 条离线授权验签用例（合法永久、合法租约、宽限期、超期失效、永久回退 `UpdateExpired`、篡改载荷、跨应用串用、跨设备串用、未知 `kid`、非法提权 `subscription + exp:null`、跨协议域混淆 `type="update_manifest"` 等）、2 条设备指纹用例及 5 条远程更新清单用例（含离线冷签名双签、过期、防降级与跨协议拦截）。
2. **启动异步零阻塞**：冷启动仅走本地离线验签并毫秒级拉起主界面；所有联网请求强制设置 `5–8s` 超时，绝不阻塞 UI 主线程。
3. **弱网与停服零误杀**：断网、超时、DNS 故障、5xx 或 503 维护窗时必须保留本地 `license.dat` 与当前解锁态，严禁弹窗打断或误清除授权。
4. **精准吊销**：仅在 `/api/v1/refresh` 明确返回 `HTTP 403` 且 `error_code === "ERR_LICENSE_REVOKED"` 时清除本地凭证。
5. **时钟回拨防护**：仅对 `exp !== null` 的租约/订阅凭证持久化高水位 `last_seen_ts`，倒拨超过 24 小时触发一次联网续期；对 `exp === null` 的真·离线永久凭证必须跳过时钟回拨检测。
6. **原生内核验签**：Tauri / Electron / WPF WebView2 应用必须在原生主进程/Rust/C# 内核中执行验签与核心功能门禁，禁止仅把验签逻辑暴露在前端 JS 中。
