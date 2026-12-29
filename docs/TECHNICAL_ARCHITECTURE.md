# NomadKey 完整技术架构与工程实现文档

> 适用版本：**v1.0.0**  
> 唯一协议事实来源（SSOT）：[`spec/PROTOCOL.md`](../spec/PROTOCOL.md) · [`spec/openapi.yaml`](../spec/openapi.yaml) · [`spec/vectors.json`](../spec/vectors.json)  
> 工程红线宪章：[`AGENTS.md`](../AGENTS.md)

本文档面向架构师、后端/前端研发人员及自托管运维工程师，系统性阐述 NomadKey 的架构边界、数据库模型、冷热分离与并发一致性机制、密码学纵深防御体系、收款与原子履约状态机、远程更新路径引擎及双栖部署架构。

---

## 目录

1. [架构原则与工程红线](#1-架构原则与工程红线)
2. [系统整体架构与分层边界](#2-系统整体架构与分层边界)
3. [双栖运行时与冷热数据分离设计](#3-双栖运行时与冷热数据分离设计)
4. [数据库 Schema、索引与增量迁移](#4-数据库-schema索引与增量迁移)
5. [密码学体系与纵深安全架构](#5-密码学体系与纵深安全架构)
6. [支付核验、优惠码与统一原子履约引擎](#6-支付核验优惠码与统一原子履约引擎)
7. [远程更新路径规划与 Tauri v2 协议引擎](#7-远程更新路径规划与-tauri-v2-协议引擎)
8. [前端三端一体化架构（Svelte 5）](#8-前端三端一体化架构svelte-5)
9. [部署拓扑、Day-2 运维与质量门禁](#9-部署拓扑day-2-运维与质量门禁)

---

## 1. 架构原则与工程红线

NomadKey 从立项起即定位为**可长期免维护（Set-and-Forget）、零云厂商锁定、宽松开源**的商业化基础设施，全部业务源码受 [`scripts/check-code-guard.mjs`](../scripts/check-code-guard.mjs) 与 [`scripts/check-licenses.mjs`](../scripts/check-licenses.mjs) 自动化门禁强约束：

1. **六边形纯内核（Ports & Adapters）**：`server/src/core/` 严禁导入 `../adapters/`、`../routes/`、`../entries/`、`hono`、`better-sqlite3`、`@cloudflare/*` 或任何 `node:*` 私有模块；全部加解密与哈希仅依赖标准 `globalThis.crypto.subtle`（Web Crypto API）与标准 `fetch` / `BigInt`。
2. **单文件长度硬上限**：所有业务源码（`server/src/**`、`web/src/**`）单文件严禁超过 **600 行**（480 行触发拆分预警），强制按高内聚业务职责拆分模块。
3. **零实验特性**：仅使用 GA 稳定技术栈（Node.js 22 LTS、TypeScript 5.7+ 严格模式、Hono v4、Zod、Svelte 5、`better-sqlite3`、Cloudflare Workers & D1 正式版 API），禁用 `node:sqlite` 及一切 `--experimental-*` / `unstable_*` 特性。
4. **契约先行与零漂移**：冻结 `/api/v1/` 客户端接口与错误码枚举，任何改动均须通过 `spec/gen_vectors.mjs --check` 验证 21 条黄金向量（14 授权 + 2 指纹 + 5 更新清单）零漂移；无状态客户端与公开 OpenAPI 路由原生支持无凭证 CORS（`Access-Control-Allow-Origin: *`，严禁携带 Cookie，且严格隔离 `/admin` 与 `/portal`）。
5. **宽松开源合规**：生产依赖树强制审计，仅允许 `MIT` / `MIT-0` / `Apache-2.0` / `BSD` / `ISC` / 公有领域协议，阻断任何传染性许可证。

---

## 2. 系统整体架构与分层边界

```mermaid
flowchart TB
  subgraph Clients["客户端与接入方"]
    Desktop["桌面端 / CLI / Tauri / Electron<br/>(Ed25519 本地离线验签)"]
    BuyerWeb["买家浏览器<br/>(/p/:app_id · /buy/:app_id · /order · /portal)"]
    AdminWeb["运营管理端<br/>(/admin · Cookie + TOTP 2FA)"]
    PayGW["外部支付网关 / 公链节点<br/>(Webhook HMAC / Stripe / EVM / TRON)"]
  end

  subgraph Entries["双栖运行入口 (server/src/entries)"]
    CF["cf-worker.ts<br/>Cloudflare Workers + D1"]
    Node["node-server.ts<br/>Node.js 22 + better-sqlite3 WAL + SPA 托管"]
  end

  subgraph Routes["HTTP 协议与编排层 (server/src/routes)"]
    MW["security_middleware.ts<br/>安全头 / 维护窗 / 限流 / Cookie+CSRF / TOTP"]
    ClientAPI["v1-client.ts<br/>/activate /refresh /deactivate /updates"]
    CheckoutAPI["app.ts + order_proof_handler.ts + webhook_routes.ts"]
    FulfillSvc["order_fulfill_service.ts<br/>统一原子履约 (新购 / 续费 / 增购)"]
    PortalAPI["v1-portal.ts<br/>免密 OTP + 无状态门户"]
    AdminAPI["admin_routes.ts + admin_key_routes.ts<br/>admin_ops_routes.ts + admin_coupon_routes.ts"]
    LandingAPI["landing_routes.ts<br/>/p/:appId Null-Origin 沙盒直出"]
  end

  subgraph Core["六边形纯内核 (server/src/core · 零外部运行依赖)"]
    Crypto["crypto.ts / crypto_envelope.ts / security_crypto.ts"]
    Chain["crypto_chain.ts (官方合约 + BigInt)"]
    WebhookCore["webhook_verify.ts (HMAC + Stripe)"]
    CouponCore["coupon.ts (折扣与校验)"]
    ReleaseCore["release_resolver.ts (灰度 + 跳板 + updates_until)"]
    PolicyCore["fulfillment_policy.ts + landing_page.ts"]
  end

  subgraph Adapters["基础设施适配器 (server/src/adapters)"]
    QueryStore["studio-query-store.ts<br/>流水表 DB 直查 + SQL 条件原子写"]
    Repo["studio-repository.ts + studio-hydrate.ts<br/>配置表轻量同步"]
    AuxStores["card-pool-store / coupon-store / landing-page-store / rate-limit-store"]
    Notify["mail-http.ts + push-custom.ts"]
  end

  subgraph DB["跨云统一存储"]
    SQLiteD1[("SQLite (better-sqlite3 WAL)<br/>或 Cloudflare D1")]
  end

  Desktop --> Entries
  BuyerWeb --> Entries
  AdminWeb --> Entries
  PayGW --> Entries
  Entries --> MW --> Routes
  Routes --> Core
  Routes --> Adapters
  Adapters --> SQLiteD1
```

### 核心模块职责速查

| 目录 / 文件 | 核心职责 |
| :--- | :--- |
| `server/src/core/crypto*.ts` | Ed25519 密钥对生成、原始字节签发与 7 步离线验签器、AES-256-GCM 私钥信封加解密、有界 `CryptoKey` LRU 缓存 |
| `server/src/core/security_crypto.ts` | SHA-256 哈希、常量时间字符串比对、Admin/Portal 无状态 HMAC 会话签发与校验、RFC 6238 TOTP 生成与验码 |
| `server/src/core/crypto_chain.ts` | BSC / Polygon / Arbitrum / Ethereum / TRON 五链官方 USDT/USDC 合约白名单核验与 `BigInt` 零浮点误差金额比对 |
| `server/src/core/webhook_verify.ts` | 标准 NomadKey HMAC-SHA256 与 Stripe `Stripe-Signature` 验签、防重放时间戳窗口校验、载荷解析 |
| `server/src/core/coupon.ts` | 优惠码规范化、适用范围/门槛/效期/次数判定、折后金额计算（底价 0.01 防零元绕过） |
| `server/src/core/release_resolver.ts` | SemVer 2.0.0 比较、SHA-256 确定性灰度分桶、多跳跳板路径规划、`updates_until` 权限截断、签名更新清单签发 |
| `server/src/core/landing_page.ts` | 静态展示页 512 KB 体积校验、SHA-256 ETag 计算、Null-Origin 沙盒 CSP 构造与占位符安全转义替换 |
| `server/src/adapters/studio-query-store.ts` | 订单、授权、设备绑定、Webhook 幂等事件的索引直查与 SQL 条件原子更新 |
| `server/src/routes/order_fulfill_service.ts` | 统一原子履约收口（支持 `new` / `renew_updates` / `add_seats`、卡密池抢占与失败补偿回滚） |

---

## 3. 双栖运行时与冷热数据分离设计

### 3.1 零锁定双栖入口
同一份 `createNomadKeyApp()`（[`server/src/app.ts`](../server/src/app.ts)）运行在两套完全等价的入口中：
- **Cloudflare Workers + D1**（[`server/src/entries/cf-worker.ts`](../server/src/entries/cf-worker.ts)）：使用 `createD1Executor(env.DB)` 实现极简 `SqlExecutor` 接口，零 Node 私有依赖；同时启用基于 `ephemeral_kv` 表的分布式限流存储（`createPersistentRateLimitStore`），消除多 Isolate 限流计数隔离。
- **Node.js 22 LTS + SQLite**（[`server/src/entries/node-server.ts`](../server/src/entries/node-server.ts)）：固定使用稳定 MIT 协议的 `better-sqlite3`，自动配置生产级 WAL 调优参数（`journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`、`cache_size=-64000`、`temp_store=MEMORY`、`mmap_size=268435456`），可选 `SERVE_WEB_DIST=1` 直接托管带内存缓存、gzip 与 `ETag/304` 协商的前端静态资源。

### 3.2 冷热数据分离架构
为彻底消除海量订单/授权增长后触发 Cloudflare Workers 128 MB 内存天花板与整库重水合抖动，系统采用**冷热分层数据访问**：

- **低频配置热缓存（`system_settings`、`apps`、`payment_channels`、`app_releases`）**：
  - 启动时水合至内存，并通过 `system_settings.state_version` 维护全局单调版本号。
  - Workers 实例在每次请求入口调用 `syncIfStale()`，检测到版本号变更时仅调用 `syncConfigFromDatabase()` 刷新上述 4 张配置表，**不再扫描任何流水表**。
- **高增长流水表直查 DB（`orders`、`licenses`、`device_bindings`、`coupons`、`card_pool`、`webhook_events`、`audit_logs`）**：
  - 通过 [`store_access.ts`](../server/src/routes/store_access.ts) 与 [`studio-query-store.ts`](../server/src/adapters/studio-query-store.ts) 直接命中数据库主键与二级索引读写；无持久化（纯内存单元测试模式）时自动回退至 `WeakMap` 挂载的 O(1) 二级索引（[`studio_index.ts`](../server/src/routes/studio_index.ts)）。
  - 并发发卡、预置卡密池弹卡、优惠码核销、Webhook 事件去重均通过**数据库级条件原子 `UPDATE` 与唯一索引**保证多实例强一致。

---

## 4. 数据库 Schema、索引与增量迁移

数据库严格限定使用 SQLite 与 Cloudflare D1 100% 兼容的基础类型（`TEXT`、`INTEGER`、`REAL`），全库时间戳统一为 **10 位 UTC Unix 秒级整数**。

- 完整初始化脚本：[`server/drizzle/0000_init.sql`](../server/drizzle/0000_init.sql)
- 运行时幂等自愈迁移：[`server/src/adapters/db-schema.ts`](../server/src/adapters/db-schema.ts) 的 `ensureDatabaseSchema()`，服务启动时自动建表并按 `PRAGMA table_info` 幂等校验表结构。

### 数据表清单（13 张核心表）

| 表名 | 核心用途 | 关键约束与索引 |
| :--- | :--- | :--- |
| `system_settings` | 全局配置（`global_auto_enabled`、`state_version`、加密 TOTP 密钥、加密通道 Webhook 密钥） | `PRIMARY KEY(key)`；敏感值 `is_encrypted=1` 经 KEK 信封加密 |
| `apps` | 多应用注册信息、当前 Ed25519 公私钥、历史公钥环、`pending_key_json` 待激活密钥、套餐与通道覆写、`update_config_json`（含 `max_unbinds_30d`） | `PRIMARY KEY(id)`；私钥密文存储 |
| `payment_channels` | 动态收款通道实例（`manual_transfer` / `crypto_onchain` / `webhook_gateway`） | `UNIQUE(code)`；`CHECK` 约束引擎与放行模式 |
| `orders` | 锁价订单、通道快照、凭证、交易哈希、`order_intent`、`target_license_id`、`coupon_code`、`discount_amount` | `uq_orders_tx_hash`（非空 `tx_hash` 全局唯一防重放）；`idx_orders_status_created` |
| `licenses` | 已签发授权权证（模式、席位、`exp`、`updates_until`、吊销状态与生命周期元数据） | `UNIQUE(license_key)`；`uq_licenses_order_id`（单笔订单防双发）；`idx_licenses_owner_email` |
| `device_bindings` | 授权绑定的终端设备指纹（`active` / `unbound`、`bound_at`、`unbound_at`） | `idx_device_bindings_license(license_id, status)` |
| `app_releases` | 软件发布版本节点（轨道、版本号/构建号、跳板标识、灰度比例、多平台产物 JSON） | `uq_app_releases_version(app_id, channel, version)`；`idx_app_releases_lookup` |
| `card_pool` | 预置卡密池库存（`available` / `sold` / `disabled`） | `UNIQUE(card_secret)`；`idx_card_pool_available` 支撑 FIFO 原子抢占 |
| `coupons` | 促销优惠码（百分比/固定额、适用应用/币种、最低门槛、核销上限与计数、有效期） | `UNIQUE(code)`；`idx_coupons_code_enabled` |
| `webhook_events` | 支付网关 Webhook 事件级幂等去重表 | `PRIMARY KEY(event_id)` |
| `ephemeral_kv` | 跨实例临时键值存储（门户 OTP、TOTP 绑定/换绑引导态、分布式限流桶） | `PRIMARY KEY(key)`；`idx_ephemeral_kv_exp` |
| `app_landing_pages` | 应用独立静态 HTML 展示页（内容、SHA-256、体积、脚本开关） | `PRIMARY KEY(app_id)` |
| `audit_logs` | 全量不可变管理与高危操作审计追踪日志 | `PRIMARY KEY(id)` |

---

## 5. 密码学体系与纵深安全架构

### 5.1 两层密钥模型与 KEK 信封加密
1. **主加密密钥（`NOMADKEY_MASTER_KEK`）**：32 字节（64 位 Hex）环境变量密钥，不落库。通过 HKDF/SHA-256 派生加密密钥，以 `AES-256-GCM` + 随机 96-bit IV + 绑定实体标识的 AAD 加密每个应用的 Ed25519 PKCS#8 私钥、TOTP 密钥与通道 Webhook 密钥。
2. **主密钥无痛轮换（`ops.py rotate-kek`）**：在原子事务内用旧 KEK 解密、新 KEK 重加密全部 4 类 KEK 密文存储（`apps.encrypted_private_key`、`apps.pending_key_json`、`system_settings` 中 `is_encrypted=1` 的 TOTP/Webhook 密钥、以及历史 `enc:v1:` 格式的 `orders.access_token_hash`）并逐条回验。**不改变应用的 Ed25519 公私钥，已发布客户端完全零感知。**
3. **应用级 Ed25519 密钥隔离**：每个应用拥有独立 Ed25519 密钥对，客户端编译期仅锚定本应用的 32 字节原始公钥集合（`KEY_RING`），彻底杜绝跨应用伪造与跨应用串用。

### 5.2 两阶段平滑密钥轮换机制（Zero-Downtime Key Rotation）
离线授权的信任根固化在客户端二进制的 `KEY_RING` 中。若直接覆盖私钥会导致尚未升级的老客户端在激活/续期/更新时触发 `unknown_kid`。因此 NomadKey 将常规轮换设计为严格两阶段：

```mermaid
sequenceDiagram
  autonumber
  participant Admin as 管理员
  participant Server as NomadKey 服务端
  participant OldClient as 老版本客户端 (KEY_RING: k1)
  participant NewClient as 新版本客户端 (KEY_RING: k1, k2)

  Admin->>Server: POST /admin/apps/:id/keys/stage (阶段1: 预生成 k2)
  Server-->>Admin: 落库 pending_key_json=k2，返回合并 KEY_RING {k1, k2}
  Note over Server: 此时服务端仍使用 k1 私钥签发所有凭证与更新清单
  OldClient->>Server: /activate, /refresh, /updates/check
  Server-->>OldClient: 使用 k1 签名（老客户端零中断，可平滑升级到新版）
  Admin->>NewClient: 编入 KEY_RING {k1, k2} 并发布新版安装包
  Admin->>Server: POST /admin/apps/:id/keys/promote (阶段2: 激活切换)
  Server-->>Admin: 当前签发私钥切至 k2，k1 公钥移入 previous_public_keys
  NewClient->>Server: /activate, /refresh
  Server-->>NewClient: 使用 k2 签名（新版同时兼容旧 k1 离线凭证与新 k2 凭证）
```

> 应急止损场景（私钥确认泄露）仍保留「应急立即轮换」通道，前端强制要求手动输入 `app_id` 并通过 TOTP 二次核验方可触发。

### 5.3 协议域隔离与零信任防线
- **原始字节验签**：离线凭证与更新清单均采用 `<Base64Url(RawBytes)>.<Base64Url(Ed25519Sig)>`，强制直接对原始 UTF-8 字节验签，严禁反序列化后重拼 JSON 验签。
- **跨协议域隔离**：更新清单载荷强制声明 `"type": "update_manifest"` 并附加短期 `exp`（默认 3600 秒）；离线授权验签器（服务端及 JS/Go/Python/Rust 四语言 SDK）严格要求 `payload.type === undefined`，确保两类签名载荷绝不可互换重放。
- **权限提权与停权防线**：签发端与验签端双重强校验——`exp === null` 仅允许 `license_mode === "perpetual"`；授权处于 `suspended` 或 `revoked` 时统一阻断 `/activate`、`/refresh` 与老客 `renew_updates` / `add_seats` 下单。
- **管理端多重防护**：
  - 浏览器会话使用 `HttpOnly; SameSite=Strict; Secure` Cookie + 写操作同源 `Origin` CSRF 校验，登出时按会话 `jti` 写入 `ephemeral_kv` 即时吊销；
  - 登录、关闭/换绑 TOTP 与全部高危写操作共享统一的跨实例 TOTP 防重放存储（基于 `ephemeral_kv`）；
  - 首次登录未配置 TOTP 时，服务端对所有高危端点返回 `403 ERR_TOTP_SETUP_REQUIRED` 硬拦截（生产环境 `strictProd=true` 自动无视开发态跳过开关，同时默认关闭 `NOMADKEY_SEED_DEMO` 演示数据灌入）。
- **抗点击劫持、防大包滥用与数据脱敏隔离**：
  - [`web/public/_headers`](../web/public/_headers) 默认为前端页面下发 `X-Frame-Options: DENY` 与 `Content-Security-Policy: frame-ancestors 'none'`；`?embed=1` 模式彻底移除对 URL `parent_origin` 参数的信任，仅在浏览器原生 `document.referrer` 来源命中安全约束时才发送 `postMessage`；
  - 全局路由接入官方 `hono/body-limit` 应用层请求体上限（默认 `128 KB`，静态展示页上传路由 `/landing` 为 `1 MB`）；`ephemeral_kv` 限流表内置按写入次数/时间窗口触发的惰性过期清理，防止长周期表膨胀；
  - `/api/v1/public/apps/:appId/catalog` 严格剥离真实银行卡号、收款二维码原文、钱包地址、Webhook 密钥以及内部自动放行阈值与熔断态；通道 `webhook_secret` 仅写不回显（管理端只读 `has_webhook_secret`）；
  - 订单查单令牌仅在下单响应返回一次明文，服务端仅存单向 `sha256:` 哈希，前端通过 URL Fragment `#t=...` 与 `X-NomadKey-Token` 请求头传递，避免暴露在服务器/CDN 访问日志与 `Referer` 中；
  - 买家门户 OTP 具备单邮箱 60 秒冷却与 10 分钟窗口防轰炸，解绑接口同步接入分布式限流；
  - `/p/:appId` 静态展示页强制下发不含 `allow-same-origin` 的 `CSP: sandbox`，将用户托管 HTML 隔离至独立匿名源（`null origin`），彻底阻断 Stored XSS 窃取管理会话。
- **只读维护窗**：开启 `NOMADKEY_MAINTENANCE_MODE=1` 后，全局中间件放行 `/health`、只读 GET、存量客户端 `/api/v1/refresh`、`/api/v1/updates/check` 与 `/api/v1/admin/*`，优雅拦截公共写请求并返回 `503 ERR_MAINTENANCE_MODE`。

---

## 6. 支付核验、优惠码与统一原子履约引擎

### 6.1 三大支付核验引擎
| 引擎类型 | 典型渠道 | 核验与防欺诈机制 |
| :--- | :--- | :--- |
| `manual_transfer` | 微信、支付宝、银行卡、转数快、Wise | 强制锁定 `manual_review`（Schema 校验拒绝配置自动放行）；下单冻结不可变 `channel_snapshot` 与 6 位 `memo_code` 核对码，买家提交凭证后推送审核队列。 |
| `crypto_onchain` | BSC / Polygon / Arbitrum / Ethereum / TRON 链上 USDT/USDC | 订单自动附加防撞随机三位小数尾数；[`crypto_chain.ts`](../server/src/core/crypto_chain.ts) 硬编码比对官方代币合约地址拦截假币空投，以 `BigInt` 零浮点误差核算实付金额，强制 8 秒 RPC 超时与区块时间戳防历史交易重放（`txTs < order.created_at - 60` 拒收 `stale_tx`），`uq_orders_tx_hash` 唯一索引防止一笔转账重复领码；少付自动安全降级为 `reviewing`。 |
| `webhook_gateway` | Stripe Checkout/PaymentIntent、自定义中转网关（易支付/支付宝当面付等） | [`webhook_verify.ts`](../server/src/core/webhook_verify.ts) 支持标准 NomadKey HMAC-SHA256 与原生 `Stripe-Signature` 验签，校验 ±300s 时间戳防重放，写入 `webhook_events` 保证事件级幂等；走同一套风控阈值与全局熔断判断。 |

### 6.2 优惠码与订单意图
下单接口 `POST /api/v1/orders` 由服务端执行权威算价，不信任前端任何价格参数：
1. **三种订单意图（`order_intent`）**：
   - `new`（默认）：新购授权，支持基础价 + 团队席位阶梯加价；
   - `renew_updates`：老客续费更新权/订阅延期，强校验 `target_license_key` 存在、归属同一应用且未吊销；
   - `add_seats`：老客增购设备席位，按套餐 `extra_seat_prices`（缺省按单席均价）计算增购费。
2. **优惠码核销与名额回收**：通过 `POST /api/v1/public/coupons/validate` 预览折扣；下单时在服务端重算并通过 SQL 条件 `UPDATE coupons SET used_count = used_count + 1 WHERE id = ? AND (max_uses IS NULL OR used_count < max_uses)` 结合底层 `changes === 1` 原子扣减，杜绝并发超领；订单落库失败、超时过期或人工驳回时自动原子释放优惠码名额。

### 6.3 统一原子履约状态机（`executeOrderFulfillment`）

```mermaid
stateDiagram-v2
  [*] --> pending: POST /api/v1/orders (锁价30分钟 + 固化快照)
  pending --> expired: 超过 expires_at (1800s)
  pending --> reviewing: 人工凭证 / 链上少付 / 超阈值 / 全局熔断 / 卡密池缺货
  pending --> paid: 链上核验或 Webhook 通过 & 满足自动放行条件
  reviewing --> paid: 管理员 POST /admin/orders/:id/approve
  reviewing --> rejected: 管理员 POST /admin/orders/:id/reject
  pending --> rejected: 管理员驳回
  paid --> [*]: 新购铸码或弹卡 / 续费延期 updates_until / 增购叠加 max_devices
```

关键一致性保障：
- 进入发卡前先执行 `persistence.queries.atomicClaimOrderPaid`（`WHERE id = ? AND status IN ('pending', 'reviewing')` 并校验底层 `SqlExecutor.run()` 原生返回值 `changes === 1`），多实例同时审批或回调并发到达时仅 1 个赢家执行发卡，其余请求自动幂等返回同一结果；
- 若为 `preloaded_pool` 套餐，先条件抢占 1 枚 `available` 卡密；若后续 `saveOrder` / `saveLicense` 任意一步落库异常，自动回滚订单状态并调用 `releaseClaimedCard` 归还卡密，杜绝孤儿已售库存。

---

## 7. 远程更新路径规划与 Tauri v2 协议引擎

[`server/src/core/release_resolver.ts`](../server/src/core/release_resolver.ts) 实现纯函数级升级路径决策器，同时服务于通用 `POST /api/v1/updates/check` 与 `GET /api/v1/apps/:appId/updates/tauri/:target/:arch/:currentVersion`：

1. **状态与平台过滤**：仅选取 `status === "published"` 且包含请求 `platform`（或全平台通配 `all`，专属平台优先于 `all`）产物的版本，按 `version_code` 升序排列；管理端支持单平台、多平台组合（同一版本挂多个系统包）及全平台通用发布，并支持随时为已有版本补挂新平台安装包。
2. **确定性灰度分桶**：对 `1 <= rollout_percent <= 99` 的版本，计算 `SHA-256(device_hash + ":" + version)` 前 4 字节大端无符号整数 `u32 % 100`，仅当 `< rollout_percent` 时对该设备可见，确保同一设备多次检查结果完全稳定。
3. **`updates_until` 永久回退权限截断**：若请求携带离线凭证 `token`，服务端先用应用 `KEY_RING` 验签并提取 `updates_until`，自动剔除 `build_ts > updates_until` 的超期大版本，从根源避免老用户误升新版本后触发 `UpdateExpired`；同时在 `latest_release` 中返回 `requires_update_renewal: true` 与续费入口引导。
4. **多跳跳板路径（Multi-Hop Bridge）**：若高版本中存在 `is_bridge_release = true` 且满足 `min_upgrade_from` 的必经版本（如本地数据库结构迁移中间版），强制先下发最小跳板版本；否则选取最高兼容版本。
5. **双协议适配**：通用接口签发含 `signed_manifest` 的 Ed25519 签名清单；Tauri 端点在无更新时返回 `HTTP 204`，有更新时返回标准 `{ version, notes, pub_date, url, signature }`（透传真实 `tauri_signature`）。

---

## 8. 前端三端一体化架构（Svelte 5）

前端位于 `web/`，采用 **Svelte 5 Runes + Vite 6 + Tailwind CSS + lucide-svelte + qrcode + jsQR**，零冗余框架依赖：

- **极致首屏代码分割**：[`web/src/App.svelte`](../web/src/App.svelte) 静态仅打包收银台首屏（约 **66 kB gzip**），`PortalView`、`AdminLoginGate`、`AdminView`、`TotpConfirmModal` 全部按路由与鉴权态动态 `import()` 懒加载。
- **响应式防环设计**：路由副作用通过 `untrack()` 隔离外部状态变更，彻底避免 Svelte 5 `$effect` 循环触发。
- **三端视图矩阵**：
  - **收银端**（`web/src/checkout/`）：支持多应用品牌极光换肤、席位滑块实时算价、新购/续费/增购切换、优惠码实时验券、浏览器本地 Canvas 绘码（零图床）、3D 全息金属权证卡（`HoloLicenseCard.svelte`）、标准化电子收据弹窗（`OrderReceiptModal.svelte`，纯前端打印/PDF/HTML 导出）及 `?embed=1` 安全内嵌模式（校验精确父窗口 Origin 后再 `postMessage`）。
  - **自助门户**（`web/src/portal/PortalView.svelte`）：邮箱 6 位 OTP 免密登录、查看全部权证与已绑设备、按应用配置的 30 天滚动窗口自助解绑。
  - **管理控制台**（`web/src/admin/`）：5 域侧边栏导航（概览工作台 / 应用中心「列表→详情工作区」/ 订单与权证「含优惠码与卡密池」/ 收款通道「含本地二维码图片解析」/ 安全与审计），统一草稿防丢拦截，内置全套两阶段密钥轮换与在线 Ed25519 联调沙盒。

---

## 9. 部署拓扑、Day-2 运维与质量门禁

### 9.1 一键发布、CI/CD 打包与跨云双向迁库
全部运维脚本位于根目录，仅依赖 Python 3.9+ 标准库，默认贯彻**非破坏性配置保护**（重复发布绝不覆盖已生效的远端 `.env` / `Caddyfile` / Worker Secret / 域名路由）：
- **Cloudflare 单 Worker 一体化发布**：[`deploy_cloudflare.py`](../deploy_cloudflare.py)（基于 GA Workers Static Assets `[assets]` 单 Worker 托管 API + 前端全路由，无需 Pages；流程：门禁审计 → 前端构建 → D1 备份 → 应用迁移 → 无痕补齐 Secret → 部署一体化 Worker + `--domain` 绑定自定义域名 → `/health` 探活）
- **自建 Linux VPS 发布**：[`deploy_server.py`](../deploy_server.py)（SSH + Docker Compose + Caddy 自动 HTTPS + WAL 热备 + UID 1000 数据目录权限自愈）
- **GitHub Actions 流水线**：[`.github/workflows/release.yml`](../.github/workflows/release.yml)（`v*` 标签自动运行门禁、经 [`scripts/package_release.py`](../scripts/package_release.py) 产出 GitHub Release 产物包并构建推送 `ghcr.io` 多架构 Docker 镜像）与 [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)（手动触发安全发布）
- **Day-2 运维工具箱**：[`ops.py`](../ops.py) + [`scripts/ops_helpers.py`](../scripts/ops_helpers.py)
  - `migrate-db` / `migrate-back`：Cloudflare D1 ⇄ 自建 SQLite 无损双向迁移（自动清洗 D1 事务头与系统表）
  - `backup`：WAL 原子热备 + `scrypt + AES-256-GCM` 加密归档 + 保留份数轮转
  - `rotate-kek`：原子事务重加密全部 4 类 KEK 密文存储并回验（失败自动回滚恢复服务）
  - `maintenance`：一键开关只读维护窗
  - `rollback` / `doctor`：版本与快照秒级回滚、TLS 证书有效期与 SQLite 完整性体检

### 9.2 交付质量门禁命令
```bash
# 全量门禁：代码红线检查 -> SPDX 协议审计 -> 黄金向量校验 -> TS 严格类型检查 -> 全量前后端单元测试
pnpm check:all

# 前后端生产构建验证
pnpm build
```
