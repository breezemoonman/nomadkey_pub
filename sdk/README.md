# NomadKey 可选单文件参考接入套件（MIT-0 / 公共领域）

> **核心原则：OpenAPI 优先、零 SDK 强绑定。**  
> 任何编程语言都可以不引入本目录中的任何文件，直接依据 [`spec/openapi.yaml`](../spec/openapi.yaml)、[`spec/PROTOCOL.md`](../spec/PROTOCOL.md) 与 [`spec/vectors.json`](../spec/vectors.json) 完成接入（也可以直接复制 [`docs/AI_INTEGRATION_PROMPTS.md`](../docs/AI_INTEGRATION_PROMPTS.md) 中的提示词让 AI 助手生成代码）。
>
> 本目录提供 4 门最常用语言的**单文件拷贝即用参考实现**（全部 `MIT-0` 公共领域，可直接拷贝进商业闭源项目，无需安装专有包），已完整内置 **7 步离线授权验签、6 步远程更新清单双签验签、8 秒请求超时、结构化精准吊销错误与收银/续费/增购链接构造**。

---

## 单文件参考套件清单

| 语言 / 运行时 | 参考文件 | 外部依赖 | 内置能力 |
| :--- | :--- | :--- | :--- |
| **JS / TS / Electron / Node 20+ / Deno / 扩展** | [`js/nomadkey-client.mjs`](js/nomadkey-client.mjs) + [`.d.mts`](js/nomadkey-client.d.mts) | **0 依赖**（原生 `fetch` + WebCrypto） | 离线验签、更新清单双签验签、8s 超时、`activate/refresh/deactivate/checkUpdate`、收银/续费/增购 URL |
| **Go 1.21+** | [`go/nomadkey.go`](go/nomadkey.go) | **0 依赖**（100% Go 标准库） | 离线验签、更新清单双签验签、8s 超时、结构化 `*APIError` (`IsRevoked()`)、`CheckUpdate`、收银/续费/增购 URL |
| **Python 3.10+** | [`python/nomadkey_client.py`](python/nomadkey_client.py) | `cryptography`（Apache-2.0 / BSD） | 离线验签、更新清单双签验签、8s 超时、结构化 `NomadKeyClientError` (`is_revoked`)、`check_update`、收银/续费/增购 URL |
| **Rust / Tauri v2** | [`rust/nomadkey.rs`](rust/nomadkey.rs) | `ed25519-dalek` / `sha2` / `base64` / `serde` | 离线验签、更新清单双签验签（零 HTTP 库绑定，可搭配 `reqwest` / `ureq` 及 Tauri v2 Updater） |

---

## 各平台稳定 `platform_machine_id` 采集来源

所有语言均按 `lowercase_hex(SHA-256(platform_machine_id + ":" + app_id))` 生成 64 位小写设备指纹：

- **Windows**：注册表 `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`（去除空白与大括号 `{}`）
- **macOS**：`ioreg -rd1 -c IOPlatformExpertDevice` 中的 `IOPlatformUUID`
- **Linux**：`/etc/machine-id`（不存在时回退 `/var/lib/dbus/machine-id`）

---

## 黄金向量自检

上线前请务必验证客户端离线验签逻辑 100% 通过 [`spec/vectors.json`](../spec/vectors.json) 全部 **21 条黄金向量**（14 条离线授权验签 + 2 条设备指纹 + 5 条远程更新清单验签）：

- **JS / TS**：仓库内已内置自动化测试，运行 `pnpm --filter @nomadkey/server test` 即可自动验证 `sdk/js/nomadkey-client.mjs`。
- **AI 辅助接入提示词**：见 [`docs/AI_INTEGRATION_PROMPTS.md`](../docs/AI_INTEGRATION_PROMPTS.md)（支持按功能拆分、一键全功能与 8 大语言定制提示词）。
