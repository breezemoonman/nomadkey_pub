# NomadKey 协议规范 (v1.0 Frozen)

- **规范版本**: `1.0`
- **签发者标识 (`iss`)**: `nomadkey`
- **适用范围**: NomadKey 服务端与所有语言（Rust、Python、C#、Node.js、Go、Swift 等）客户端
- **兼容铁律**: `/api/v1/` 一经冻结，只允许向 JSON 响应与载荷追加可选字段，严禁删除、重命名已有字段或更改既有错误码语义。客户端**必须忽略未知 JSON 字段**。

---

## 1. 密码学与编码标准

1. **非对称签名算法**: `Ed25519`（RFC 8032）。
   - 每个应用在服务端动态注册时生成独立密钥对，私钥使用全局主密钥 `NOMADKEY_MASTER_KEK` 通过 `AES-256-GCM` 信封加密持久化。
   - 客户端仅在编译期硬编码本应用专属的 **32 字节原始公钥**（严禁内置私钥或任何对称 AppSecret）。
2. **Base64Url 编码**: 全协议统一采用 **无填充 URL 安全 Base64（RFC 4648 §5）**，字符集仅包含 `A-Z`、`a-z`、`0-9`、`-`、`_`，禁止末尾 `=` 填充。
3. **时间戳格式**: 所有时间字段（`iat`、`exp`、`updates_until`、`app_build_ts`）统一使用 **UTC 10 位 Unix 秒级整数**，禁止混用毫秒级时间戳。
4. **原始字节验签红线**:
   - 离线凭证格式固定为两段式字符串：`<Base64Url(PayloadBytes)>.<Base64Url(SignatureBytes)>`。
   - 客户端**必须直接对解码得到的 `PayloadBytes` 原始字节执行 Ed25519 验签**，验签通过后再将载荷按业务使用；严禁先反序列化 JSON 再重新序列化后验签。

---

## 2. 跨平台机器指纹规范 (`device_hash`)

客户端按以下公式计算当前设备的本应用专属指纹：

```text
device_hash = lowercase_hex(SHA-256(platform_machine_id + ":" + app_id))
```

各平台 `platform_machine_id` 采集来源（**禁止将网卡 MAC 地址、内网 IP 或主机名纳入指纹**）：

| 操作系统 | 稳定采集源 |
| :--- | :--- |
| Windows | 注册表 `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`（去除首尾空白与大括号） |
| macOS | `IOPlatformExpertDevice` 的 `IOPlatformUUID` |
| Linux | `/etc/machine-id`（不存在时回退 `/var/lib/dbus/machine-id`） |

输出必须是 64 位全小写十六进制字符串（正则 `^[0-9a-f]{64}$`）。

---

## 3. 离线授权凭证结构 (`LicensePayload`)

解码 `PayloadBytes` 后为 UTF-8 JSON 对象：

```json
{
  "v": 1,
  "iss": "nomadkey",
  "kid": "k1",
  "app_id": "app_a",
  "lic_id": "LIC_01JFK8A9B2C3D4E5",
  "license_mode": "perpetual",
  "tier": "pro",
  "device_hash": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "iat": 1765641600,
  "exp": null,
  "updates_until": null
}
```

### 字段语义与类型约束

| 字段 | 类型 | 必填 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `v` | `integer` | 是 | 协议版本号，当前固定为 `1` |
| `iss` | `string` | 是 | 签发者标识，固定为 `"nomadkey"` |
| `kid` | `string` | 是 | 密钥轮换编号（如 `"k1"`），客户端据此从内置 `KeyRing` 匹配对应 32 字节公钥 |
| `app_id` | `string` | 是 | 所属应用唯一标识，必须与客户端编译期写死的 `APP_ID` 完全一致 |
| `lic_id` | `string` | 是 | 授权记录唯一 ID |
| `license_mode` | `string` | 是 | 授权模式：`perpetual`（永久买断）、`subscription`（订阅）、`trial`（试用） |
| `tier` | `string` | 是 | 功能档位标识（如 `pro`、`team`、`trial`） |
| `device_hash` | `string` | 是 | 绑定的本机指纹，必须与本机实时计算值完全一致 |
| `iat` | `integer` | 是 | 凭证签发时间（Unix 秒） |
| `exp` | `integer \| null` | 是 | 凭证过期时间。**仅当 `license_mode === "perpetual"` 时允许为 `null`（真·离线永久）** |
| `updates_until` | `integer \| null` | 是 | 免费大版本更新截止时间；`null` 表示终身免费更新；非空时用于永久回退校验 |

---

## 4. 永久买断三种策略与服务端签发规则

服务端根据套餐 `offline_policy` 字段控制签发行为：

1. **`forever`（真·离线永久）**: 首次激活即签发 `license_mode="perpetual"` 且 `exp=null` 的凭证。客户端永久免续期、彻底断网永久可用。
2. **`two_stage_forever`（两阶段冷静期转永久，推荐默认）**:
   - 订单完成后前 `cooling_days`（默认 7 天）内激活，签发 `exp = iat + initial_ttl_days * 86400`（默认 14 天）的凭证，保留售后退款吊销窗口。
   - 超过 `cooling_until` 后客户端首次调用 `/api/v1/refresh` 时，若授权未吊销，服务端自动换发 `exp = null` 的真·离线永久凭证。
3. **`lease_180d`（长租约买断）**: 授权本身无到期日（`licenses.expires_at = NULL`），每次签发 `exp = iat + 180 * 86400`，附带离线宽限期，每半年静默续签一次。

若套餐配置了 `updates_months`（例如 12 个月），服务端在发码时将 `updates_until` 设为购买时间加对应月数；若为 `null` 则不限制版本更新。

---

## 5. 客户端离线验签算法（强制执行顺序）

客户端内置配置：
- `APP_ID`: 编译期常量
- `APP_BUILD_TS`: 编译期写死的当前版本构建时间戳（Unix 秒）
- `KEY_RING`: `Map<kid, Uint8Array(32)>`（支持密钥轮换平滑过渡）
- `GRACE_PERIOD_SECS`: 默认 `604800`（7 天）

验签必须严格按以下步骤执行，任一步骤失败立即返回对应状态：

1. **格式切分**: 将 `token.trim()` 按 `.` 拆分为 `parts`。若长度不等于 2 或任一段为空，返回 `Invalid`。
2. **严格解码**: 按无填充 Base64Url 解码 `payloadBytes = decode(parts[0])` 与 `sigBytes = decode(parts[1])`。若解码失败或 `sigBytes.length !== 64`，返回 `Invalid`。
3. **预解析密钥编号**: 将 `payloadBytes` 按 UTF-8 解析为 JSON 对象 `payload`。若解析失败、非对象或 `payload.kid` 不在本地 `KEY_RING` 中，返回 `Invalid`。
4. **密码学验签**: 使用 `KEY_RING[payload.kid]` 对 **原始字节 `payloadBytes`** 与 `sigBytes` 执行 `Ed25519.verify`。不通过立刻返回 `Invalid`。
5. **基础身份与防串用校验**:
   - 校验 `payload.v === 1` 且 `payload.iss === "nomadkey"`。
   - 校验 `payload.app_id === APP_ID`。
   - 校验 `payload.device_hash === local_device_hash`。
   - 校验 `payload.license_mode` 属于 `{"perpetual", "subscription", "trial"}`，且 `payload.tier`、`payload.lic_id` 为非空字符串、`payload.iat` 为正整数。
   - 任一项不满足，返回 `Invalid`。
6. **永久回退版本权校验**:
   - 若 `payload.updates_until !== null`：必须为整数；若 `APP_BUILD_TS` 大于 `payload.updates_until`，返回 `UpdateExpired`（客户端应引导用户升级更新权或回退至旧版本，**严禁删除本地凭证**）。
7. **有效期与买断分支校验**:
   - 若 `payload.exp === null`：
     - 若 `payload.license_mode !== "perpetual"`，判定为非法提权凭证，返回 `Invalid`。
     - 否则返回 `Active`，且 `needs_refresh = false`（永久离线凭证，不再需要联网续期，且跳过时钟回拨检测）。
   - 若 `payload.exp` 为整数：
     - 若 `now_ts` 小于等于 `payload.exp`：返回 `Active`，且当 `now_ts` 大于等于 `payload.iat + 604800` 时 `needs_refresh = true`。
     - 若 `now_ts` 大于 `payload.exp` 且小于等于 `payload.exp + GRACE_PERIOD_SECS`：返回 `GracePeriod`，`needs_refresh = true`。
     - 否则返回 `Invalid`（宽限期已耗尽）。

---

## 6. 动态付款通道协议约束

1. **引擎与配置分离**: 所有付款通道归属于三类固定引擎之一：
   - `manual_transfer`: 人工核账通道（微信、支付宝、银行卡、转数快、Wise 等）。
   - `crypto_onchain`: 链上自动核验通道（USDT / USDC 等 EVM 或 TRC20 代币）。
   - `webhook_gateway`: 预留第三方官方支付回调通道。
2. **敏感信息延迟暴露**: `GET /api/v1/apps/{app_id}/catalog` 仅返回通道 ID、名称、币种与图标类型，**禁止在公开目录返回真实银行卡号、真实收款人姓氏、收款码内容或钱包地址**；上述信息仅在 `POST /api/v1/orders` 下单成功后于专属订单详情页返回。
3. **下单强快照**: 订单创建瞬间将当前生效通道的配置固化写入 `orders.channel_snapshot_json`，后续修改、停用或轮换后台通道配置不影响在途订单与历史账单。
4. **防假币与防重放（`crypto_onchain`）**: 必须硬编码比对通道配置中的官方代币合约地址，并对 `tx_hash` 建立全局唯一约束。
5. **高危变更审计**: 任何对 `payment_channels` 的新增、修改与启停操作，必须写入 `audit_logs` 并立即发送不可关闭的管理端高危告警推送。

---

## 7. 客户端非密码学强制验收清单

所有语言客户端接入前，除 100% 跑通 `spec/vectors.json` 外，必须逐条通过以下 5 项验收：

1. **异步不阻塞**: 启动时优先本地离线验签并拉起主界面；所有网络请求设置 5 至 8 秒超时，严禁阻塞 UI 主线程。
2. **弱网零误杀**: 静默续期遇到网络超时、DNS 抖动或 5xx 错误时，必须保留本地 `license.dat` 与当前状态，不得弹出报错打断用户。
3. **精准吊销**: 仅当 `/api/v1/refresh` 明确返回 HTTP `403` 且 `error_code === "ERR_LICENSE_REVOKED"` 时，才清除本地凭证并降级。
4. **时钟回拨防护**: 对非永久凭证（`exp !== null`），本地持久化高水位时间戳 `last_seen_ts`；若当前系统时间早于 `last_seen_ts - 86400`，强制触发一次联网续期以服务端时间为准。对真·离线永久凭证（`exp === null`），跳过时钟回拨检查。
5. **内核级验签**: 带 WebView 的桌面应用（Tauri / Electron / WPF WebView2）必须在原生后端内核完成验签与业务拦截，禁止仅依赖前端 JS 布尔值解锁功能。

---

## 8. 远程更新与升级路径协议（v1.0 增量扩展）

- **兼容性声明**: 本节为 `/api/v1/` 的纯增量扩展。不接入远程更新的客户端不受任何影响；接入方直接复用编译期已内置的 `APP_ID` 与 `KEY_RING`（32 字节原始 Ed25519 公钥），无需引入第二套密钥体系。
- **控制面与数据面分离**: NomadKey 仅签发带 Ed25519 签名的升级清单并规划升级路径，不代理或中转安装包二进制流量；安装包托管在外部对象存储、CDN 或 GitHub Releases，并由清单内的 `sha256` 保证完整度。

### 8.1 签名更新清单格式 (`SignedUpdateManifest`)

服务端返回的 `signed_manifest` 采用与第 1 节离线授权凭证完全一致的两段式封装：

```text
<Base64Url(ManifestBytes)>.<Base64Url(SignatureBytes)>
```

解码 `ManifestBytes` 后为 UTF-8 JSON 对象（客户端同样**必须先对原始字节 `ManifestBytes` 验签，且忽略未知扩展字段**）：

```json
{
  "v": 1,
  "iss": "nomadkey",
  "type": "update_manifest",
  "kid": "k1",
  "app_id": "portlens",
  "channel": "stable",
  "platform": "windows-x64",
  "iat": 1765641600,
  "exp": 1765645200,
  "force_min_version": "1.2.0",
  "eligible_release": {
    "version": "1.5.0",
    "version_code": 10500,
    "build_ts": 1762000000,
    "is_bridge_release": true,
    "mandatory": false,
    "release_notes": "完成本地配置库迁移，为升级 v2.0 做准备。",
    "published_at": 1762003600,
    "artifact": {
      "urls": [
        "[https://dl.yourdomain.com/portlens/v1.5.0/PortLens-1.5.0-x64.exe](https://dl.yourdomain.com/portlens/v1.5.0/PortLens-1.5.0-x64.exe)",
        "[https://github.com/owner/portlens/releases/download/v1.5.0/PortLens-1.5.0-x64.exe](https://github.com/owner/portlens/releases/download/v1.5.0/PortLens-1.5.0-x64.exe)"
      ],
      "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "size_bytes": 18452910,
      "installer_type": "nsis"
    }
  },
  "latest_release": {
    "version": "2.0.0",
    "version_code": 20000,
    "build_ts": 1765600000,
    "release_notes": "全新内核架构与性能提升。",
    "requires_update_renewal": true,
    "renewal_url": "[https://license.yourdomain.com/buy/portlens?intent=renew_updates](https://license.yourdomain.com/buy/portlens?intent=renew_updates)"
  }
}
```

#### 清单关键字段约束

| 字段 | 类型 | 必填 | 约束与安全语义 |
| :--- | :--- | :--- | :--- |
| `v` | `integer` | 是 | 协议版本号，固定为 `1` |
| `iss` | `string` | 是 | 签发者标识，固定为 `"nomadkey"` |
| `type` | `string` | 是 | **协议域隔离标识**，固定为 `"update_manifest"`，严禁与离线授权凭证混用 |
| `kid` | `string` | 是 | 签名所用密钥编号，客户端从同一 `KEY_RING` 查找公钥 |
| `app_id` | `string` | 是 | 所属应用 ID，必须与客户端编译期常量 `APP_ID` 一致 |
| `channel` | `string` | 是 | 更新轨道：`stable`、`beta`、`canary` |
| `platform` | `string` | 是 | 目标平台标识（如 `windows-x64`、`darwin-arm64`、`darwin-x64`、`linux-x64`） |
| `iat` | `integer` | 是 | 清单签发时间（UTC 10 位 Unix 秒） |
| `exp` | `integer` | 是 | 清单短期有效期（默认 `iat + 3600`），防止攻击者长期重放已被 `yanked` 撤回的旧版本清单 |
| `force_min_version` | `string \| null` | 是 | 应用配置的最低可用版本；低于此版本时客户端应提示强制更新 |
| `eligible_release` | `object \| null` | 是 | 当前设备在**跳板约束 + 灰度规则 + `updates_until` 权限**下应执行的下一跳升级目标；无可用升级时为 `null` |
| `latest_release` | `object \| null` | 是 | 当全局最新可见版本因超出 `updates_until` 或被跳板阻断而暂不可直升时，提供版本提示与更新权续费入口；否则可为 `null` |

---

### 8.2 服务端升级路径解析与 `updates_until` 联动算法

服务端收到 `POST /api/v1/updates/check` 后，按以下确定性步骤规划升级路径：

1. **状态与平台过滤**:
   - 查询目标 `app_id` 与 `channel` 下所有 `status === "published"` 的发布记录（自动屏蔽 `draft` 草稿与 `yanked` 撤回版本）。
   - 仅保留 `artifacts` 中包含请求 `platform` 产物的版本，并按 `version_code` 严格升序排列。
2. **确定性灰度放量判定 (`rollout_percent`)**:
   - 若某版本的 `rollout_percent === 100`，对全部设备可见。
   - 若 `rollout_percent` 在 `1` 至 `99` 之间：仅当请求携带合法 `device_hash` 时参与灰度计算；取 `SHA-256(device_hash + ":" + version)` 的前 4 字节无符号大端整数 `u32`，计算 `bucket = u32 % 100`，当且仅当 `bucket` 小于 `rollout_percent` 时对该设备可见。
   - 若 `rollout_percent === 0`，跳过该版本。
3. **过滤低版本**:
   - 剔除所有 `version_code` 小于等于当前版本的记录（若客户端未传 `current_version_code`，服务端通过精确匹配 `current_version` 或 SemVer 比较推导当前位置）。
4. **`updates_until` 永久回退权属切分**:
   - 若请求体携带离线凭证 `token`：服务端必须先用本应用 `KEY_RING` 执行 Ed25519 验签并校验 `app_id`（若提供 `device_hash` 则一并比对），验签通过后提取 `updates_until`。**严禁将 `token` 放入 URL Query，防止暴露在访问日志中。**
   - 定义免费可升集合 `EligibleSet`：
     - 当 `updates_until === null`（终身更新权）或未启用授权截断策略时，`EligibleSet` 等于全部灰度可见的高版本集合。
     - 当 `updates_until` 为整数时，仅包含满足 `release.build_ts` 小于等于 `updates_until` 的版本，**从根源防止永久回退老用户误升超期大版本后触发 `UpdateExpired`**。
5. **多跳跳板路径决策 (Multi-Hop Bridge)**:
   - 若 `EligibleSet` 为空，`eligible_release = null`。
   - 否则在 `EligibleSet` 中按 `version_code` 升序查找：
     - **规则 A（必经跳板优先）**: 若存在 `is_bridge_release === true` 且满足前置版本兼容条件（`min_upgrade_from === null` 或当前版本大于等于 `min_upgrade_from`）的版本，选择其中 `version_code` 最小的作为下一跳 `eligible_release`。
     - **规则 B（直达最高兼容版）**: 若无必经跳板，优先选择 `EligibleSet` 中 `version_code` 最大且满足 `min_upgrade_from` 条件的目标版本；若最高版本的 `min_upgrade_from` 高于当前版本，则向低版本回溯，选取首个满足前置条件的过渡版本作为下一跳。
6. **超权新版本提示 (`latest_release`)**:
   - 记全部灰度可见高版本中的最高版本为 `top`。
   - 若 `top` 存在且（`eligible_release === null` 或 `top.version_code` 大于 `eligible_release.version_code`），将 `top` 写入 `latest_release`：
     - 若 `updates_until !== null` 且 `top.build_ts` 大于 `updates_until`，置 `requires_update_renewal = true` 并附带应用配置的 `renewal_url`。
     - 若仅因中间存在跳板版本而尚未一步直达，置 `requires_update_renewal = false`。

---

### 8.3 客户端更新验签与安装安全算法（强制执行顺序）

客户端收到响应中的 `signed_manifest` 后，必须严格按以下 6 步执行，任一步骤失败立即中止更新：

1. **格式切分与解码**: 将 `signed_manifest.trim()` 按 `.` 拆为两段，按无填充 Base64Url 解码得到 `manifestBytes` 与 `sigBytes`（`sigBytes.length === 64`）。
2. **原始字节 Ed25519 验签**: 解析 `manifestBytes` 中的 `kid`，从编译期 `KEY_RING` 取 32 字节公钥，直接对 **原始字节 `manifestBytes`** 执行 `Ed25519.verify`。
3. **防跨协议与防重放校验**:
   - 校验 `v === 1`、`iss === "nomadkey"`、`type === "update_manifest"`。
   - 校验 `app_id === APP_ID` 且 `platform === local_platform`。
   - 校验 `now_ts` 小于等于 `exp`（拦截过期或被重放的旧清单）。
4. **本地双保险检查（防降级与防超权）**:
   - 若 `eligible_release === null`：无可用免费升级（若 `latest_release.requires_update_renewal === true`，可仅向用户展示新版本亮点与续费入口）。
   - 校验 `eligible_release.version_code` 大于本地 `APP_VERSION_CODE`（防止降级攻击）。
   - 若本地持有有效离线凭证且 `updates_until !== null`，客户端下载前必须再次本地校验 `eligible_release.build_ts` 小于等于本地 `updates_until`。
5. **多镜像容错下载**:
   - 按 `artifact.urls` 列表顺序尝试 HTTPS 下载（严禁接受明文 `http://`）；当前镜像连接超时或返回非 2xx 时自动回退下一镜像地址。
6. **安装包完整性强校验**:
   - 下载完成后计算本地临时文件的 `SHA-256`（64 位小写十六进制），必须与签名清单内的 `artifact.sha256`（以及 `size_bytes`）逐字节一致。
   - 校验失败必须立刻删除临时文件并报错，**严禁执行或拉起校验未通过的安装程序**。
