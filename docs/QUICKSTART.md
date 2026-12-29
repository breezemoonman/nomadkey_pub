# NomadKey 第三方应用 5 分钟快速接入指南

> 本文档为 5 分钟速览；如需完整的多语言生产代码、时钟回拨与弱网容错、续费/增购闭环、两阶段密钥轮换 SOP、Webhook 对接与错误码矩阵，请阅读：  
> - [**第三方应用接入与离线授权完整开发指南 (`docs/INTEGRATION_AND_LICENSING.md`)**](INTEGRATION_AND_LICENSING.md)  
> - [**AI 辅助快速接入提示词手册 (`docs/AI_INTEGRATION_PROMPTS.md`)**](AI_INTEGRATION_PROMPTS.md)（按功能模块 / 全功能 / 8 大语言开箱提示词）  
> - [**完整技术架构与工程实现文档 (`docs/TECHNICAL_ARCHITECTURE.md`)**](TECHNICAL_ARCHITECTURE.md)

NomadKey 采用**零 SDK 强绑定、协议驱动**架构：你的客户端无需引入任何闭源库或重型依赖，只需复制对应语言的单个文件（或按 [PROTOCOL.md](../spec/PROTOCOL.md) 编写 50 行验签代码），即可获得**独立收银、Ed25519 永久离线授权、多设备席位管理与远程更新**全套能力。

---

## 第 1 步：在控制台注册应用并复制 `APP_ID` 与 `KEY_RING`

1. 登录 `/admin` 控制台 -> **「应用中心」** -> 点击右上角 **「+ 注册新应用」**。
2. 服务端会自动为该应用生成独立 Ed25519 密钥对（私钥经 `NOMADKEY_MASTER_KEK` 信封加密落库）。
3. 在应用列表中点击目标应用进入详情，切至 **「密钥与接入」** 页签，直接复制带真实 `APP_ID`、`KEY_RING` 与服务地址的集成代码，并可使用内联沙盒实测验签。

---

## 第 2 步：接入收银台（外跳或内嵌 iframe / WebView）

每个应用都自带独立收银台地址，支持 URL 参数预填与紧凑嵌入模式：

```text
https://pay.yourdomain.com/buy/<app_id>?plan=<plan_id>&email=<user_email>&channel=<channel_id>&embed=1
```

> **安全提示**：出于防点击劫持考虑，服务端与 [`web/public/_headers`](../web/public/_headers) **默认禁止跨站 `<iframe>` 嵌入**（`X-Frame-Options: DENY` / `CSP frame-ancestors 'none'`）。如需跨站内嵌，请同时在服务端配置 `NOMADKEY_EMBED_ORIGINS` 白名单并按需调整静态响应头中的 `frame-ancestors`（详见 [完整接入指南第 5 节](INTEGRATION_AND_LICENSING.md#5-收银台接入新购内嵌模式老客续费与增购席位)）。

在 Web / Electron / Tauri 内嵌页面中监听支付成功消息，即可**自动回填激活码并静默激活**：

```js
window.addEventListener('message', async (event) => {
  if (event.origin !== 'https://pay.yourdomain.com') return;
  if (event.data?.type === 'nomadkey:order_paid') {
    const { license_key } = event.data;
    // 立即调用 activate() 换取 Ed25519 离线凭证
  }
});
```

---

## 第 3 步：选择你的语言单文件套件（零/极轻依赖）

| 语言 / 平台 | 单文件套件 | 外部依赖 |
| --- | --- | --- |
| **JavaScript / TypeScript / Electron / Node 20+ / Deno / Workers** | [sdk/js/nomadkey-client.mjs](../sdk/js/nomadkey-client.mjs) + [.d.mts](../sdk/js/nomadkey-client.d.mts) | **0 依赖**（纯 WebCrypto + fetch） |
| **Go 1.21+** | [sdk/go/nomadkey.go](../sdk/go/nomadkey.go) | **0 依赖**（100% Go 标准库） |
| **Python 3.10+** | [sdk/python/nomadkey_client.py](../sdk/python/nomadkey_client.py) | `cryptography`（Apache-2.0/BSD） |
| **Rust / Tauri v2** | [sdk/rust/nomadkey.rs](../sdk/rust/nomadkey.rs) | `ed25519-dalek` / `sha2` / `base64` |

### JavaScript / Electron / Node 示例

```js
import { createNomadKeyClient } from './sdk/js/nomadkey-client.mjs';

const nk = createNomadKeyClient({
  baseUrl: 'https://pay.yourdomain.com',
  appId: 'xuanwu_pro',
  keyRing: { k1: 'YOUR_32BYTE_PUBLIC_KEY_BASE64URL' },
});

// 1. 首次联网核销激活码并落盘 token
const res = await nk.activate({
  licenseKey: 'NK-XWPRO-XXXX-XXXX-XXXX-XXXX',
  machineId: getHardwareMachineId(),
  deviceName: 'MacBook Pro',
  platform: 'darwin-arm64',
});
saveTokenLocally(res.token);

// 2. 日常冷启动：纯本地 0 网络延迟 Ed25519 离线验签
const status = await nk.verifyLocal({
  token: loadTokenLocally(),
  machineId: getHardwareMachineId(),
  appBuildTs: APP_BUILD_UNIX_SECS,
});

if (status.status === 'Active' || status.status === 'GracePeriod') {
  unlockProFeatures(status.tier);
  if (status.needsRefresh) {
    // 后台静默续期（两阶段买断冷静期满自动升级为 exp=null 永久离线凭证）
    nk.refresh({ token: loadTokenLocally(), machineId: getHardwareMachineId() })
      .then((r) => saveTokenLocally(r.token))
      .catch(() => {});
  }
}
```

---

## 第 4 步：接入远程更新 / Tauri v2 Updater

- **通用客户端**：调用 `POST /api/v1/updates/check` 或 `nk.checkUpdate(...)`，获取带 Ed25519 签名的升级清单与跳板版本路径。
- **Tauri v2 桌面端**：直接在 `tauri.conf.json` 配置：

```json
{
  "plugins": {
    "updater": {
      "endpoints": [
        "https://pay.yourdomain.com/api/v1/apps/xuanwu_pro/updates/tauri/{{target}}/{{arch}}/{{current_version}}"
      ]
    }
  }
}
```
