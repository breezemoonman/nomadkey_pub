# NomadKey

**零云厂商锁定、宽松开源、协议驱动的多应用收款与离线授权引擎。**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](#开源协议与合规)
[![Runtime: Node 22 LTS / Cloudflare Workers](https://img.shields.io/badge/Runtime-Node%2022%20LTS%20%7C%20CF%20Workers-06b6d4.svg)](#双栖部署与运维)
[![Crypto: Web Crypto Ed25519 + AES-256-GCM](https://img.shields.io/badge/Crypto-Ed25519%20%2B%20AES--256--GCM-10b981.svg)](#客户端零-sdk-接入)
[![Spec: v1.0 Frozen](https://img.shields.io/badge/Protocol-v1.0%20Frozen-8b5cf6.svg)](spec/PROTOCOL.md)

NomadKey 专为独立开发者与小型软件团队设计：今天可零成本运行在 **Cloudflare Workers + D1**，明天可凭借单个 SQLite 数据库文件和同一份业务代码无损迁往任意 **Linux VPS / Docker** 服务器；客户端无需引入任何专有 SDK，仅凭冻结的 REST 协议与 21 条黄金测试向量（14 条离线授权 + 2 条设备指纹 + 5 条远程更新清单）即可在 Rust、Python、C#、Go、TypeScript、Swift 等任意语言下完成离线验签。

---

## 核心特性

### 1. 多应用物理隔离与独立定价矩阵
- **应用级独立密钥对**：在管理后台动态注册新应用，系统自动生成专属 `Ed25519` 密钥对，私钥通过主密钥 `NOMADKEY_MASTER_KEK` 进行 `AES-256-GCM` 信封加密落库；客户端仅编译期内置 32 字节原始公钥，彻底杜绝跨应用伪造。
- **每应用独立定价与席位加价**：各应用在 `plans_json` 中独立定义套餐、多币种整数价（`CNY` / `USDT` / `USD`）与可选团队席位阶梯加价；收银台自动屏蔽缺少对应币种定价的付款通道。
- **应用级风控覆写与极光主题**：支持按应用覆写单笔自动发卡金额上限与通道白名单，并为每个应用绑定专属极光主题色。

### 2. 原生支持永久买断与多授权模式
- **真·离线永久买断（`forever`）**：签发 `exp: null` 的 `Ed25519` 离线凭证，激活后彻底断网、修改系统时间或服务器关停仍永久可用。
- **两阶段冷静期转永久（`two_stage_forever`，推荐默认）**：订单售后冷静期（默认 7 天）内签发短期凭证保留退款吊销窗口，满期后首次静默续期自动升级为 `exp: null` 永久离线凭证。
- **永久回退买断（Perpetual Fallback）**：通过 `updates_until` 与客户端编译期构建时间 `APP_BUILD_TS` 比对，老版本永久可用，超期大版本引导续费更新权。
- **订阅与试用模式**：原生兼容 `subscription`、`trial` 与长租约买断（`lease_180d`），配合 7 天离线宽限期与时钟回拨防护。

### 3. Schema 驱动动态付款通道与双模式发卡
- **动态扩展收款方式**：将底层核验引擎（`manual_transfer` / `crypto_onchain` / `webhook_gateway`）与通道实例配置彻底解耦。后台随时增删微信、支付宝、银行卡、转数快、Wise 或多公链 USDT/USDC，无需改动业务代码。
- **零图床与敏感信息延迟暴露**：二维码由前端根据原始支付文本本地实时绘制，零对象存储依赖；公开目录不暴露真实银行卡号、收款码或钱包地址，仅在下单生成订单快照后下发。
- **自动与人工双模式发卡**：
  - 支持 `auto`（链上/回调秒发）、`manual_review`（推送审核放行）、`auto_with_threshold`（小额秒发 + 大额或差额自动转人工）及全局熔断开关 `NOMADKEY_AUTO_FULFILL_ENABLED`。
  - 支持实时动态铸码（`dynamic_mint`）与预置卡密池原子弹卡（`preloaded_pool`），通过条件原子抢占与唯一索引（`uq_orders_tx_hash`、`uq_licenses_order_id`）彻底消除并发重发与超卖。

### 4. 三端一体化现代交互界面（Svelte 5）
- **买家收银端（`/buy/:app_id` & `/order/:order_id`）**：曜石磨砂玻璃 + 动态应用极光，支持席位滑块实时算价、URL 预填与 `?embed=1` 宿主内嵌模式、本地绘码及 3D 全息金属永久权证卡展示。
- **买家自助换机门户（`/portal`）**：免密码邮箱 6 位 OTP 登录，随时找回激活码、查看已绑设备并在 30 天滚动限额内自助解绑旧机。
- **独立管理控制台（`/admin`）**：`HttpOnly` Cookie + 强制 TOTP 二次验证保护，5 域侧边栏架构（概览工作台、列表→详情式应用中心、订单与权证、收款通道、安全与审计），内置多语言快速接入代码生成器与全量操作审计日志。

---

## 系统架构与目录结构

服务端严格采用 **六边形架构（Ports & Adapters）** 隔离业务逻辑与基础设施，`server/src/core/` 零云厂商依赖、零 `node:*` 私有依赖，确保 Cloudflare Workers 与自建 Node.js 容器共用 100% 同一套领域内核。

```text
nomadkey/
├── AGENTS.md                   # AI 与团队工程宪章（<=600行/零实验特性/架构边界）
├── setup_dev_env.py            # 便携隔离安装 Node/pnpm/Wrangler 并直接注入当前终端
├── run_local.py                # 本地一键检错、构建与前后端端口自动避让启动
├── deploy_cloudflare.py        # Cloudflare 单 Worker 一体化 + D1（含自定义域名）发布
├── deploy_server.py            # Linux VPS (SSH + Docker Compose + Caddy + WAL 热备) 发布
├── ops.py                      # Day-2 运维工具箱（双向迁库/回滚/加密热备/体检/全量轮换KEK）
├── .github/workflows/          # CI 门禁、v* 标签自动发版/GHCR 镜像与手动安全部署流水线
├── spec/                       # [契约层] 永久零 SDK 唯一事实来源 (SSOT)
│   ├── PROTOCOL.md             # 密码学规范、指纹公式、买断与离线验签状态机
│   ├── openapi.yaml            # 冻结版 /api/v1/ REST 接口与错误码契约
│   ├── gen_vectors.mjs         # 原生 Web Crypto 黄金测试向量生成与漂移校验
│   └── vectors.json            # 21 条确定性跨语言黄金向量（14 授权 + 2 指纹 + 5 更新清单）
├── server/                     # [服务层] Hono v4 + Drizzle ORM + Zod
│   ├── src/
│   │   ├── core/               # 纯内核：crypto / crypto_chain / webhook / coupon / release
│   │   ├── ports/              # 领域抽象接口：仓储、推送、发信、时钟
│   │   ├── adapters/           # 基础设施实现：db-schema / db-d1 / db-sqlite(better-sqlite3)
│   │   ├── routes/             # REST 路由、鉴权中间件与统一原子履约服务
│   │   └── entries/            # 双运行入口：cf-worker.ts 与 node-server.ts
│   ├── drizzle/                # 跨库兼容纯 SQL 初始化脚本 (0000_init.sql)
│   └── tests/                  # 黄金向量契约回归、核心业务与纵深安全测试
├── web/                        # [交互层] Svelte 5 + Vite + Tailwind CSS + qrcode
│   ├── public/_headers         # 静态资源安全响应头（默认防点击劫持 / 缓存策略）
│   └── src/                    # checkout / portal / admin / components(3D全息权证卡)
├── sdk/                        # [接入层] JS/TS、Go、Python、Rust 零依赖/轻量级接入模块
├── docs/                       # 完整架构、接入授权、使用说明与快速上手文档
├── deploy/                     # Cloudflare 与自建容器配置（wrangler/Dockerfile/Compose/Caddy）
└── scripts/                    # 门禁、发版打包与运维底座（code-guard / licenses / package_release）
```

---

## 文档导航

- **Release 纯编译包生产部署指南（零源码开箱部署）**：[`docs/DEPLOY_FROM_RELEASE.md`](docs/DEPLOY_FROM_RELEASE.md)（下载 `nomadkey-<ver>-dist.tar.gz` 后部署至 Cloudflare Workers / Docker Compose / Node 22 裸机 / 前后端分离与上线 5 步验收）
- **完整技术架构与实现文档**：[`docs/TECHNICAL_ARCHITECTURE.md`](docs/TECHNICAL_ARCHITECTURE.md)（六边形分层、冷热分离 DB 直查、13 表 Schema、两阶段密钥轮换、原子履约、纵深安全与双栖运维）
- **第三方应用接入与离线授权完整指南**：[`docs/INTEGRATION_AND_LICENSING.md`](docs/INTEGRATION_AND_LICENSING.md)（授权策略选型、7 步离线验签、JS/Rust/Go/Python 生产范例、续费/增购、Webhook 对接与上线验收清单）
- **AI 辅助快速接入提示词手册**：[`docs/AI_INTEGRATION_PROMPTS.md`](docs/AI_INTEGRATION_PROMPTS.md)（按功能模块 / 一键全功能 / 8 大开发语言定制的开箱即用提示词，支持纯 OpenAPI 与可选单文件参考代码）
- **可选单文件参考套件**：[`sdk/README.md`](sdk/README.md)（JS/TS、Go、Python、Rust 零锁定拷贝即用）
- **完整软件使用说明**：[`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)（涵盖本地启动、管理后台全模块操作、买家收银、自助换机、双栖部署与 FAQ）
- **协议规范与 API 契约**：[`spec/PROTOCOL.md`](spec/PROTOCOL.md) · [`spec/openapi.yaml`](spec/openapi.yaml) · [`CHANGELOG.md`](CHANGELOG.md)

---

## 快速开始

仅需本机安装 Python 3.9+，开发工具链（Node.js 22 LTS、pnpm、Wrangler）均可由脚本自动便携安装至隔离目录，不污染系统全局环境。

### 1. 初始化环境并注入当前命令窗口

**Windows PowerShell：**
```powershell
# 自动检测、便携安装缺失工具链，并直接注入当前 PowerShell 窗口
python setup_dev_env.py --install --emit-ps | Out-String | Invoke-Expression

# 后续新开终端快速恢复环境
. .\.nomadkey_env.ps1
```

**macOS / Linux：**
```bash
eval "$(python3 setup_dev_env.py --install --emit-sh)"

# 后续新开终端快速恢复环境
source ./.nomadkey_env.sh
```

### 2. 配置环境变量与主密钥

```bash
cp .env.example .env

# 生成生产必需核心密钥：32字节主加密密钥 (KEK)、管理主口令、会话签名密钥与备份口令
node -e "console.log('NOMADKEY_MASTER_KEK=' + require('node:crypto').randomBytes(32).toString('hex'))"
node -e "console.log('NOMADKEY_ADMIN_PASSPHRASE=' + require('node:crypto').randomBytes(18).toString('base64url'))"
node -e "console.log('NOMADKEY_ADMIN_SESSION_SECRET=' + require('node:crypto').randomBytes(32).toString('base64url'))"
node -e "console.log('NOMADKEY_BACKUP_KEY=' + require('node:crypto').randomBytes(32).toString('base64url'))"
```

将上述生成值填入 `.env` 对应字段。跨云迁移时，目标环境只需保持相同的 `NOMADKEY_MASTER_KEK` 即可无缝解密所有历史应用私钥。生产环境（`NODE_ENV=production`）空库默认不灌入演示应用与公开测试码（`NOMADKEY_SEED_DEMO=0`）。

### 3. 安装依赖、生成黄金向量并启动本地开发

```bash
# 安装工作区依赖
pnpm install

# 生成并自检 21 条跨语言黄金测试向量（14 授权 + 2 指纹 + 5 更新清单）
pnpm spec:vectors

# 运行全套架构红线、开源协议、向量漂移、类型检查与测试
pnpm check:all

# 启动服务端（任选 Cloudflare Workers 本地模拟或 Node.js + SQLite 模式）
pnpm dev:worker
# 或: pnpm dev:node

# 另开终端启动前端开发服务
pnpm dev:web
```

---

## 双栖部署与运维

全部发布与运维脚本均基于 Python 标准库编写，内置发版前门禁审计、SQLite WAL 安全原子热备、密钥无痕传输、**重复发布非破坏性配置保护（不覆盖已生效的远端 `.env` / `Caddyfile` / Worker Secret / 域名路由）**与 `/health` 自动探活。

### 发布至 Cloudflare Workers + D1（单 Worker 一体化托管）

通过 Cloudflare Workers 正式版 Static Assets（`[assets]`），**单个 Worker 即可同时托管全部 `/api/*`、`/p/*`、`/health` 与收银台 `/`、换机门户 `/portal`、管理后台 `/admin`（无需额外部署 Cloudflare Pages）**：

```bash
# 先预览全流程（不改动远端）
python deploy_cloudflare.py --cf-env production --domain license.yourdomain.com --auto-init --dry-run

# 首次发布（零明文 .env.production）：内存生成 3 大核心密钥 -> 直推 Cloudflare Secrets -> 本机保存 AES-256-GCM 加密保险箱
python deploy_cloudflare.py \
  --cf-env production \
  --domain license.yourdomain.com \
  --auto-init \
  --yes \
  --health-url https://license.yourdomain.com/health
```

> 后续迭代发布无需任何 `.env` 或保险箱（去掉 `--auto-init` 直接执行即可）：默认保留远端已存在的 Worker Secrets、Dashboard 变量与域名路由；跨云复用已有保险箱请使用 `--vault nomadkey-secrets.nkenc`（旧版 `--env-file .env.production --sync-secrets` 仍兼容）。

### 发布至任意 Linux 服务器（Docker Compose + Caddy 自动 HTTPS）

```bash
# 首次发布（零明文 .env.production）：自动生成密钥经 SSH 标准输入直写远端 600 权限 .env，本机仅留加密保险箱
python deploy_server.py \
  --host ubuntu@203.0.113.10 \
  --key ~/.ssh/id_ed25519 \
  --auto-init \
  --domain license.yourdomain.com \
  --acme-email ops@yourdomain.com \
  --install-docker \
  --health-url https://license.yourdomain.com/health
```

> 重复发布无需再提供 `--auto-init` / `--vault` / `--env-file`，默认保留服务器既有 `.env` 与已定制的 `deploy/Caddyfile`（仅更新镜像标签，不覆盖生产密钥或域名配置；如需主动覆写请显式传入 `--overwrite-env` / `--overwrite-caddyfile` / `--overwrite-domain`）。

### GitHub Actions 自动化打包与发布

- **自动 CI → 打包发版 → 公开库同步**（[`.github/workflows/ci-release-sync.yml`](.github/workflows/ci-release-sync.yml)）：推送 `v*` 标签（如 `v1.0.0`）严格按 `ci.yml` → `release.yml`（打包发布 GitHub Release + `SHA256SUMS.txt` + `ghcr.io` 多架构 Docker 镜像）→ `sync.yml`（跨账户自动建 `<repo>_pub` 公开库并推送白名单文档与 Release 产物，零私有历史泄露）执行；**其中 `ci-release-sync.yml` 与 `sync.yml` 为 100% 跨语言通用文件，可直接复制到任意项目复用**（详见 [`docs/PUBLIC_SYNC_WORKFLOW.md`](docs/PUBLIC_SYNC_WORKFLOW.md)）。
- **手动触发安全部署与备份**（[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) / [`.github/workflows/backup-d1.yml`](.github/workflows/backup-d1.yml)）：仅人工 `workflow_dispatch` 触发，绝不自动部署。

### 生产运维速查（`ops.py`）

| 运维场景 | 执行命令示例 |
| :--- | :--- |
| **生成核心密钥加密保险箱**（零明文落盘，支持 `--vault` 复用） | `python ops.py init-secrets --vault nomadkey-secrets.nkenc` |
| **终端内存解密查看保险箱**（解决 Cloudflare Secrets 只写不可读） | `python ops.py open-vault nomadkey-secrets.nkenc` |
| **计算 8 位单向安全指纹**（与 `/admin -> 安全与审计` 核对一致性） | `python ops.py fingerprint --vault nomadkey-secrets.nkenc` |
| **SSH 查看远端 VPS 密钥**（默认脱敏 + 指纹，`--reveal` 才显明文） | `python ops.py show-secrets --host ubuntu@203.0.113.10` |
| **全链路体检**（证书到期、`/health`、磁盘与 SQLite 完整性） | `python ops.py doctor --url https://license.yourdomain.com/health --host ubuntu@203.0.113.10` |
| **加密冷备与轮转**（D1 导出或 VPS WAL 热备 + AES-256-GCM 加密） | `python ops.py backup --mode cloudflare --encrypt-key-env NOMADKEY_BACKUP_KEY --keep 14` |
| **D1 正向迁往自建服务器** | `python ops.py migrate-db --host ubuntu@203.0.113.10 --d1-name nomadkey-db` |
| **自建服务器逆向迁回 D1** | `python ops.py migrate-back --host ubuntu@203.0.113.10 --d1-name nomadkey-db` |
| **生产秒级回滚**（支持 Cloudflare 或服务器镜像+快照还原） | `python ops.py rollback --mode server --host ubuntu@203.0.113.10` |
| **只读维护窗切换**（迁库或突发风控拦截，存量客户端零影响） | `python ops.py maintenance --mode cloudflare --state on` |
| **主密钥无痛轮换**（事务重加密私钥/TOTP/Webhook密钥并回验，客户端零感知） | `python ops.py rotate-kek --mode server --host ubuntu@203.0.113.10` |

---

## 客户端零 SDK / 极简接入

任意桌面端或终端应用只需 4 步即可接入 NomadKey，完整规范见 [`spec/PROTOCOL.md`](spec/PROTOCOL.md) 与 [`spec/openapi.yaml`](spec/openapi.yaml)；如需多语言生产范例或直接复制即用代码，请参阅 [`docs/INTEGRATION_AND_LICENSING.md`](docs/INTEGRATION_AND_LICENSING.md)、[`docs/AI_INTEGRATION_PROMPTS.md`](docs/AI_INTEGRATION_PROMPTS.md) 及 [`sdk/`](sdk/)（内置 JS/TS、Go、Python、Rust 实现）：

1. **编译期锚定公钥**：在管理后台注册应用后，将返回的 `APP_ID`、编译时间戳 `APP_BUILD_TS` 以及 `KEY_RING`（`kid -> 32字节原始 Ed25519 公钥`）硬编码进应用原生内核。
2. **计算跨平台设备指纹**：按 `lowercase_hex(SHA-256(platform_machine_id + ":" + app_id))` 生成 64 位小写指纹（Windows 取 `MachineGuid`、macOS 取 `IOPlatformUUID`、Linux 取 `/etc/machine-id`）。
3. **联网激活与本地存证**：调用 `POST /api/v1/activate` 换取两段式离线凭证 `<Base64Url(PayloadBytes)>.<Base64Url(SignatureBytes)>` 并落盘。
4. **本地离线验签与契约验收**：直接对解码后的原始字节 `PayloadBytes` 执行 Ed25519 验签，依次校验 `type === undefined`、`app_id`、`device_hash`、`updates_until` 与 `exp`（`exp === null` 仅允许 `perpetual` 模式）。上线前必须使用 [`spec/vectors.json`](spec/vectors.json) 跑通全部 **21 条黄金用例**（14 条授权验签 + 2 条设备指纹 + 5 条更新清单验签）。

---

## 工程红线与质量门禁

所有人工与 AI 协作提交必须严格遵循 [`AGENTS.md`](AGENTS.md)，并通过 `pnpm check:all` 四道自动化门禁：

1. **单文件长度硬上限**（`scripts/check-code-guard.mjs`）：所有业务源码文件不得超过 **600 行**（480 行触发拆分预警），拦截占位符与 `@ts-ignore`。
2. **零实验特性**：仅允许使用 GA 正式版稳定 API（自建 SQLite 固定使用 `better-sqlite3`，禁用 `node:sqlite` 及一切 `--experimental-*`、`unstable_*` 特性）。
3. **宽松开源白名单**（`scripts/check-licenses.mjs`）：自动化扫描 SPDX 依赖树，仅允许 `MIT`、`Apache-2.0`、`BSD`、`ISC` 及公有领域协议，遇传染性协议直接阻断构建与发布。
4. **契约零漂移**：执行 `node spec/gen_vectors.mjs --check`、严格模式 TypeScript 类型检查与单元测试回归。

---

## 开源协议与合规

本项目采用 [**MIT License**](LICENSE) 开源，版本发布记录见 [`CHANGELOG.md`](CHANGELOG.md)。执行 `pnpm audit:notice` 可自动扫描当前工作区生产依赖树并生成符合署名要求的 [`THIRD-PARTY-LICENSES.txt`](THIRD-PARTY-LICENSES.txt)。
