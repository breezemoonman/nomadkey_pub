# Changelog

All notable changes to **NomadKey** are documented in this file.

## [1.0.0] - 2026-12-29

首个正式封版发布，涵盖零云厂商锁定双栖架构、冷热分离数据库直查与原子履约引擎、多应用离线授权与两阶段平滑密钥轮换、动态收款/优惠码/标准 Webhook、全平台与多平台远程更新及三端一体化界面。

### 核心引擎、协议契约与双栖底座
- **协议唯一事实来源（SSOT）**：冻结 `spec/PROTOCOL.md`、`spec/openapi.yaml` 与 21 条确定性黄金测试向量 `spec/vectors.json`（14 条离线授权含跨协议域隔离 + 2 条设备指纹 + 5 条远程更新清单含离线冷签名双签），支持任意语言客户端零专有依赖实现原始字节 Ed25519 离线验签。
- **六边形纯内核与双栖运行**：`server/src/core/` 零云厂商与零 `node:*` 依赖，基于标准 Web Crypto API（`Ed25519` + `AES-256-GCM`），同一份代码支持 **Node.js 22 LTS + `better-sqlite3`（WAL 调优）** 与 **Cloudflare Workers + D1** 无损迁移。
- **冷热数据分离与 DB 直查**：低频配置表（`apps`、`payment_channels`、`app_releases`、`system_settings`）保留内存热缓存与 `state_version` 轻量同步；高增长流水表（`orders`、`licenses`、`device_bindings`、`coupons`、`card_pool`、`webhook_events`）全部按 SQLite/D1 索引直查，全库时间戳统一为 10 位 UTC Unix 秒级整数。
- **多应用物理隔离与两阶段平滑密钥轮换**：每款应用独立 Ed25519 密钥对、KEK 信封加密落库；支持「预生成下一代密钥（`stage`）→ 客户端发版预埋双公钥 → 正式切换签发（`promote`）」零中断轮换，应急立即轮换强制输入 `app_id` 二次确认防呆。
- **全模式离线授权与全生命周期管理**：原生支持 `forever`（`exp: null` 真离线永久）、`two_stage_forever`（冷静期满静默转永久）、`perpetual_fallback`（`updates_until` 永久回退）、`lease_180d`、`subscription` 与 `trial`；后台支持已有授权编辑（取消吊销恢复、延期更新权、扩容席位、转移邮箱）与管理员手动解绑单台设备。

### 收款、优惠码、Webhook 与统一原子履约
- **Schema 驱动动态收款通道**：解耦核验引擎（`manual_transfer` / `crypto_onchain` / `webhook_gateway`）与通道实例；公开 `/catalog` 严格剥离敏感收款原文、Webhook 密钥与风控阈值，下单后冻结不可变 `channel_snapshot`。
- **链上自动核验与标准 Webhook 网关**：内置 5 条公链官方 USDT/USDC 合约地址硬编码、`BigInt` 校验、8 秒 RPC 超时控制与区块时间戳防历史交易重放（`stale_tx`）；`POST /api/v1/webhooks/:channelCode` 原生兼容 **NomadKey 标准 HMAC-SHA256** 与 **Stripe `Stripe-Signature`** 验签、防重放时间戳与事件级唯一幂等（`webhook_events`）；通道 `webhook_secret` 仅写不回显。
- **统一原子履约与完整商业化闭环**：人工审批、链上秒发与 Webhook 回调统一收口至 `order_fulfill_service.ts`，通过底层 `SqlExecutor.run()` 原生 `changes === 1` 原子抢占与唯一索引（`uq_orders_tx_hash`、`uq_licenses_order_id`）杜绝并发双发与超卖；支持动态铸码与预置卡密池原子抢占（含落库失败自动补偿回滚），完整打通**新购、老客续费更新权（`renew_updates`）、老客增购席位（`add_seats`）**（同步拦截 `suspended` 暂停态授权）、**优惠码原子限量核销（订单过期/驳回/异常自动释放名额）**与前端标准化**电子收据（Receipt / PDF / HTML）**。

### 客户端远程更新、独立展示页与多语言接入
- **全平台与多平台远程更新引擎**：支持 **全平台通用发布（`all`）** 与 **指定单平台/多平台组合发布**（支持同版本随时补挂平台包），前端以友好系统/芯片名称展示并内置**本地安装包零上传自动算 SHA-256 与文件大小**；完整支持灰度放量（`rollout_percent`）、必经跳板版本（`is_bridge_release`）、强制更新（`mandatory`）、`updates_until` 权限截断及 **Tauri v2 Updater** 原生协议。
- **应用独立静态展示页（`/p/:app_id`）**：支持上传单文件 `.html`（上限 512 KB）与动态占位符替换，强制下发无 `allow-same-origin` 的 Null-Origin `CSP: sandbox` 彻底隔离同域 XSS。
- **多语言开箱接入套件、AI 快速接入提示词与完备文档**：坚持 **OpenAPI 优先（零专有 SDK 强绑定）**，提供 JS/TS、Go、Python、Rust 四门语言 MIT-0 单文件参考实现（含离线授权验签、远程更新清单双签验签、8 秒超时、结构化精准吊销错误与续费/增购链接），无状态客户端 OpenAPI 路由原生支持无凭证 CORS；内置 [`docs/AI_INTEGRATION_PROMPTS.md`](docs/AI_INTEGRATION_PROMPTS.md) 及管理端自动预填应用真实配置的「AI 辅助快速接入提示词生成器」（按功能拆分、一键全功能与 8 大语言定制）。

### 三端界面、纵深安全加固、一键部署与合规
- **三端一体化现代界面（Svelte 5）**：买家收银端（首屏 JS 约 66 kB gzip，支持 `?embed=1` 安全内嵌与 3D 全息金属权证卡）、买家自助换机门户（免密邮箱 OTP + 邮箱级冷却防刷 + 应用级可配置 30 天滚动解绑配额）、SaaS 5 域管理控制台（中英双语、暗/浅色双主题、全局 Modal Portal 挂载防遮挡）。
- **纵深安全加固**：
  - `web/public/_headers` 默认下发 `X-Frame-Options: DENY` 与 `Content-Security-Policy: frame-ancestors 'none'` 阻断未授权跨站嵌入与点击劫持；`?embed=1` 仅信任浏览器原生 `document.referrer` 来源后才 `postMessage`，移除对 URL `parent_origin` 查询参数的信任；
  - 管理端采用 `HttpOnly; SameSite=Strict` Cookie + 写请求 `Origin` CSRF 校验 + 登出 `jti` 吊销 + 全端点统一的跨实例 TOTP 防重放；
  - 接入官方 `hono/body-limit` 应用层请求体上限（默认 128 KB、展示页 1 MB）；离线验签及全语言 SDK 强制校验协议域隔离（`type === undefined`）；生产环境默认关闭演示数据自动灌入（`NOMADKEY_SEED_DEMO=0`）；
  - 查单令牌单向 `SHA-256` 存储；跨实例 `ephemeral_kv` 存储 OTP、TOTP 引导态、登出吊销表与自动惰性清理的分布式限流桶；支持只读维护窗无缝切换。
- **单 Worker 一体化发布、非破坏性运维与 CI/CD**：
  - Cloudflare Workers 原生启用 GA Static Assets（`[assets]`）单 Worker 托管前后端全量路由并支持 `--domain` 自定义域名；`deploy_cloudflare.py` 与 `deploy_server.py` 重复发布默认保护远端既有配置与密钥不被覆盖；
  - `ops.py rotate-kek` 原子事务重加密并回验全部 4 类 KEK 密文存储（应用私钥、待激活密钥、加密系统设置、旧版加密查单令牌）；
  - 新增 GitHub Actions 自动发版（`release.yml` + `scripts/package_release.py`，产出 Release 归档包与 `ghcr.io` 多架构 Docker 镜像）与手动部署工作流（`deploy.yml`）。
- **开源协议与工程门禁**：全仓 100% 宽松开源协议（MIT / Apache-2.0 / BSD / ISC），内置 `pnpm check:all` 自动化门禁（单文件 `<= 600` 行、零实验特性、六边形边界、SPDX 审计、黄金向量与全量单元/集成测试）与 GitHub Actions CI。

### 生产部署前必配项
- 按 `.env.example` 配置强随机 `NOMADKEY_MASTER_KEK`、`NOMADKEY_ADMIN_PASSPHRASE` 与 `NOMADKEY_ADMIN_SESSION_SECRET`（按需配置邮件网关、链上 RPC、Webhook 密钥与自研推送扩展点 `NOMADKEY_PUSH_URL`）。
- 部署至 Cloudflare Workers + D1 时，先在 `deploy/wrangler.toml` 中替换真实的 D1 `database_id` 并应用 `server/drizzle/0000_init.sql` 初始化迁移。
