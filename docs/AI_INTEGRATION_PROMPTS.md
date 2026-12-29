# NomadKey AI 辅助第三方快速接入提示词手册

> 适用版本：**v1.0.0（协议 v1.0 Frozen）**  
> 唯一协议事实来源：[`spec/openapi.yaml`](../spec/openapi.yaml) · [`spec/PROTOCOL.md`](../spec/PROTOCOL.md) · [`spec/vectors.json`](../spec/vectors.json)  
> 可选单文件参考代码：[`sdk/README.md`](../sdk/README.md)（JS/TS、Go、Python、Rust 零锁定单文件）

本手册面向使用 **AI 编程助手（Antigravity / Cursor / Claude Code / Windsurf / Copilot 等）** 的第三方软件开发者，提供**开箱即用的结构化提示词**：

- **纯 OpenAPI 优先**：任何语言都无需引入专有 SDK，直接按冻结 REST 契约 + 7 步离线验签实现；
- **可选单文件加速**：JS/TS、Go、Python、Rust 也可直接让 AI 复用 [`sdk/`](../sdk/) 下的单个 `MIT-0` 参考文件；
- **管理后台一键带入真实配置**：你也可以直接在 `/admin` → **应用中心 → 目标应用 → 密钥与接入 → AI 辅助快速接入提示词**，选择语言与功能范围后一键复制**已自动填入真实 `BASE_URL` / `APP_ID` / `KEY_RING`** 的提示词。

---

## 使用前准备（替换 4 个占位符）

复制任意提示词前，请从 `/admin` → **应用中心 → 目标应用 → 密钥与接入** 取得以下 4 项值并替换模板中的 `<...>`：

| 占位符            | 示例值                             | 说明                                                         |
|:----------------- |:---------------------------------- |:------------------------------------------------------------ |
| `<BASE_URL>`      | `https://license.yourdomain.com`   | 你的 NomadKey 生产自定义域名（严禁使用临时 `*.workers.dev`） |
| `<APP_ID>`        | `xuanwu_pro`                       | 应用唯一 ID（硬编码进客户端）                                |
| `<KEY_RING_JSON>` | `{"k1":"32字节原始公钥Base64Url"}` | 应用 Ed25519 公钥环（支持多 `kid` 平滑轮换）                 |
| `<APP_BUILD_TS>`  | `1767000000`                       | 客户端编译打包时注入的 10 位 UTC Unix 秒级时间戳             |

---

## 目录

- [一、按接入功能拆分的提示词（语言无关 / 可自由组合）](#一按接入功能拆分的提示词语言无关--可自由组合)
  - [功能 1：仅接入 Ed25519 离线授权（激活 / 验签 / 续期 / 停用）](#功能-1仅接入-ed25519-离线授权激活--验签--续期--停用)
  - [功能 2：仅接入收银台、内嵌购买、老客续费与增购席位](#功能-2仅接入收银台内嵌购买老客续费与增购席位)
  - [功能 3：仅接入远程更新（通用签名清单 / Tauri v2 Updater）](#功能-3仅接入远程更新通用签名清单--tauri-v2-updater)
  - [功能 4：仅接入第三方支付网关 Webhook 回调](#功能-4仅接入第三方支付网关-webhook-回调)
  - [功能 5：一键全部功能完整接入（授权 + 收银/续费/增购 + 远程更新）](#功能-5一键全部功能完整接入授权--收银续费增购--远程更新)
- [二、按开发语言定制的快速接入提示词（8 大主流生态）](#二按开发语言定制的快速接入提示词8-大主流生态)
  - [1. TypeScript / JavaScript（Electron / Node.js / 浏览器扩展 / Web）](#1-typescript--javascriptelectron--nodejs--浏览器扩展--web)
  - [2. Rust / Tauri v2](#2-rust--tauri-v2)
  - [3. Go（100% 标准库零依赖）](#3-go100-标准库零依赖)
  - [4. Python 3.10+](#4-python-310)
  - [5. C# / .NET 8+（WPF / WinUI 3 / Avalonia / MAUI — 纯 OpenAPI）](#5-c--net-8wpf--winui-3--avalonia--maui--纯-openapi)
  - [6. Swift（macOS / iOS — CryptoKit 纯 OpenAPI）](#6-swiftmacos--ios--cryptokit-纯-openapi)
  - [7. C++ / Qt（libsodium / OpenSSL — 纯 OpenAPI）](#7-c--qtlibsodium--openssl--纯-openapi)
  - [8. Java / Kotlin & Flutter / Dart（纯 OpenAPI）](#8-java--kotlin--flutter--dart纯-openapi)

---

## 一、按接入功能拆分的提示词（语言无关 / 可自由组合）

### 功能 1：仅接入 Ed25519 离线授权（激活 / 验签 / 续期 / 停用）

```text
请为当前项目接入 NomadKey 的 Ed25519 离线授权系统（仅授权模块，暂不接入收银与远程更新）。

【环境与锚定配置】
- 服务地址 (BASE_URL): <BASE_URL>
- 应用 ID (APP_ID): <APP_ID>
- Ed25519 公钥环 (KEY_RING): <KEY_RING_JSON>
- 编译构建时间戳 (APP_BUILD_TS): <APP_BUILD_TS>（请在构建脚本中自动注入 10 位 UTC Unix 秒）
- 接入方式：纯 OpenAPI REST 协议接入（若当前语言为 JS/Go/Python/Rust，也可直接拷贝 NomadKey 仓库 sdk/ 对应单文件参考实现，无需安装私有 SDK）

【必须严格实现的协议与安全红线】
1. 设备指纹公式（64 位全小写 Hex）：
   device_hash = lowercase_hex(SHA-256(platform_machine_id + ":" + APP_ID))
   - Windows 取 HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid（去空白与大括号）
   - macOS 取 IOPlatformExpertDevice 的 IOPlatformUUID
   - Linux 取 /etc/machine-id（回退 /var/lib/dbus/machine-id）
   - 严禁使用 MAC 地址、IP 或主机名。
2. 三个冻结 HTTP 接口（所有网络请求必须设置 8 秒超时，严禁阻塞 UI 主线程）：
   - 激活: POST <BASE_URL>/api/v1/activate
     Body: { app_id, license_key, device_hash, device_name?, platform?, app_version?, app_build_ts? }
     成功返回 { ok: true, token, license_mode, tier, is_permanent_offline, exp, updates_until, server_ts }
   - 静默续期: POST <BASE_URL>/api/v1/refresh
     Body: { app_id, token, device_hash, app_build_ts? }
     （两阶段买断冷静期满会自动升级签发 exp=null 的永久离线凭证）
   - 主动停用释放名额: POST <BASE_URL>/api/v1/deactivate
     Body: { app_id, token, device_hash }
3. 本地 7 步原始字节 Ed25519 离线验签（冷启动零网络请求）：
   - token 格式为 <Base64UrlNoPad(PayloadBytes)>.<Base64UrlNoPad(Sig64Bytes)>，禁止末尾 '=' 填充。
   - 必须直接对解码后的原始字节 PayloadBytes 执行 Ed25519 验签（严禁 JSON 解析再重序列化后验签），并忽略未知扩展字段。
   - 校验 v === 1、iss === "nomadkey"、type === undefined（拒绝非授权签名载荷）、app_id === APP_ID、device_hash === 本机指纹、license_mode ∈ {"perpetual","subscription","trial"}、tier 与 lic_id 非空、iat > 0。
   - 若 updates_until !== null 且 APP_BUILD_TS > updates_until -> 返回 UpdateExpired（严禁删除本地 license.dat！引导降级旧版或续费更新权）。
   - 若 exp === null：仅当 license_mode === "perpetual" 返回 Active (needs_refresh=false，跳过时钟回拨检测)；否则判非法提权 Invalid。
   - 若 exp 为整数：now <= exp 返回 Active（now >= iat + 604800 时 needs_refresh=true）；exp < now <= exp + 604800 返回 GracePeriod (needs_refresh=true)；否则 Invalid。
4. 弱网零误杀与精准吊销：
   - 后台异步 refresh 遇到超时、断网、DNS 失败、5xx 或 503 维护窗时，必须保留本地凭证与解锁态。
   - 仅当 /api/v1/refresh 明确返回 HTTP 403 且 error_code === "ERR_LICENSE_REVOKED" 时，才删除本地 license.dat 并降级为未激活态。
5. 时钟回拨防护：
   - 仅对 exp !== null 的租约/订阅凭证记录本地高水位 last_seen_ts；若 now < last_seen_ts - 86400 触发一次联网续期；exp === null 永久凭证跳过。
6. 安全架构要求：
   - 若为桌面端（Electron / Tauri / WPF WebView2），必须在原生主进程/后端内核中执行验签与核心功能门禁，禁止仅在前端 JS 判断布尔值。

【交付与验收要求】
- 请结合当前项目结构实现完整的授权服务模块、本地持久化与激活/换机 UI 入口。
- 必须编写单元测试加载 NomadKey 的 spec/vectors.json，100% 跑通全部 14 条离线授权验签用例（含跨协议域混淆拦截）+ 2 条设备指纹用例。
```

---

### 功能 2：仅接入收银台、内嵌购买、老客续费与增购席位

```text
请为当前项目接入 NomadKey 的收银台购买、内嵌支付自动回填、老客续费更新权、老客增购席位及买家自助换机门户入口。

【配置参数】
- 服务地址 (BASE_URL): <BASE_URL>
- 应用 ID (APP_ID): <APP_ID>
- 默认套餐 ID (PLAN_ID): <PLAN_ID>（可留空由用户在收银台自选）

【必须实现的 URL 规范与闭环】
1. 收银台 URL 构造（支持外跳浏览器或内嵌 WebView / iframe）：
   - 新购: <BASE_URL>/buy/<APP_ID>?plan=<PLAN_ID>&email=<EMAIL>&channel=<CHANNEL_ID>
   - 老客续费更新权（用于 UpdateExpired 场景）:
     <BASE_URL>/buy/<APP_ID>?plan=<PLAN_ID>&intent=renew_updates&license_key=<EXISTING_KEY>
   - 老客增购设备席位（用于 ERR_DEVICE_LIMIT 场景）:
     <BASE_URL>/buy/<APP_ID>?plan=<PLAN_ID>&intent=add_seats&license_key=<EXISTING_KEY>
   - 买家自助换机门户（邮箱 OTP 找回激活码与解绑旧设备）:
     <BASE_URL>/portal
2. 若使用内嵌模式（追加 &embed=1）：
   - <iframe> 必须携带 referrerpolicy="strict-origin-when-cross-origin"（切勿使用 no-referrer），因为 NomadKey 忽略 URL parent_origin 参数，仅信任浏览器原生 document.referrer 来源后才 postMessage。
   - 提醒运维在 NomadKey 服务端配置 NOMADKEY_EMBED_ORIGINS=<当前宿主Origin>，并同步放行静态响应头（web/public/_headers 或反向代理）的 frame-ancestors，否则默认会被 X-Frame-Options: DENY 拦截。
   - 监听 window message 事件：
     - 严格校验 event.origin === '<BASE_URL>'；
     - 当 event.data?.type === 'nomadkey:order_paid' 且 event.data.app_id === '<APP_ID>' 时，提取 event.data.license_key；
     - 新购订单自动调用激活流程；续费/增购订单自动调用静默续期以立即拉取最新 updates_until 或席位配额。
3. 可选公开接口（无需鉴权，已原生支持无凭证 CORS）：
   - 获取脱敏套餐与通道目录: GET <BASE_URL>/api/v1/public/apps/<APP_ID>/catalog
   - 预览优惠码折扣: POST <BASE_URL>/api/v1/public/coupons/validate

【交付要求】
- 封装统一的收银台/续费/增购/自助门户链接构造器，并将 UpdateExpired -> 续费、ERR_DEVICE_LIMIT -> 换机或增购 的引导按钮接入现有界面。
```

---

### 功能 3：仅接入远程更新（通用签名清单 / Tauri v2 Updater）

```text
请为当前项目接入 NomadKey 远程更新引擎（支持确定性灰度、多跳必经跳板版本与 updates_until 权限联动）。

【配置参数】
- 服务地址 (BASE_URL): <BASE_URL>
- 应用 ID (APP_ID): <APP_ID>
- Ed25519 热公钥环 (KEY_RING): <KEY_RING_JSON>
- （可选）离线冷签名公钥环 (RELEASE_KEY_RING): <RELEASE_KEY_RING_JSON 或留空>
- 当前版本: <CURRENT_VERSION> / version_code: <CURRENT_VERSION_CODE> / build_ts: <APP_BUILD_TS>
- 运行平台: <windows-x64 | windows-arm64 | darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64>

【接入路线（二选一，按当前项目类型自动选择）】
■ 路线 A：通用客户端协议（POST <BASE_URL>/api/v1/updates/check）
1. 请求体（必须使用 POST JSON，严禁将离线 token 放入 URL Query）：
   {
     "app_id": "<APP_ID>",
     "current_version": "<CURRENT_VERSION>",
     "current_version_code": <CURRENT_VERSION_CODE>,
     "platform": "<PLATFORM>",
     "channel": "stable",
     "device_hash": "<64位小写Hex设备指纹>",
     "token": "<当前本地离线授权凭证，用于联动 updates_until>"
   }
2. 必须严格执行 6 步安全验签（严禁直接信任明文 manifest JSON，必须验签 signed_manifest）：
   - 按 '.' 拆分为两段，无填充 Base64Url 解码得到 ManifestBytes 和 64 字节签名；
   - 根据 kid 从 KEY_RING 取 32 字节公钥，直接对原始字节 ManifestBytes 执行 Ed25519 验签；
   - 校验 v === 1、iss === "nomadkey"、type === "update_manifest"、app_id === APP_ID、platform === 本机平台、now_ts <= exp；
   - 若 eligible_release 非空：校验 eligible_release.version_code > CURRENT_VERSION_CODE（防降级），且若本地有 updates_until 则校验 build_ts <= local_updates_until；
   - 若启用了 RELEASE_KEY_RING：额外对 "nomadkey:artifact:v1\n{app_id}\n{version}\n{version_code}\n{build_ts}\n{platform}\n{sha256_lower}\n{size_bytes}" 执行 Ed25519 冷签名校验；
   - 若 eligible_release 为 null 且 latest_release.requires_update_renewal === true：展示新版本日志并引导至 latest_release.renewal_url 续费更新权。
3. 多镜像安全下载与强校验：
   - 仅允许 https:// 下载链接，按 artifact.urls 顺序容错回退；
   - 下载完成后计算本地文件 SHA-256（与 size_bytes），与清单 artifact.sha256 逐字节比对；不一致立刻删除临时文件并报错，绝不拉起安装程序。
4. 验收：编写单元测试加载 spec/vectors.json 中的 update_manifest_cases（全部 5 条更新清单黄金向量，含冷密钥双签、过期、防降级与跨协议拦截）。

■ 路线 B：Tauri v2 桌面端内置 Updater
1. 在 tauri.conf.json 中配置 endpoints：
   "<BASE_URL>/api/v1/apps/<APP_ID>/updates/tauri/{{target}}/{{arch}}/{{current_version}}?channel=stable"
2. 在检查更新请求头附带 X-NomadKey-Device-Hash 与 X-NomadKey-Token（联动灰度与 updates_until）；HTTP 204 表示无更新。
```

---

### 功能 4：仅接入第三方支付网关 Webhook 回调

```text
请在当前支付中转/后端服务中对接 NomadKey 标准 Webhook 回调端点，实现付款成功后自动触发 NomadKey 原子发卡与风控入账。

【目标回调端点】
POST <BASE_URL>/api/v1/webhooks/<CHANNEL_CODE>

【对接协议（按实际支付通道二选一）】
■ 协议 A：NomadKey 标准 HMAC-SHA256 回调（适用于自建/微信/支付宝/易支付等中转网关）
1. 请求头：
   - Content-Type: application/json
   - X-NomadKey-Timestamp: <10 位 UTC Unix 秒级时间戳字符串，服务端容忍 ±300 秒偏差>
   - X-NomadKey-Signature: sha256=<lowercase_hex(HMAC-SHA256(WEBHOOK_SECRET, "${timestamp}.${rawBody}"))>
2. 请求体 JSON（必须使用签名时完全一致的原始字节 rawBody 发送）：
   {
     "event_id": "<全局唯一幂等事件ID，同一支付事件重试必须保持一致>",
     "order_id": "<NomadKey 订单号 ORD_...>",
     "actual_amount": 199.0,
     "currency": "CNY",
     "external_tx_id": "<上游支付平台流水号>"
   }
3. 重试策略：仅在网络超时或 HTTP 5xx 时执行指数退避重试（相同 event_id 服务端天然幂等，返回 200 { ok: true, idempotent: true }）；HTTP 400/401/404 停止重试并告警。

■ 协议 B：Stripe 原生直连（零中间层）
1. 在 Stripe 创建 Checkout Session 或 PaymentIntent 时，在 metadata.order_id（或 client_reference_id）写入 NomadKey 订单号。
2. 在 Stripe Dashboard 将 checkout.session.completed 与 payment_intent.succeeded 指向上述回调 URL，并把 Stripe Signing Secret（whsec_...）写入 NomadKey 对应通道的 webhook_secret（或环境变量 NOMADKEY_STRIPE_WEBHOOK_SECRET）。
```

---

### 功能 5：一键全部功能完整接入（授权 + 收银/续费/增购 + 远程更新）

```text
请为当前项目一次性完成 NomadKey 全链路商业化接入，涵盖「Ed25519 离线授权 + 收银台/内嵌/续费/增购 + 远程更新验签 + 黄金向量自动化验收」。

【应用配置】
- 服务地址 (BASE_URL): <BASE_URL>
- 应用 ID (APP_ID): <APP_ID>
- Ed25519 公钥环 (KEY_RING): <KEY_RING_JSON>
- 默认套餐 ID (PLAN_ID): <PLAN_ID>
- 编译构建时间戳 (APP_BUILD_TS): <APP_BUILD_TS>
- 当前版本 / 版本号整数: <CURRENT_VERSION> / <CURRENT_VERSION_CODE>
- 目标平台: <PLATFORM>

【请按以下 4 个阶段完整落地】
阶段 1：核心授权引擎（纯 OpenAPI 协议，JS/Go/Python/Rust 也可直接复用 NomadKey 的 sdk/ 单文件参考模块）
- 实现跨平台稳定设备指纹：lowercase_hex(SHA-256(platform_machine_id + ":" + APP_ID))（禁 MAC/IP/主机名）。
- 实现 7 步原始字节 Ed25519 离线验签（无填充 Base64Url、直接验原始 PayloadBytes、校验 v=1 / iss="nomadkey" / type===undefined / app_id / device_hash / updates_until / exp，exp===null 仅允许 perpetual）。
- 接入 /api/v1/activate、/api/v1/refresh、/api/v1/deactivate（所有请求强制 8 秒超时）。
- 冷启动纯离线 0 阻塞验签；needs_refresh 或时钟倒拨 > 24h（仅针对 exp!==null）时后台静默 refresh；弱网/5xx/503 维护窗零误杀；仅在 HTTP 403 + ERR_LICENSE_REVOKED 时清理本地 license.dat；UpdateExpired 时严禁删除本地凭证。

阶段 2：商业化收银与自助换机闭环
- 封装收银链接：新购 /buy/<APP_ID>、老客续费 ?intent=renew_updates&license_key=...、老客增购 ?intent=add_seats&license_key=...、自助换机门户 /portal。
- 激活失败返回 ERR_DEVICE_LIMIT 时引导换机或增购席位；离线验签返回 UpdateExpired 时引导回退旧版或续费更新权。
- 如采用 iframe/WebView 内嵌 (?embed=1)，确保携带 referrerpolicy="strict-origin-when-cross-origin" 并严格校验 event.origin === BASE_URL 后接收 nomadkey:order_paid 自动激活/续期。

阶段 3：远程更新与防篡改校验
- 接入 POST /api/v1/updates/check（或 Tauri v2 Updater 端点），携带 device_hash 与本地 token（通过请求体或请求头，严禁放 URL Query）。
- 强制对 signed_manifest 执行 6 步原始字节 Ed25519 验签（校验 type==="update_manifest"、app_id、platform、exp、防降级 version_code、本地 updates_until 及可选冷签名 artifact_sig）。
- 下载仅接受 HTTPS 并支持 artifact.urls 多镜像回退，安装前强校验文件 SHA-256 与清单完全一致。

阶段 4：测试与安全验收
- 桌面带 WebView 架构（Electron / Tauri / WPF WebView2）必须在原生主进程/后端完成验签与功能门禁。
- 编写自动化单元测试：加载 NomadKey spec/vectors.json 验证全部 21 条黄金向量（14 条离线授权 + 2 条设备指纹 + 5 条远程更新清单），并覆盖 UpdateExpired、ERR_LICENSE_REVOKED 精准吊销。
```

---

## 二、按开发语言定制的快速接入提示词（8 大主流生态）

> 下方每个语言提示词默认覆盖**全功能（授权 + 收银/续费 + 远程更新）**；如果只需要接入某一个模块，把括号里的范围替换成「仅离线授权」或「仅远程更新」即可。

### 1. TypeScript / JavaScript（Electron / Node.js / 浏览器扩展 / Web）

```text
请在当前 TypeScript/JavaScript 项目中接入 NomadKey（范围：离线授权 + 收银/续费/增购 + 远程更新；如需单功能可只保留对应模块）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>

【语言与架构专属约束】
1. 零第三方依赖：直接拷贝 NomadKey 仓库的 sdk/js/nomadkey-client.mjs（及 .d.mts 类型声明），或直接基于原生 fetch + globalThis.crypto.subtle（Ed25519 / SHA-256）按 OpenAPI 实现，严禁引入重型加密包。
2. Electron 必须在 Main 主进程完成 verifyLocal / activate / refresh / checkUpdate 并将 license.dat 存在 app.getPath('userData')，通过 IPC 仅向 Renderer 暴露授权状态与受保护业务结果。
3. 浏览器扩展 / Web 应用直接调用 /api/v1/activate、/refresh、/updates/check（服务端已支持无凭证 CORS）。
4. 使用 createNomadKeyClient({ baseUrl, appId, keyRing, timeoutMs: 8000 })：
   - 冷启动调用 verifyLocal()；若 status 为 Active/GracePeriod 且 needsRefresh 为 true，后台异步 refresh()，捕获 NomadKeyClientError 时仅在 err.isRevoked 为 true 时删除本地凭证。
   - UpdateExpired 时保留凭证并用 buildCheckoutUrl({ intent: 'renew_updates', licenseKey }) 引导续费；ERR_DEVICE_LIMIT 时用 buildCheckoutUrl({ intent: 'add_seats', licenseKey }) 引导扩容或跳转 /portal 换机。
   - 远程更新调用 checkUpdate() 后必须断言 result.verifiedManifest.ok === true 再下载安装包并校验 SHA-256。
5. 编写测试跑通 spec/vectors.json 全部 21 条黄金用例（14 授权 + 2 指纹 + 5 更新清单）。
```

### 2. Rust / Tauri v2

```text
请在当前 Rust / Tauri v2 项目中接入 NomadKey（范围：原生后端离线授权 + 收银/续费 + Tauri v2 / 通用远程更新）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>（通过 build.rs 注入编译期常量）

【Rust / Tauri v2 专属约束】
1. 将 NomadKey 仓库 sdk/rust/nomadkey.rs 复制至 src-tauri/src/nomadkey.rs（仅需 MIT/Apache-2.0 依赖：ed25519-dalek 2、sha2、base64、serde、serde_json），或按 spec/PROTOCOL.md 直接实现。
2. 所有离线验签（verify_offline_token / verify_update_manifest）与核心功能权限校验必须在 Rust 原生层执行，Tauri Command 仅返回结构化授权状态给前端。
3. HTTP 调用使用 reqwest（强制设置 8 秒 timeout），精准解析 403 + error_code == "ERR_LICENSE_REVOKED" 才删除本地应用数据目录中的 license.dat；断网/超时/5xx/503 保持本地态。
4. 硬件指纹：Windows 读注册表 HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid，macOS 读 IOPlatformUUID，Linux 读 /etc/machine-id，经 compute_device_hash(machine_id, APP_ID) 生成 64 位小写 Hex。
5. 远程更新：
   - 若用 Tauri v2 Updater，在 tauri.conf.json 配置 endpoints: ["<BASE_URL>/api/v1/apps/<APP_ID>/updates/tauri/{{target}}/{{arch}}/{{current_version}}?channel=stable"]，并在请求头透传 X-NomadKey-Device-Hash 与 X-NomadKey-Token。
   - 若用通用更新接口，调用 /api/v1/updates/check 后必须通过 verify_update_manifest() 验签并校验安装包 SHA-256。
6. 在 #[cfg(test)] 中加载 spec/vectors.json 跑通全部 21 条黄金向量（14 授权 + 2 指纹 + 5 更新清单）。
```

### 3. Go（100% 标准库零依赖）

```text
请在当前 Go 1.21+ 项目中接入 NomadKey（范围：离线授权 + 收银/续费链接 + 远程更新验签）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>（通过 -ldflags "-X main.AppBuildTs=..." 注入）

【Go 专属约束】
1. 100% Go 标准库零第三方依赖：拷贝 sdk/go/nomadkey.go 至项目内部包（crypto/ed25519 + crypto/sha256 + encoding/base64 + net/http），或直接按 OpenAPI 实现。
2. 客户端初始化 &nomadkey.Client{ BaseURL, AppID, KeyRing }（默认 8 秒 HTTP 超时）。
3. 后台 goroutine 调用 Refresh 时，必须通过 var apiErr *nomadkey.APIError; errors.As(err, &apiErr) && apiErr.IsRevoked() 才清除本地 license.dat；其余网络/5xx/503 错误静默忽略。
4. 续费与增购使用 BuildCheckoutURLWithOptions(CheckoutURLOptions{ Intent: "renew_updates" | "add_seats", LicenseKey: ... })。
5. 远程更新调用 CheckUpdate() 后必须检查 resp.VerifiedManifest.OK == true，下载安装包仅接受 https:// 并核对 SHA-256。
6. 编写 go test 加载 spec/vectors.json 验证全部 21 条黄金用例（14 授权 + 2 指纹 + 5 更新清单）。
```

### 4. Python 3.10+

```text
请在当前 Python 3.10+ 项目中接入 NomadKey（范围：离线授权 + 收银/续费链接 + 远程更新验签）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>

【Python 专属约束】
1. 拷贝 sdk/python/nomadkey_client.py（仅需 cryptography>=41，Apache-2.0/BSD），或按 OpenAPI + cryptography 直接实现。
2. 注意 Python 中 isinstance(True, int) 为 True，校验 JSON 整数字段（iat/exp/updates_until）必须使用 type(x) is int 且严格拒绝带 '=' 填充的 Base64Url。
3. 使用 NomadKeyClient(base_url, app_id, key_ring, timeout=8.0)：
   - 启动调用 verify_offline_token() 秒级离线验签；needs_refresh 时在后台线程调用 refresh()，捕获 NomadKeyClientError 且仅在 err.is_revoked 为 True 时删除本地凭证。
   - UpdateExpired 时保留本地凭证，通过 build_checkout_url(intent="renew_updates", license_key=...) 引导续费。
   - 远程更新调用 check_update() 后必须检查 res["verified_manifest"].ok 为 True，下载仅走 HTTPS 并用 hashlib.sha256 校验文件。
4. 编写 pytest / unittest 加载 spec/vectors.json 跑通全部 21 条黄金向量（14 授权 + 2 指纹 + 5 更新清单）。
```

### 5. C# / .NET 8+（WPF / WinUI 3 / Avalonia / MAUI — 纯 OpenAPI）

```text
请在当前 C# / .NET 项目中按纯 OpenAPI 协议接入 NomadKey（零私有 SDK 依赖，涵盖离线授权 + 收银/续费 + 远程更新）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>

【C# / .NET 专属约束】
1. 密码学库选用宽松开源库 NSec.Cryptography 或 BouncyCastle.Cryptography（MIT），实现无填充 Base64Url 解码（严禁接受 '=' 填充），直接对解码后的原始 byte[] PayloadBytes 执行 Ed25519 验签（禁止 JSON 重序列化后验签）。
2. 硬件 ID：Windows 通过 Microsoft.Win32.Registry 读取 HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid（去除大括号和空白）；macOS/Linux 按规范采集；使用 SHA256.HashData(UTF8($"{machineId}:{APP_ID}")) 输出 64 位小写 Hex。
3. 网络层使用 HttpClient（Timeout = TimeSpan.FromSeconds(8)）直接调用冻结 REST 接口：
   - POST /api/v1/activate、POST /api/v1/refresh、POST /api/v1/deactivate、POST /api/v1/updates/check
   - 仅当 /api/v1/refresh 返回 HttpStatusCode.Forbidden (403) 且 error_code == "ERR_LICENSE_REVOKED" 时清理本地 license.dat。
4. 严格按 spec/PROTOCOL.md 第 5 节（7 步授权验签，含 type === null/不存在域隔离与 exp===null 仅限 perpetual）和第 8.3 节（6 步 signed_manifest 验签 + HTTPS 多镜像 + SHA-256 校验）实现。
5. 若使用 WPF WebView2 内嵌收银台（?embed=1），验签与授权门禁必须在 C# 原生层执行，不可仅靠前端 JS。
6. 编写 xUnit/NUnit 测试加载 spec/vectors.json 跑通全部 21 条黄金用例（14 授权 + 2 指纹 + 5 更新清单）。
```

### 6. Swift（macOS / iOS — CryptoKit 纯 OpenAPI）

```text
请在当前 Swift（macOS / iOS）项目中按纯 OpenAPI 协议接入 NomadKey（100% Apple CryptoKit + URLSession，零第三方依赖）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>

【Swift 专属约束】
1. 使用系统内置 CryptoKit（Curve25519.Signing.PublicKey(rawRepresentation:) + SHA256），零外部 Swift Package 依赖；自定义无填充 Base64Url 解码（拒绝 '=' 填充），直接对原始 Data（PayloadBytes）调用 isValidSignature(sigData, for: payloadData)。
2. 硬件指纹：macOS 通过 IOKit 读取 IOPlatformExpertDevice 的 kIOPlatformUUIDKey，经 SHA256("\(machineId):\(APP_ID)") 输出 64 位小写 Hex；离线凭证建议存于 Keychain 或 Application Support。
3. URLSessionConfiguration.timeoutIntervalForRequest = 8，直接对接 POST /api/v1/activate、/api/v1/refresh、/api/v1/deactivate、/api/v1/updates/check；仅在 HTTP 403 且 error_code == "ERR_LICENSE_REVOKED" 时删除本地凭证。
4. 严格执行 7 步离线验签（校验 type == nil 域隔离、exp == nil 仅允许 perpetual、UpdateExpired 保留本地凭证）及 6 步远程更新清单 signed_manifest 验签 + SHA-256 安装包校验。
5. 编写 XCTest / Swift Testing 加载 spec/vectors.json 验证全部 21 条黄金用例（14 授权 + 2 指纹 + 5 更新清单）。
```

### 7. C++ / Qt（libsodium / OpenSSL — 纯 OpenAPI）

```text
请在当前 C++17 / Qt 项目中按纯 OpenAPI 协议接入 NomadKey（零私有 SDK 依赖，涵盖离线授权 + 收银/续费 + 远程更新）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>

【C++ / Qt 专属约束】
1. 使用 libsodium（crypto_sign_verify_detached）或 OpenSSL 3（EVP_PKEY_ED25519）与 SHA-256，手写无填充 Base64Url 解码（严格拒绝 '=' 及非法字符），直接对原始字节 buffer PayloadBytes 验签，严禁经 nlohmann::json / QJsonDocument 重新序列化后再验签。
2. 硬件 ID：Windows 读注册表 HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid，macOS 读 IOPlatformUUID，Linux 读 /etc/machine-id，计算 lowercase_hex(SHA256(machine_id + ":" + APP_ID))。
3. 网络层（QNetworkAccessManager / libcurl）强制设置 8 秒超时，对接 /api/v1/activate、/refresh、/deactivate、/updates/check；仅在 HTTP 403 且 error_code == "ERR_LICENSE_REVOKED" 时清除本地凭证。
4. 严格落实 7 步离线授权验签（含 type 字段不存在校验、UpdateExpired 保留凭证、exp==null 仅限 perpetual 与时钟回拨高水位）及 6 步更新清单验签 + HTTPS 下载 SHA-256 校验。
5. 编写单元测试（GTest / Catch2 / QtTest）加载 spec/vectors.json 验证全部 21 条黄金向量（14 授权 + 2 指纹 + 5 更新清单）。
```

### 8. Java / Kotlin & Flutter / Dart（纯 OpenAPI）

```text
请在当前 <Java 17+ / Kotlin / Flutter Dart> 项目中按纯 OpenAPI 协议接入 NomadKey（零私有 SDK 依赖，涵盖离线授权 + 收银/续费 + 远程更新）。

【配置】
- BASE_URL: <BASE_URL>
- APP_ID: <APP_ID>
- KEY_RING: <KEY_RING_JSON>
- APP_BUILD_TS: <APP_BUILD_TS>

【平台专属约束】
1. Ed25519 原始公钥导入与验签：
   - Java 17+ / Kotlin：使用标准库 java.security（Ed25519 + X.509 SubjectPublicKeyInfo 12 字节固定前缀 302a300506032b6570032100 + 32 字节原始公钥），零第三方加密依赖；
   - Flutter / Dart：使用 MIT 协议 cryptography 包执行 Ed25519 与 SHA-256，桌面端需通过平台通道或原生层读取 MachineGuid / IOPlatformUUID / /etc/machine-id。
2. 无填充 Base64Url 解码（拒绝 '=' 填充），直接对原始字节 PayloadBytes 验签，严格忽略未知 JSON 字段。
3. 所有 REST 调用（/api/v1/activate、/refresh、/deactivate、/updates/check）强制 8 秒超时；仅在 HTTP 403 + ERR_LICENSE_REVOKED 时删除本地凭证；UpdateExpired 严禁删除凭证。
4. 完整实现 7 步离线授权验签（含 type 缺失校验、exp===null 仅限 perpetual、时钟回拨防护）与 6 步远程更新清单 signed_manifest 验签 + HTTPS 多镜像下载与 SHA-256 校验。
5. 编写单元测试加载 spec/vectors.json 跑通全部 21 条黄金用例（14 授权 + 2 指纹 + 5 更新清单）。
```
