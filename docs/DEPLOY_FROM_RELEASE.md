# NomadKey 编译产物（Release）生产部署指南

> 本文档面向直接下载 **GitHub Releases 纯编译部署包** 的用户——**无需克隆源码仓库、无需安装 pnpm 或 Python、无需任何源码编译步骤**，解压即可部署运行。

---

## 1. 下载与完整性校验

从 GitHub Releases 下载以下文件（常规一体化部署只需第 1 个包 + 校验文件）：
- `nomadkey-<version>-dist.tar.gz`：**一体化完整编译部署包**（内置 Node 22 服务端、Cloudflare Worker 入口、编译后前端含 `/admin`、SQL 迁移与部署配置）
- `nomadkey-<version>-web-dist.tar.gz`（可选）：仅做前后端分离静态托管时才需要
- `SHA256SUMS.txt`：SHA-256 校验清单

### 校验与解压

**Linux / macOS：**
```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
mkdir -p nomadkey && tar -xzf nomadkey-v1.0.0-dist.tar.gz -C nomadkey
cd nomadkey
```

**Windows PowerShell：**
```powershell
Get-FileHash .\nomadkey-v1.0.0-dist.tar.gz -Algorithm SHA256
# 核对输出的 Hash 与 SHA256SUMS.txt 中一致后解压：
mkdir nomadkey; tar -xzf .\nomadkey-v1.0.0-dist.tar.gz -C .\nomadkey
cd .\nomadkey
```

### 解压后目录结构（零 `.ts` / `.svelte` 源码）
```text
nomadkey/
├── server/
│   ├── dist/
│   │   ├── node-server.mjs      # Node 22 单文件服务端（仅依赖 better-sqlite3）
│   │   └── cf-worker.mjs        # Cloudflare Workers 单文件入口（0 外部依赖）
│   ├── drizzle/0000_init.sql    # SQLite / D1 建表初始化 SQL
│   └── package.json             # 精简运行时清单（仅 better-sqlite3）
├── web/dist/                    # 完整编译前端（收银台 / 换机门户 / 管理端 /admin + _headers）
├── deploy/
│   ├── wrangler.toml            # Cloudflare 单 Worker 一体化配置（已指向 cf-worker.mjs）
│   ├── Dockerfile               # 纯运行版容器镜像配置
│   ├── docker-compose.yml       # Docker Compose + 可选 Caddy HTTPS 编排
│   └── Caddyfile                # 生产反代与管理端隔离配置
├── deploy_cloudflare.py         # 一键部署至 Cloudflare Workers + D1（支持 --auto-init 零明文部署）
├── deploy_server.py             # 一键 SSH 部署至 Linux VPS（支持 --auto-init / --vault，WAL 热备）
├── ops.py                       # Day-2 运维工具箱（保险箱 / 指纹核对 / 加密热备 / 迁库 / 回滚 / 轮换 KEK）
├── scripts/                     # 部署、运维与本地加密保险箱共享库（纯 Python 标准库）
├── .env.example                 # 环境变量模板
├── DEPLOY.md                    # 本部署指南
├── README.md
└── LICENSE
```

---

## 2. 生成生产必填密钥（所有方案通用）

NomadKey 生产环境强制要求以下 **3 个核心随机密钥**，请先了解各自作用再生成配置：

| 变量名 | 核心用途 | 格式要求 | 能否直接修改 | 是否必须离线备份 |
| :--- | :--- | :--- | :--- | :---: |
| `NOMADKEY_MASTER_KEK` | 用 `AES-256-GCM` 信封加密数据库内全部高敏感密钥（各应用 Ed25519 私钥、待激活轮换私钥、TOTP 2FA 密钥、通道 Webhook 密钥） | 32 字节（64 位十六进制） | **严禁直接手改覆盖**（否则无法解密历史私钥；跨云迁库两端必须一致；如需更换请走 `ops.py rotate-kek`） | **必须离线双份备份** |
| `NOMADKEY_ADMIN_PASSPHRASE` | 登录 `/admin` 管理控制台的管理员主口令（搭配 TOTP 2FA） | `>= 12` 位强随机串 | 随时可改（改后重启/重新部署生效，不影响数据与授权） | 建议存密码管理器 |
| `NOMADKEY_ADMIN_SESSION_SECRET` | 对 `/admin` 的 `HttpOnly` 登录会话 Cookie 做 `HMAC-SHA256` 签名防伪 | `>= 16` 位强随机串（推荐 32 字节） | 随时可改（改后所有已登录后台会话立即失效、重登即可） | 不必备份 |

### 生成与安全保管（推荐：零明文 `.env.production` 加密保险箱）

**不再需要手写或长期在本地留存明文 `.env.production`！**你有两种零明文方式：

1. **方式一（最简 · 首次部署时直接追加 `--auto-init`）**：部署脚本会在内存中随机生成上述 3 个强密钥，直接推入 Cloudflare Secrets 或通过 SSH 标准输入直写远端 `600` 权限 `.env`，并在本机加密保存为 `nomadkey-secrets.nkenc`（`scrypt + AES-256-GCM`），**本机全程不落地任何明文 `.env`**。后续升级直接部署，连保险箱都不必提供。
2. **方式二（提前离线生成加密保险箱，再用 `--vault` 复用）**：
   ```bash
   # 在本机生成 3 个核心密钥并加密封装进 nomadkey-secrets.nkenc（只提示一次口令，不写明文）
   python ops.py init-secrets --vault nomadkey-secrets.nkenc

   # 日后需要查看明文（如登录 /admin 或跨云迁库，Cloudflare Secrets 为只写不可读）：仅在终端内存解密显示，不落盘
   python ops.py open-vault nomadkey-secrets.nkenc

   # 计算 8 位单向安全指纹，与 /admin -> 安全与审计 面板实时核对是否一致
   python ops.py fingerprint --vault nomadkey-secrets.nkenc
   ```

> 如在无 Python 环境下手动部署，也可用 `openssl rand -hex 32` / `openssl rand -base64 24` / `openssl rand -base64 32` 或 Node.js 生成：  
> `node -e "const c=require('crypto'); console.log('NOMADKEY_MASTER_KEK='+c.randomBytes(32).toString('hex')); console.log('NOMADKEY_ADMIN_PASSPHRASE='+c.randomBytes(18).toString('base64url')); console.log('NOMADKEY_ADMIN_SESSION_SECRET='+c.randomBytes(32).toString('base64url'))"`

---

## 3. 方案 A：Cloudflare Workers + D1 单 Worker 一体化部署（推荐 · 零服务器运维）

单个 Worker 同时托管全部 `/api/*`、`/p/*`、`/health` 与前端 `/`、`/portal`、`/admin`（**无需 Cloudflare Pages，也无需 `npm install`**）。

### 第 1 步：安装并登录 Wrangler（需 Node.js >= 20）
```bash
npm install -g wrangler@4
wrangler login
```

### 第 2 步：创建 D1 数据库并填写 `database_id`
```bash
wrangler d1 create nomadkey-db
```
复制命令输出的 `database_id`，编辑 `deploy/wrangler.toml`，将两处占位的 `00000000-0000-0000-0000-000000000000` 替换为真实 ID。

### 第 3 步：应用数据库初始化迁移
```bash
wrangler d1 migrations apply nomadkey-db \
  --remote \
  --config deploy/wrangler.toml \
  --env production \
  -y
```

### 第 4 步：写入生产必填 Secrets（加密托管在 Cloudflare）
```bash
wrangler secret put NOMADKEY_MASTER_KEK --config deploy/wrangler.toml --env production
wrangler secret put NOMADKEY_ADMIN_PASSPHRASE --config deploy/wrangler.toml --env production
wrangler secret put NOMADKEY_ADMIN_SESSION_SECRET --config deploy/wrangler.toml --env production
```
> 按需可继续用 `wrangler secret put <变量名>` 注入邮件网关（`NOMADKEY_MAIL_API_URL` / `NOMADKEY_MAIL_API_KEY` / `NOMADKEY_MAIL_FROM`）、公链 RPC（`NOMADKEY_BSC_RPC_URL` 等）、Webhook 密钥或 `NOMADKEY_EMBED_ORIGINS`。

### 第 5 步：一键发布并绑定自定义域名
> 前提：域名已托管在当前 Cloudflare 账号 DNS 下。

- **方式 A1（推荐 · 一键脚本，零明文 `.env.production`，内置 D1 备份、Secret 无痕注入与 `/health` 探活）**：
  ```bash
  # 首次发布：--auto-init 在内存生成 3 个核心密钥 -> 直推 Cloudflare Secrets -> 本机仅留加密保险箱 nomadkey-secrets.nkenc
  python deploy_cloudflare.py \
    --cf-env production \
    --domain license.yourdomain.com \
    --auto-init \
    --yes \
    --health-url https://license.yourdomain.com/health

  # 后续迭代升级（零密钥参数，云端已生效 Secrets 与域名路由自动保留，绝不覆盖）
  python deploy_cloudflare.py \
    --cf-env production \
    --domain license.yourdomain.com \
    --yes \
    --health-url https://license.yourdomain.com/health
  ```
  > 若已有提前生成的 `.nkenc` 保险箱，可将 `--auto-init` 换为 `--vault nomadkey-secrets.nkenc`；旧版 `--env-file .env.production --sync-secrets` 仍完整兼容。
- **方式 A2（纯 Wrangler 命令，无 Python 环境）**：
  ```bash
  wrangler deploy \
    --config deploy/wrangler.toml \
    --env production \
    --keep-vars \
    --domain license.yourdomain.com
  ```

### 后续版本无损升级（Cloudflare）
1. 备份你当前已填好真实 `database_id` 的 `deploy/wrangler.toml`；
2. 下载新版 `nomadkey-vX.Y.Z-dist.tar.gz` 解压覆盖旧文件，还原你的 `deploy/wrangler.toml`；
3. 如有新增 SQL 迁移，再跑一次 `wrangler d1 migrations apply ...`，然后执行上面的 `wrangler deploy --keep-vars` 即可（**已有 D1 数据与全部 Secrets 完全保留，不会丢失**）。

---

## 4. 方案 B：Linux 服务器 Docker Compose 部署（SQLite WAL + 自动 HTTPS）

适合任意已安装 Docker & Docker Compose v2 的 Linux VPS（1 核 512 MB 内存即可流畅运行）。

### 方式 B0（推荐 · 本机一键 SSH 远程发布，零本地 `.env.production`，自动 WAL 热备与保留既有配置）
在你的本地电脑解压发布包后，执行一条命令即可完成密钥生成与加密保存、上传、备份、建容器与探活（**无需手写 `.env.production`**）：

```bash
# 首次发布：--auto-init 在内存生成密钥 -> SSH 标准输入直写远端 600 权限 .env -> 本机仅落盘加密保险箱
python deploy_server.py \
  --host ubuntu@203.0.113.10 \
  --key ~/.ssh/id_ed25519 \
  --auto-init \
  --domain license.yourdomain.com \
  --acme-email ops@yourdomain.com \
  --install-docker \
  --health-url https://license.yourdomain.com/health

# 后续版本升级：无需提供任何密钥或保险箱（远端已有 .env 与 Caddyfile 自动保留）
python deploy_server.py \
  --host ubuntu@203.0.113.10 \
  --key ~/.ssh/id_ed25519 \
  --health-url https://license.yourdomain.com/health
```
> 若复用已有加密保险箱（如从 Cloudflare 迁至 VPS 时保持相同 KEK），将 `--auto-init` 换为 `--vault nomadkey-secrets.nkenc` 即可；旧版 `--env-file .env.production` 仍完整兼容。

### 如直接在服务器本机手动部署：
### 第 1 步：准备环境变量与数据目录权限
```bash
cp .env.example .env
chmod 600 .env
# 编辑 .env，填入第 2 节生成的 3 个核心密钥及 NOMADKEY_DOMAIN / NOMADKEY_ACME_EMAIL
nano .env

# 容器内以 UID 1000 (node) 运行，提前确保 data/ 目录可写
mkdir -p data
chown -R 1000:1000 data
```

### 第 2 步：启动服务（按需二选一）

- **方式 B1：使用内置 Caddy 自动申请与续期 Let's Encrypt HTTPS 证书**（需提前将 `NOMADKEY_DOMAIN` 的 A/AAAA 记录指向本机 IP，并放行 80/443 端口）：
  ```bash
  docker compose -f deploy/docker-compose.yml --profile caddy up -d --build
  ```
  > 注意：内置 `deploy/Caddyfile` 默认仅放行内网/Tailscale 段访问 `/admin`（防公网扫描）；如无内网组网、需公网直连 `/admin`（系统已内置强口令 + TOTP 2FA 防护），请先注释掉 `deploy/Caddyfile` 中 `@public_admin_blocked` 对应的 3 行。

- **方式 B2：本机已有 Nginx / Caddy / Cloudflare Tunnel 反向代理**（仅启动 NomadKey 主容器，监听 `127.0.0.1:8787`）：
  ```bash
  docker compose -f deploy/docker-compose.yml up -d --build
  ```
  在你的反代配置中将全部流量反向代理至 `http://127.0.0.1:8787` 即可（容器已默认开启 `SERVE_WEB_DIST=1`，同源直出 API 与全部前端页面）。

### 后续版本无损升级（Docker）
1. 提前备份数据库：`cp data/nomadkey.db backups/nomadkey_$(date +%Y%m%d).db`；
2. 解压新版 `dist.tar.gz` 覆盖 `server/`、`web/`、`deploy/Dockerfile`（**保留你已配置的 `.env`、`data/` 与已定制的 `deploy/Caddyfile`**）；
3. 重新构建并平滑重启：`docker compose -f deploy/docker-compose.yml up -d --build`（若开启了 Caddy 则加上 `--profile caddy`）。

---

## 5. 方案 C：Node.js 22 裸机直接运行（无 Docker 环境）

适合没有 Docker 的轻量服务器、树莓派或本地物理机（要求 **Node.js 22 LTS** 及基础 C/C++ 编译工具以安装 `better-sqlite3`）。

### 第 1 步：安装唯一运行时依赖 `better-sqlite3`
```bash
cd server
npm install --omit=dev
cd ..
```

### 第 2 步：配置环境变量并测试启动
```bash
cp .env.example .env
chmod 600 .env
# 编辑 .env，填入 3 个必填密钥，并将 SQLITE_PATH 改为如 /opt/nomadkey/data/nomadkey.db
mkdir -p data

# 加载 .env 并启动（自动建表 + 托管 web/dist）
set -a; source .env; set +a
SERVE_WEB_DIST=1 WEB_DIST_DIR="$(pwd)/web/dist" node server/dist/node-server.mjs
```

### 第 3 步：配置 `systemd` 后台常驻（Linux 推荐）
新建 `/etc/systemd/system/nomadkey.service`（假设解压路径为 `/opt/nomadkey`）：

```ini
[Unit]
Description=NomadKey Licensing & Checkout Engine
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/nomadkey/server
EnvironmentFile=/opt/nomadkey/.env
Environment=NODE_ENV=production
Environment=SERVE_WEB_DIST=1
Environment=WEB_DIST_DIR=/opt/nomadkey/web/dist
ExecStart=/usr/bin/node /opt/nomadkey/server/dist/node-server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

启用并启动服务：
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nomadkey
sudo systemctl status nomadkey
```

---

## 6. 方案 D：前后端分离托管（使用 `nomadkey-<ver>-web-dist.tar.gz`）

仅当你需要将前端页面单独放到 Nginx / Caddy / Cloudflare Pages / 静态 CDN 时使用：
1. 解压 `nomadkey-v1.0.0-web-dist.tar.gz` 到静态站点根目录（例如 `/var/www/nomadkey`）；
2. 在反向代理中将 `/api/*`、`/p/*`、`/health` 转发至 NomadKey 后端地址，其余路径做 SPA 回退至 `/index.html`：
   ```nginx
   location ~ ^/(api/|p/|health$) {
       proxy_pass http://127.0.0.1:8787;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   location / {
       root /var/www/nomadkey;
       try_files $uri $uri/ /index.html;
   }
   ```
3. 如前端与后端使用不同域名，请在后端配置 `NOMADKEY_CORS_ORIGINS=https://你的前端域名`。

---

## 7. Day-2 生产运维工具箱（内置 `ops.py`）

发布包根目录已内置纯 Python 标准库编写的 `ops.py`（无需安装额外 Python 依赖），可直接用于日常生产运维：

| 运维场景 | 命令示例 |
| :--- | :--- |
| **生成核心密钥加密保险箱**（零明文落地） | `python ops.py init-secrets --vault nomadkey-secrets.nkenc` |
| **终端内存解密查看保险箱**（解决 Cloudflare Secrets 只写不可读） | `python ops.py open-vault nomadkey-secrets.nkenc` |
| **计算 8 位单向安全指纹**（与 `/admin -> 安全与审计` 核对一致） | `python ops.py fingerprint --vault nomadkey-secrets.nkenc` |
| **SSH 安全查看远端 VPS 密钥**（默认脱敏+指纹，`--reveal` 才显明文） | `python ops.py show-secrets --host ubuntu@203.0.113.10` |
| **全链路体检**（TLS 证书剩余天数、`/health`、SQLite 完整性） | `python ops.py doctor --url https://license.yourdomain.com/health --host ubuntu@203.0.113.10` |
| **AES-256-GCM 加密热备与轮转**（支持 Cloudflare D1 与 VPS WAL 热备） | `python ops.py backup --mode cloudflare --encrypt-key-env NOMADKEY_BACKUP_KEY --keep 14` |
| **从 Cloudflare D1 无损迁往自建 VPS** | `python ops.py migrate-db --host ubuntu@203.0.113.10 --d1-name nomadkey-db` |
| **从自建 VPS 逆向迁回 Cloudflare D1** | `python ops.py migrate-back --host ubuntu@203.0.113.10 --d1-name nomadkey-db` |
| **切换只读维护窗**（拦截新下单，存量客户端续期不受影响） | `python ops.py maintenance --mode cloudflare --state on` |
| **主密钥 KEK 无痛轮换**（原子事务重加密全部 4 类密文并回验，客户端零感知） | `python ops.py rotate-kek --mode server --host ubuntu@203.0.113.10` |
| **生产版本秒级回滚** | `python ops.py rollback --mode server --host ubuntu@203.0.113.10` |

---

## 8. 首次上线 5 步必做验收清单

1. **健康探活**：访问 `https://license.yourdomain.com/health`，确认返回：
   ```json
   { "ok": true, "service": "nomadkey", "version": "1.0.0", "db_ok": true, "kek_ready": true }
   ```
2. **登录管理后台并绑定 TOTP 2FA**：打开 `https://license.yourdomain.com/admin`，使用 `NOMADKEY_ADMIN_PASSPHRASE` 登录，立即按页面向导用验证器（Google Authenticator / 1Password / Apple 密码）扫码绑定 2FA，并**离线抄录恢复密钥**。
3. **注册真实应用并导出 `KEY_RING`**：生产空库默认不会灌入演示数据（`NOMADKEY_SEED_DEMO=0`）。前往 **应用中心 → 注册新应用**，配置真实套餐价格后，进入 **密钥与接入** 复制 `APP_ID` 与 `KEY_RING`（也可直接使用内置 **AI 辅助快速接入提示词生成器** 接入客户端）。
4. **配置收款通道与发信网关**：前往 **收款通道** 启用微信/支付宝/银行卡/USDT/Stripe 通道并执行一次真实下单—核验—激活闭环测试；如需自动发送激活码邮件与买家换机 OTP，请确保配置了 `NOMADKEY_MAIL_API_URL` / `KEY` / `FROM`。
5. **备份底线**：
   - 将 `NOMADKEY_MASTER_KEK` 与 TOTP 恢复密钥离线双份保存；
   - 定期备份数据库（Docker/裸机备份 `data/nomadkey.db`，Cloudflare D1 通过 `wrangler d1 export nomadkey-db --remote --output backup.sql` 导出）。
