# 跨语言通用发版与跨账户公开库（`_pub`）自动同步指南

NomadKey 采用 **4 文件解耦流水线架构**，将「通用编排与公开同步」与「项目语言专属 CI/打包」彻底分离，适配 **任意编程语言**（Node / TypeScript / Go / Rust / Python / C# / Java / C++ 等）：

```text
.github/workflows/
├── ci-release-sync.yml  ← [100% 通用总编排] 零修改复制到任意项目，严格串联 ci -> release -> sync
├── sync.yml             ← [100% 通用同步器] 零修改复制到任意项目，跨账户自动建 `_pub` 并推文件与 Release
├── ci.yml               ← [项目自定义] 按自身语言编写 CI 测试（只需声明 on: workflow_call）
└── release.yml          ← [项目自定义] 按自身语言编写打包与发 Release（声明 on: workflow_call + outputs）
```

> 生产部署（[`deploy.yml`](../.github/workflows/deploy.yml)）与数据库备份（[`backup-d1.yml`](../.github/workflows/backup-d1.yml)）均为**纯人工 `workflow_dispatch` 触发**，绝不会被发版流水线自动调用。

---

## 1 分钟复制到任意其他项目

### 第 1 步：原样复制 2 个通用文件（零修改）
将以下两个文件复制到目标私有仓库 A 的 `.github/workflows/` 目录：
1. [`.github/workflows/ci-release-sync.yml`](../.github/workflows/ci-release-sync.yml)
2. [`.github/workflows/sync.yml`](../.github/workflows/sync.yml)

### 第 2 步：在目标项目中提供自己的 `ci.yml` 与 `release.yml`
只需满足极简的 `workflow_call` 契约，内部命令完全按你的项目语言自由编写：

- **`ci.yml` 契约**（只需在 `on:` 中加上 `workflow_call:`）：
  ```yaml
  on:
    push:
      branches: [main, master]
    pull_request:
      branches: [main, master]
    workflow_call:
  ```
- **`release.yml` 契约**（不要在 `release.yml` 上重复配 `push: tags: ['v*']`，由 `ci-release-sync.yml` 统一触发）：
  ```yaml
  on:
    workflow_call:
      inputs:
        release_tag:
          required: false
          type: string
          default: ''
      outputs:
        version:
          value: ${{ jobs.package.outputs.version }}
        published_release:
          value: ${{ jobs.package.outputs.published_release }} # "true" 或 "false"（可省略，默认非空 version 即同步）
  ```

### 第 3 步：在账户 B 生成 1 个最小权限 PAT，填入仓库 A 的 Secret（支持跨账户）
1. 登录 **公开目标账户 B** 的 GitHub → **Settings → Developer settings → Personal access tokens → Tokens (classic)** → **Generate new token (classic)**：
   - 勾选 **`public_repo`**（最小权限，可自动创建账户 B 下的 `<源仓库名>_pub` 公开库、推送文件与发布 Release，完全不触碰私有仓库；若目标为组织请确认具备组织建库权限或勾选 `repo`）。
2. 回到 **私有源账户 A** 的仓库 A → **Settings → Secrets and variables → Actions → Secrets** 新增：

| Secret 名称 | 说明 |
| :--- | :--- |
| `PUBLIC_SYNC_TOKEN` | 粘贴上述 **账户 B** 生成的 PAT。`sync.yml` 会自动调 `gh api user` 识别账户 B 登录名，**推向个人账户 B 无需填 `PUBLIC_TARGET_OWNER`**；读取私有仓 A 仅用内置 `GITHUB_TOKEN`，凭证完全隔离。未配置时 Stage 3 自动跳过，不影响打包。 |

### 第 4 步：按需配置仓库变量（Variables，可选，不配走默认值）
在仓库 A → **Settings → Secrets and variables → Actions → Variables** 中配置：

| 变量名 | 默认值 | 用途与示例 |
| :--- | :--- | :--- |
| `PUBLIC_SYNC_PATHS` | `README.md` | 要公开的文件/目录白名单（逗号或换行分隔），支持 `源路径:目标路径` 重命名。<br>仅暴露文档/运行包（推荐）：`README.md, LICENSE, CHANGELOG.md, docs/`（配合纯编译 Release 产物 `nomadkey-<ver>-dist.tar.gz`，零源码泄露）<br>自定义映射示例：`docs/PUBLIC_README.md:README.md, LICENSE` |
| `PUBLIC_SYNC_EXCLUDES` | 空 | 从同步目录中排除的 glob 规则，如 `docs/internal/*, *.draft.md` |
| `PUBLIC_RELEASE_ASSET_GLOB` | `*`（全部产物） | 仅同步匹配的 Release 附件（逗号分隔），如 `*.tar.gz, *.exe, SHA256SUMS.txt` |
| `PUBLIC_REPO_SUFFIX` | `_pub` | 目标公开仓库后缀（默认 `<源仓库名>_pub`） |
| `PUBLIC_TARGET_OWNER` | 自动识别为账户 B | 推向账户 B 个人名下无需填写；仅目标为账户 B 名下某个 **Organization 组织** 时填写 |
| `PUBLIC_TARGET_REPO` | `<源仓库名><后缀>` | 仅当不想使用 `<源仓库名>_pub` 命名时覆盖 |
| `PUBLIC_REWRITE_RELEASE_URLS` | `true` | 自动把 Release 说明中的私有源仓库链接重写为公开库 B 链接，防泄露账户 A |
| `PUBLIC_SYNC_ON_PUSH` | `false` | 默认关闭（仅在发布 Release、总编排调用或手动触发时同步）；设为 `true` 可开启主分支 push 自动同步文件 |
| `PUBLIC_CLEAN_ORPHANS` | `true` | 自动清理公开库中已从 `PUBLIC_SYNC_PATHS` 移除的旧文件 |

---

## 执行流程与安全保障

- **推送 `v*` 标签（如 `git tag -a v1.0.0 -m "v1.0.0" && git push origin v1.0.0`）**：
  1. **Stage 1 (`ci.yml`)**：执行完整 CI 检查与测试，失败则直接阻断后续步骤；
  2. **Stage 2 (`release.yml`)**：CI 通过后执行构建、打包、生成 `SHA256SUMS.txt` 并发布私有仓 A 的 GitHub Release；
  3. **Stage 3 (`sync.yml`)**：打包成功后自动创建/更新 `<账户B>/<源仓库名>_pub`：
     - 绝不推送私有仓 A 的 Git 历史（干净单次快照提交 + `github-actions[bot]` 作者）；
     - 内置硬黑名单自动拦阻 `.env*`、`*.key`、`*.pem`、`*.db`、`node_modules/` 与 `..` 路径穿越；
     - 流式下载并镜像过滤后的 Release 产物，自动重写私有源仓库 URL。
- **手动触发与首次历史补迁**：
  - 在 **Actions → CI, Release & Public Sync** 可手动触发全流程（支持勾选 `dry_run: true` 预览 Stage 3）；
  - 在 **Actions → Sync Public Repository** 单独运行 `sync.yml` 并将 `release_tag` 设为 `all`，可一键将历史全部已发布 Release 批量镜像到 `_pub`。
