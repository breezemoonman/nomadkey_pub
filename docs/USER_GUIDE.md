# NomadKey 软件使用说明文档

> 适用版本：**v1.0.0**  
> **NomadKey** 是一款零云厂商锁定、宽松开源、协议驱动的多应用收款、Ed25519 离线授权与远程更新引擎，提供**买家收银端**、**买家自助换机门户**与 **SaaS 管理控制台**三端一体化界面，支持**中/英双语切换**与**暗黑 / 浅色 / 跟随系统**外观模式。

---

## 目录

1. [系统角色与访问入口](#1-系统角色与访问入口)
2. [环境准备与本地启动](#2-环境准备与本地启动)
3. [管理控制台使用指南（`/admin`）](#3-管理控制台使用指南admin)
4. [买家收银端使用指南（`/buy/:app_id`）](#4-买家收银端使用指南buyapp_id)
5. [买家自助换机门户指南（`/portal`）](#5-买家自助换机门户指南portal)
6. [第三方应用接入与联调](#6-第三方应用接入与联调)
7. [生产部署与日常运维](#7-生产部署与日常运维)
8. [常见问题排查（FAQ）](#8-常见问题排查faq)

---

## 1. 系统角色与访问入口

NomadKey 将所有能力清晰划分为三个独立访问路径，可同域部署或分域托管：

| 入口路径 | 面向角色 | 核心用途 |
| :--- | :--- | :--- |
| `/p/:app_id` | 外部访客 / 潜客 | 独立静态展示页（可选）：直接上传自定义单文件 `.html` 官网，严格匿名沙盒隔离直出 |
| `/buy/:app_id` | 终端买家 / 软件内嵌 | 独立品牌收银台：选择套餐、增购席位、选择付款通道、锁价下单 |
| `/order/:order_id` | 终端买家 | 订单支付与签发页：查看本地绘制二维码、提交付款凭证、领取 3D 全息永久权证卡 |
| `/portal` | 已购客户 | 免密自助门户：邮箱 6 位 OTP 登录、找回历史激活码、查看已绑设备、自助换机解绑 |
| `/admin` | 开发者 / 运营人员 | 受保护管理控制台：多应用隔离管理、定价与通道风控、订单放行、卡密池、远程发版与审计 |

### 顶栏全局控制
- **中英双语切换（`中 / EN`）**：点击页面右上角语言切换胶囊，三端所有页面与弹窗实时切换中英文，并自动记忆在浏览器本地。
- **外观主题切换（暗黑 / 浅色 / 系统）**：支持曜石暗黑、瓷白浅色与跟随操作系统外观无缝切换，代码块与彩色图标均针对双主题做过高对比度适配。

---

## 2. 环境准备与本地启动

### 2.1 初始化开发环境（可选便携工具链）
本机只需已安装 Python 3.9+；若未安装 Node.js 22 LTS 或 pnpm，可使用便携脚本隔离安装，不污染系统全局环境：

```powershell
# Windows PowerShell
python setup_dev_env.py --install --emit-ps | Out-String | Invoke-Expression
```

```bash
# macOS / Linux
eval "$(python3 setup_dev_env.py --install --emit-sh)"
```

### 2.2 配置环境变量
复制根目录模板并填写真实密钥：

```bash
cp .env.example .env
```

核心环境变量说明（完整列表见 [`.env.example`](../.env.example)）：

| 变量名 | 必填性 | 说明 |
| :--- | :---: | :--- |
| `NOMADKEY_MASTER_KEK` | **生产必填** | 64 位十六进制（32 字节）主加密密钥，用于 `AES-256-GCM` 信封加密各应用 Ed25519 私钥、TOTP 密钥与通道 Webhook 密钥。**必须离线备份且严禁直接手改覆盖**（跨云迁移两端必须一致；轮换需走 `ops.py rotate-kek`）。 |
| `NOMADKEY_ADMIN_PASSPHRASE` | **生产必填** | `/admin` 管理控制台登录主口令（生产环境 `>= 12` 位强口令；本地演示默认 `nomadkey-admin`；随时可安全修改）。 |
| `NOMADKEY_ADMIN_SESSION_SECRET` | **生产必填** | `/admin` `HttpOnly` 登录会话 Cookie 的 `HMAC-SHA256` 签名密钥（生产环境 `>= 16` 位；随时可换，更换后已有管理会话立即失效需重登）。 |
| `NOMADKEY_ADMIN_TOTP_SECRET` | 可选 | 锁定开启 TOTP 二次验证的 Base32 密钥；留空时支持首次登录在网页端扫码绑定并加密落库。 |
| `NOMADKEY_CORS_ORIGINS` | 生产推荐 | 允许跨域携带管理 Cookie 的前端 Origin 白名单（逗号分隔）。 |
| `NOMADKEY_EMBED_ORIGINS` | 可选 | 允许通过 `<iframe src="...?embed=1">` 嵌入收银台的第三方宿主域名白名单（默认留空禁止跨站嵌入；跨站内嵌需同步放行 [`web/public/_headers`](../web/public/_headers) 或反向代理中的 `frame-ancestors`）。 |
| `NOMADKEY_SEED_DEMO` | 可选 | 是否在空库首次启动时灌入演示应用与测试激活码；开发环境默认 `1`，生产环境（`NODE_ENV=production`）默认 `0`。 |
| `NOMADKEY_WEBHOOK_SECRET` / `STRIPE_WEBHOOK_SECRET` | 可选 | 全局默认支付回调验签密钥（各通道在后台独立配置的 `webhook_secret` 优先级更高，落库信封加密且仅写不回显）。 |
| `NOMADKEY_MAIL_API_URL` / `KEY` / `FROM` | 可选 | 标准 HTTP 邮件发送网关（如 Resend），用于发送激活码邮件与换机门户 OTP 验证码。 |
| `NOMADKEY_PUSH_URL` / `TOKEN` | 预留 | 自研推送通知网关接收地址与可选 Bearer 令牌（留空时静默 no-op，不影响主业务）。 |
| `NOMADKEY_*_RPC_URL` | 可选 | BSC / Polygon / Arbitrum / Ethereum / TRON 节点地址，按需配置以启用 USDT/USDC 链上自动核验秒发。 |
| `NOMADKEY_MAINTENANCE_MODE` | 可选 | 设为 `1` 进入只读维护窗（阻断新下单，存量老客户续期与健康检查不受影响）。 |

### 2.3 一键本地启动与端口自动避让
在项目根目录执行：

```bash
# 安装工作区依赖（首次运行）
pnpm install

# 一键完成行数检查、前端构建并拉起前后端联调服务（默认 preview 模式）
python run_local.py

# 如需前端热更新开发模式
python run_local.py --mode dev
```

**端口冲突自动处理机制**：
- 默认后端监听 `127.0.0.1:8787`，前端监听 `4173`（preview）或 `5173`（dev）。
- 若默认端口已被本机其他程序占用，`run_local.py` 会**自动顺延探测下一个空闲端口**（例如 `8787 -> 8788`、`4173 -> 4174`），并自动同步更新 Vite `/api` 代理目标与后端 `ALLOWED_ORIGINS` 白名单，无需手动改配置。
- 直接运行 `pnpm dev:node` 在非生产环境下遇到端口占用时，也会自动切换至下一个可用端口并在终端打印实际监听地址。

常用启动参数：
- `--api-port <port>` / `--web-port <port>`：自定义首选起始端口
- `--skip-check` / `--skip-build`：跳过行数门禁或跳过前端构建以加快重启
- `--check-only`：仅执行检查与构建，不启动服务

---

## 3. 管理控制台使用指南（`/admin`）

访问 `/admin` 进入控制台。左侧分域侧边栏包含 5 个带彩色识别图标的主模块，底部常驻「自动发卡」与「TOTP 防护」实时状态胶囊，点击可直达安全设置。

### 3.1 登录与 TOTP 二次验证加固
1. **口令登录**：输入管理员主口令（如已开启 TOTP，同时输入验证器中的 6 位动态码）。
2. **首次登录 TOTP 引导**：
   - 首次登录且未锁定环境变量 TOTP 时，系统会弹出安全加固向导并自动生成 160-bit 密钥二维码。
   - 使用 Google Authenticator / 1Password / Apple 密码等 App 扫码，务必离线抄录**备用恢复密钥**，输入 6 位动态码即自动完成加密落库并生效。
3. **日常换绑与关闭**：前往 **安全与审计 -> 换绑 / 管理 TOTP**，支持验证旧码后原子换绑新手机，或在验证口令+动态码后关闭。

### 3.2 概览工作台（Dashboard）
- **核心经营 KPI**：实时显示待核验订单数（含待付款数）、已签发权证数、已注册应用数与启用收款通道数，点击任意卡片直达对应模块。
- **待核验订单队列**：日常最高频操作默认置顶，可直接在首页核对金额、核对码与转账凭证，一键「放行发卡」或「驳回」。
- **常用快捷入口**：支持一键注册新应用、跳转密钥快速接入、发布客户端更新或进入批量铸码/卡密池。

### 3.3 应用中心（App Center）
应用中心采用**「应用列表 → 单应用详情工作区」**两级结构，确保多款软件之间的配置绝对隔离：

1. **应用列表页（`/admin?tab=apps`）**
   - 顶部提供应用搜索框与 **`+ 注册新应用`** 主入口。
   - 注册新应用时填写 `app_id`、激活码前缀（如 `ORBIT` -> `NK-ORBIT-*`）、展示名称、品牌极光主色、初始套餐与多币种定价，提交后系统自动为该应用生成独立的 **Ed25519 密钥对**（私钥经 KEK 信封加密落库），并自动进入该应用详情页。
   - 列表卡片展示各应用的套餐数、生效通道数、版本数、已签发权证数，点击 **「查看与配置」** 进入详情，点击 **「打开收银台」** 可直接预览该应用专属购买页。

2. **单应用详情工作区（`/admin?tab=apps&app=<app_id>`）**
   - 进入详情页后，顶边、身份横幅、子页签与接入代码区均会随该应用的**专属品牌主题色**动态联动，避免多应用运维时误改错对象。点击左上角 **「← 返回应用列表」** 可随时返回（若存在未保存草稿会自动弹窗拦截防丢）。
   - **子页签 1：套餐与定价**
     - 支持新增/删除套餐，按币种（`CNY` / `USDT` / `USD`）设置基础整数价；**某币种留空时，该币种对应的收款通道会在收银台自动隐藏**。
     - 支持开启团队弹性席位增购（配置基础席位、最大席位与超额每席单价）。
     - 支持按套餐切换发卡来源：**动态铸码（`dynamic_mint`）** 或 **预置卡密池（`preloaded_pool`）**。
   - **子页签 2：收银与风控**
     - 通过调色器实时调整本应用收银台的极光品牌主色。
     - 配置本应用可用的收款方式：支持「跟随全局全部」或「自定义白名单」。
     - 对已绑定的自动发卡通道，可按应用覆写单笔自动放行金额上限（留空则继承通道默认值）。
   - **子页签 3：远程更新**
     - 点击 **「发布新版本」** 可自由选择 **「全平台通用发布」**（一份包覆盖所有系统）或 **「指定系统与芯片发布（支持多选）」**，按 **Windows / macOS / Linux** 分组勾选友好名称（如「Windows (64位)」「macOS (Apple 芯片 · M 系列)」「Linux (64位)」，也支持自定义平台），为每个已选平台配置 HTTPS 下载链接、64 位 SHA-256 校验值与选填大小/离线冷签名/Tauri v2 `.sig` 签名。
     - 版本卡片以彩色友好徽章展示已覆盖的全部平台，点击 **「管理平台包」** 可随时为已有版本补挂或更新其他系统安装包；同时支持拖动调整**灰度放量百分比（0%–100%）**、切换**必经跳板版本**标记、以及一键**紧急撤回 / 恢复发布**。
   - **子页签 4：静态展示页（`/p/:app_id`）**
     - 支持拖拽/选择本地单文件 `.html`（上限 512 KB）或直接在线粘贴微调源码，并内置「下载示例模板 (.html)」一键生成带该应用品牌色与套餐的起始静态页。
     - 支持开关公开访问与沙盒内交互脚本，内嵌实时沙盒预览、导出备份与删除操作。
     - 安全机制：服务端返回 `/p/:app_id` 时强制附带无 `allow-same-origin` 的 `CSP: sandbox`，将页面隔离在独立匿名源中，彻底杜绝同源 XSS 读取管理 Cookie 或调用接口；同时支持 `{{APP_NAME}}`、`{{BUY_URL}}`、`{{PORTAL_URL}}`、`{{LATEST_VERSION}}`、`{{DOWNLOAD_URL}}` 可选占位符自动替换。
   - **子页签 5：密钥与接入**
     - 一键复制客户端编译期需硬编码的 `APP_ID` 与 `KEY_RING` JSON 配置。
     - 支持**密钥轮换**：生成新 `kid` 密钥对，同时保留历史公钥平滑过渡（轮换后请先将新公钥追加到客户端再逐步下线旧 `kid`）。
     - **5 分钟快速接入模板与 AI 提示词生成器**：自动填入本应用真实 `APP_ID`、完整合并 `KEY_RING` 与服务地址，既支持 JS/Electron/Node、内嵌收银台、Go、Rust/Tauri v2、Python 五种代码模板一键复制，也内置 **「AI 辅助快速接入提示词生成器」**（8 大开发语言 × 5 种功能范围自由组合，一键复制粘贴给 AI 编程助手即可完成接入）。
     - **在线联调沙盒**：填入本应用任意有效激活码与测试硬件 ID，实测 `/api/v1/activate` 签发接口并在浏览器端基于完整 `KEY_RING` 执行原生 WebCrypto Ed25519 离线验签与协议声明核验，实时展示耗时与结果。
   - **统一草稿提交**：修改套餐、价格、通道绑定或主题色后，底部会浮出黄色提示条，点击 **「保存变更」** 一次性原子落库，或点击 **「放弃修改」** 还原。

### 3.4 订单与权证（Orders & Licenses）
- **订单审核**
  - 按状态筛选（全部 / 待核验 / 待付款 / 已发卡 / 已驳回），支持按订单号、买家邮箱、核对码或激活码搜索，待核验订单自动优先置顶。
  - 核实收款后点击 **「放行发卡」** 即刻签发激活码并同步买家自助门户；若未收到款项或金额不符，点击 **「驳回」** 并填写原因展示给买家。
- **已签发权证、优惠码与卡密池**
  - 支持按应用与状态（有效 / 已暂停 / 已吊销）筛选，支持一键 **导出 CSV** 对账。
  - **编辑与吊销激活码**：支持编辑既有授权状态（取消吊销恢复、临时暂停 `suspended` 拦截激活/续期/增购）、延期 `updates_until` 更新权、调整设备席位上限或转移绑定邮箱；发生退款或密钥泄露时点击 **「吊销」** 并填写原因，新设备将无法激活，已激活客户端在下次静默续期时会收到 `ERR_LICENSE_REVOKED`。
  - **优惠码管理**：支持按百分比或固定金额创建限时限量优惠码，订单过期、驳回或异常时自动释放已占用核销名额。
  - **批量铸码**：针对代理商、企业大客户或促销活动，单次可批量铸造 1–200 枚激活码并导出批次 CSV。
  - **预置卡密池**：查看各套餐当前可用/已售库存，按每行 1 枚批量导入预置卡密（自动去重）；采用底层条件原子抢占机制杜绝高并发超卖，落库异常自动回滚释放库存。

### 3.5 收款通道（Payment Channels）
- 点击 **「新增付款通道」** 可快速选用预设模板（支付宝扫码、USDT-TRC20、Stripe 网关）或完全自定义：
  - **底层核验引擎**：`manual_transfer`（人工转账，安全锁强制人工放行）、`crypto_onchain`（链上核验，内置官方 USDT/USDC 合约地址校验与区块时间防历史交易重放）、`webhook_gateway`（第三方回调网关，通道独立 `webhook_secret` 加密落库且仅写不回显）。
  - **放行策略**：全额自动秒发、小额秒发+大额转人工（按单笔金额上限分流）、人工审核放行。
  - **零图床本地绘码**：直接上传或粘贴收款二维码截图，浏览器本地通过 `jsQR` 提取二维码原文文本并丢弃原图；收银台下单时再由前端实时绘制二维码，无需对象存储，且公开接口不泄露真实收款原文。
- 所有通道卡片均展示当前关联的应用标签，修改或删除通道会强制记录审计日志，且不影响历史在途订单已固化的收款快照。

### 3.6 安全与审计（Security & Audit）
- **全局自动发卡熔断总闸**：遇异常流量或风控紧急情况时可一键「熔断」，所有新订单强制转入人工审核队列，恢复后自动恢复正常放行。
- **TOTP 二次验证保护**：集中管理绑定、换绑与关闭状态。
- **全量操作审计日志**：记录通道修改、风控开关、订单放行/驳回、批量铸码、吊销授权、应用注册、密钥轮换与发版等全部高危写操作，支持按分类与关键词检索。

---

## 4. 买家收银端使用指南（`/buy/:app_id`）

1. **选购与锁价下单**：
   - 打开专属收银台链接 `/buy/<app_id>`，选择套餐；若为团队弹性套餐，可拖动滑块自定义席位数，价格实时联动计算。
   - 填写用于接收激活码及日后自助换机的电子邮箱，选择付款方式并点击下单，系统锁定价格 **30 分钟**并跳转到独立订单页 `/order/<order_id>`。
   - 支持 URL 参数预填与嵌入模式：
     ```text
     /buy/<app_id>?plan=<plan_id>&email=<buyer_email>&channel=<channel_id>&embed=1
     ```
     在 `?embed=1` 模式下支付完成后，页面会向合法父窗口发送 `nomadkey:order_paid` `postMessage` 事件，方便桌面客户端自动回填激活码。
2. **扫码/转账付款与提交凭证**：
   - 订单页展示三步进度条（锁价付款 → 入账核验 → 签发权证）与倒计时。
   - 按页面精确金额扫码或转账，并将**专属核对码**填入转账备注（链上通道可填写交易哈希 `TxHash` 加速核验），完成后点击 **「我已完成付款 · 提交核验」**。
   - 可随时点击 **「复制查单链接」** 保存当前订单页，审核中页面每 10 秒自动静默刷新状态。
3. **领取永久权证卡**：
   - 核验通过后页面立即展开 **3D 全息金属权证卡**，一键复制激活码，按页面指引粘贴至客户端即可完成离线激活。

---

## 5. 买家自助换机门户指南（`/portal`）

1. 打开 `/portal`，输入下单时使用的电子邮箱，点击 **「获取 6 位验证码」**（60 秒冷却防刷，验证码 5 分钟内有效）。
2. 输入邮件中的 6 位数字验证码进入门户，页面将列出该邮箱名下所有已购应用的权证卡、授权席位与绑定终端列表。
3. **自助换机解绑**：
   - 更换新电脑时，点击旧设备右侧的 **「换机解绑」** 并确认，系统立即释放 1 个授权席位，随后即可在新电脑上直接激活。
   - 防滥用规则：每枚激活码在**滚动 30 天内默认最多自助解绑 2 次**（可在各应用配置中按需调整 `max_unbinds_30d`），已解绑记录会直接提示剩余恢复天数；邮箱 OTP 与解绑操作均受分布式限流保护。

---

## 6. 第三方应用接入与联调

NomadKey 采用冻结协议驱动设计，客户端无需引入闭源重型 SDK：
- **完整多语言接入与离线授权指南**：请参阅 [`docs/INTEGRATION_AND_LICENSING.md`](INTEGRATION_AND_LICENSING.md)。
- **开箱即用单文件套件**：
  - JS / TS / Electron / Node：[`sdk/js/nomadkey-client.mjs`](../sdk/js/nomadkey-client.mjs)（零依赖）
  - Go 1.21+：[`sdk/go/nomadkey.go`](../sdk/go/nomadkey.go)（纯标准库，零依赖）
  - Python 3.10+：[`sdk/python/nomadkey_client.py`](../sdk/python/nomadkey_client.py)
  - Rust / Tauri v2：[`sdk/rust/nomadkey.rs`](../sdk/rust/nomadkey.rs)
- **AI 编程助手开箱提示词**：[`docs/AI_INTEGRATION_PROMPTS.md`](AI_INTEGRATION_PROMPTS.md)（按功能模块 / 一键全功能 / 8 大语言定制）。
- **底层密码学与 REST 契约**：完整规范见 [`spec/PROTOCOL.md`](../spec/PROTOCOL.md)、[`spec/openapi.yaml`](../spec/openapi.yaml)，客户端上线前请务必使用 [`spec/vectors.json`](../spec/vectors.json) 验证全部 21 条黄金向量（14 条离线授权 + 2 条设备指纹 + 5 条更新清单）。

---

## 7. 生产部署与日常运维

- **如果你直接下载 GitHub Releases 纯编译包（`nomadkey-<ver>-dist.tar.gz`，零源码、无需克隆仓库与 Python 脚本）**：请直接阅读专门的 **[Release 纯编译产物部署指南 (`docs/DEPLOY_FROM_RELEASE.md`)](DEPLOY_FROM_RELEASE.md)**（覆盖 Cloudflare Workers、Docker Compose + Caddy、Node 22 裸机 `systemd`、前后端分离与版本无损升级）。
- **如果你在源码仓库中使用一键运维脚本部署**：NomadKey 支持在 **Cloudflare Workers + D1** 与 **自建 Linux VPS（Docker Compose + SQLite + Caddy）** 之间自由部署和双向迁库：

### 7.1 两种生产部署模式（默认非破坏性保护既有配置）
- **方案 A：Cloudflare 单 Worker 一体化 + D1（推荐 · 零服务器运维，无需 Pages）**
  1. 执行 `wrangler d1 create nomadkey-db`，将返回的真实 `database_id` 填入 [`deploy/wrangler.toml`](../deploy/wrangler.toml)。
  2. 执行首次迁移、绑定自定义域名并发布（单个 Worker 同时承载 API、收银台、换机门户与 `/admin`）：
     ```bash
     python deploy_cloudflare.py \
       --cf-env production \
       --env-file .env.production \
       --domain license.yourdomain.com \
       --sync-secrets \
       --yes \
       --health-url https://license.yourdomain.com/health
     ```
  > 重复发布默认不覆盖远端已存在的 Worker Secrets、Dashboard 环境变量与已生效的域名路由；仅在显式传入 `--overwrite-secrets` / `--overwrite-domain` 时覆盖。
- **方案 B：自建 Linux VPS（Docker Compose + Caddy 自动 HTTPS）**
  ```bash
  python deploy_server.py \
    --host ubuntu@203.0.113.10 \
    --key ~/.ssh/id_ed25519 \
    --env-file .env.production \
    --domain license.yourdomain.com \
    --acme-email ops@yourdomain.com \
    --install-docker \
    --health-url https://license.yourdomain.com/health
  ```
  > 重复发布默认保留服务器已有 `.env`（仅更新 `NOMADKEY_IMAGE_TAG`）与已修改的 `deploy/Caddyfile`，并自动保持已有 `nomadkey-caddy` 运行状态；如需主动覆盖请显式传入 `--overwrite-env` / `--overwrite-caddyfile` / `--overwrite-domain`。
- **方案 C：GitHub Actions 自动化打包与部署**
  - 推送 `v*` 标签（如 `v1.0.0`）自动触发 [`.github/workflows/release.yml`](../.github/workflows/release.yml)，生成 GitHub Release 安装包（含后端与预构建 `web/dist`）及 `ghcr.io` 多架构 Docker 镜像。
  - 如需云端一键触发线上更新，可在 GitHub Actions 手动运行 [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)（支持 `cloudflare` 与 `server` 双目标）。

### 7.2 Day-2 常用运维命令（`ops.py`）
| 运维操作 | 命令示例 |
| :--- | :--- |
| 健康体检（HTTPS、`/health`、SQLite 完整性） | `python ops.py doctor --url https://license.yourdomain.com/health --host ubuntu@203.0.113.10` |
| AES-256-GCM 加密热备与自动轮转 | `python ops.py backup --mode cloudflare --encrypt-key-env NOMADKEY_BACKUP_KEY --keep 14` |
| 从 Cloudflare D1 无损迁往自建 VPS | `python ops.py migrate-db --host ubuntu@203.0.113.10 --d1-name nomadkey-db` |
| 从自建 VPS 逆向迁回 Cloudflare D1 | `python ops.py migrate-back --host ubuntu@203.0.113.10 --d1-name nomadkey-db` |
| 切换只读维护窗 | `python ops.py maintenance --mode cloudflare --state on` |
| 主加密密钥（KEK）无痛轮换 | `python ops.py rotate-kek --mode server --host ubuntu@203.0.113.10` |
| 生产版本一键回滚 | `python ops.py rollback --mode server --host ubuntu@203.0.113.10` |

---

## 8. 常见问题排查（FAQ）

1. **本地启动提示端口被占用怎么办？**  
   使用 `python run_local.py` 启动时，脚本会自动检测并顺延到下一个可用端口，同时自动同步 Vite 代理与 CORS 配置；只需打开终端最终打印的新地址即可。
2. **丢失验证器手机导致无法登录管理后台怎么办？**  
   - 若当时保存了备用恢复密钥，可在新手机验证器中手动输入该密钥恢复 6 位动态码。
   - 若已彻底遗失，可在服务器环境变量临时配置新的 `NOMADKEY_ADMIN_TOTP_SECRET`（覆盖数据库记录），或通过运维权限清理 `system_settings` 表中的 `admin_totp_secret` 记录后重启服务重新绑定。
3. **买家收银台看不到某个已启用的收款通道？**  
   请依次检查两项：① 该应用的当前套餐是否已配置该通道对应币种（如 `USDT` / `CNY`）的价格（未定价币种的通道会自动隐藏）；② 在 **应用中心 → 目标应用 → 收银与风控** 中检查该通道是否在应用白名单内。
4. **链上付款后为什么没有秒发而是进入待核验？**  
   可能原因包括：① 订单金额超出了该通道或该应用的自动发卡上限阈值；② 全局自动发卡熔断总闸处于开启（暂停自动发卡）状态；③ 对应公链的 `NOMADKEY_*_RPC_URL` 尚未配置或链上确认延迟。此时管理员可直接在控制台人工核验放行。
5. **客户端本地离线验签失败怎么排查？**  
   - 优先确认客户端内置的 `KEY_RING` 与控制台 **应用中心 → 密钥与接入** 中的 `kid` 与 32 字节 Base64Url 公钥完全一致。
   - 确认验签是直接对解码后的原始 `PayloadBytes` 字节执行 Ed25519 验证，而非重新序列化 JSON。
   - 可直接在控制台 **密钥与接入 → 在线联调沙盒** 中使用真实激活码进行端到端验证。
