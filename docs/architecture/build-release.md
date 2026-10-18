# 构建、发布与 App 权限配置

> 最后核实：2026-09-08（自定义模块运行时构建与 CSP；原生红绿灯几何校正） · 依据：直接读取配置文件

## 现状（重要）

**CI 已建立（最小门禁）**：`.github/workflows/ci.yml`（2026-07-08 起）在每个 PR 和 main push 上跑：pnpm 安装（带缓存）→ `pnpm tsc --noEmit` → ESLint 门禁（范围仅 `ConversationCanvas/`，与 eslint.config.js 一致，勿擅自扩大）→ `pnpm test`（vitest，Node 24，测试依赖 node:sqlite）。ubuntu runner，超时 15 分钟，不碰 Tauri/Rust 打包。

**发布流水线已建立**：`.github/workflows/release.yml`（macos runner，超时 60 分钟）在推 `v*` tag 或手动触发时打 universal 包（`--target universal-apple-darwin`），产物上传为 GitHub Releases 草稿。签名与公证按 Secrets 是否配置自动开关——`APPLE_CERTIFICATE` 未配则整组 env 不导出、跳过签名（不能直接把空 Secret 塞进 env，Tauri CLI 只看变量在不在）。操作步骤、Secrets 取值方法与常见失败处理见 `docs/release-pipeline.md`。

## 构建命令

```bash
pnpm dev:electron           # 开发 Electron 版（带助手），默认 localhost:1430，VITE_DEV_PORT 可改
pnpm dev:branch <分支名>    # 一键起某分支的 worktree Electron 开发版，端口从 1430 起自动挑空闲的
pnpm sw <分支名>            # 预览 app（_preview 里的 Electron 开发版，独占 1420）切到某分支
pnpm tauri dev              # 老 Tauri 壳开发（热重载），devUrl 固定 http://localhost:1420
pnpm tauri build           # 本地生产构建（beforeBuildCommand: pnpm build → ../dist）
pnpm tsc --noEmit          # 类型检查
```

自定义模块运行时由 `scripts/react-module-plugin.ts` 使用 esbuild 单独打包：开发服务提供 `/module-runtime/react.js`，生产构建输出同路径静态资源，供隔离 iframe 加载 React 与已内置 UI 组件。桥接脚本保持 `?url&no-inline` 外部资源；Tauri 开发/生产 CSP 的 `script-src` 均允许 `blob:`，无需 `unsafe-inline` 或 `unsafe-eval`。接入契约见 [主题自定义模块](../实施-主题交互容器-20260908.md)。

## 本地开发提速（2026-07-07）

瓶颈是 Rust 编译（前端 Vite ~300ms 就绪，不是问题）；worktree 尤其慢，因默认每个 worktree 各建一份 `src-tauri/target`（~3G）并冷编译。三项优化：

| 项 | 配置位置 | 作用 |
|---|---|---|
| 共享编译缓存 | `.cargo/config.toml`（仓库根，`[build] target-dir`；**机器本地绝对路径，已 gitignore 不入库**） | 主仓库与所有 worktree 共用一份 target。worktree 嵌套在 `.claude/worktrees/` 下，cargo 从 `src-tauri/` 向上查找必命中此配置，故一处配置全生效。换分支只重编改动 crate |
| 精简调试信息 | `src-tauri/Cargo.toml` 的 `[profile.dev] debug = 0` | 砍掉 macOS dsymutil 打包，链接更快、target 2.9G→1.7G。panic 信息照常，仅 backtrace 少行号；本项目不用 Rust 断点调试。需调试改回 `debug = true` |
| 一键脚本 | `scripts/dev-branch.sh` + package.json `dev:branch` | `pnpm dev:branch <分支名>`：建/复用 worktree → 软链主仓库 node_modules → 起 Electron 开发版（老分支没有 Electron 壳时退回 tauri dev） |

- **限制**：cargo 对 target 加锁，同一时刻只能编译一个 worktree（另一个排队等待）；别让两个分支的 app 同时在编译。
- **自愈**：`.cargo/config.toml` 缺失时，`pnpm sw` 与 `pnpm dev:branch` 启动前会自动补回（`scripts/ensure-cargo-cache.sh`，已存在则不动）。曾因该文件丢失导致 `_preview` 冷编译 555 个 crate。
- **回退**：删 `.cargo/config.toml` 与 `[profile.dev]` 段即恢复各目录独立编译；但单删配置文件会在下次启动时被脚本补回，要真回退需同时去掉 `dev-view.sh` / `dev-branch.sh` 里对 `ensure-cargo-cache.sh` 的调用。
- `.cargo/config.toml` 因含机器绝对路径不入库；他人克隆后无此文件，各自走默认独立编译，不受影响。

## 关键配置文件

| 文件 | 作用 |
|---|---|
| `src-tauri/tauri.conf.json` | App 出厂设置：产品名 `ReadingWiki`（窗口标题「深读」）、identifier `com.tauri-app.reading-sby`（改名不动，沿用老数据目录）、窗口 1280×900、Overlay 标题栏与 `trafficLightPosition: { x: 12, y: 30 }`（对齐 56px 主导航）、bundle targets: `["app","dmg"]`（macOS 只出这两种）、category/copyright/最低系统版本、安全节 |
| `src-tauri/Info.plist` | macOS 打包时合并进 app 的 Info.plist：`CFBundleDisplayName` = 深读（文件名保持 ASCII 的 ReadingWiki） |
| `src-tauri/capabilities/default.json` | 主窗口权限清单（Tauri 2 capability 体系） |
| `src-tauri/capabilities/zhihu-fetch.json` | 知乎抓取 WebView 的独立权限（BEV-201） |

## 当前权限（default capability）

sql（execute/select/load）、dialog:open、fs（read-file / write-text-file / mkdir）、http、opener、窗口拖拽。

- **fs:scope 已收紧为 `$APPDATA/**` + `$APPCACHE/**`**（2026-07-04 审查修复）。用户经 dialog 选中的书籍/媒体文件走运行时授权，由 `tauri-plugin-persisted-scope` 跨重启持久化（lib.rs 中注册于 fs 之后）。**收紧前导入的存量书籍没有持久化授权，重开会读不到文件，需重新选择一次文件**（开发期可接受）。`fs:allow-write-text-file` 与 `fs:allow-mkdir` 为 dev 日志落盘用（错误日志在 `$APPDATA/dev-logs/error-log/`；agent 那条 chat-trace NDJSON 已随 agent 退役删除。注意 `writeTextFile` 对应 `write_text_file` 命令，须用 `allow-write-text-file` 而非 `allow-write-file`），scope 仍限 `$APPDATA/**` 不扩。
- **`assetProtocol.scope`（tauri.conf.json 安全节）当前两项**：`$APPDATA/article_images/**`（文章配图本地化）与 `$APPDATA/canvas_media/**`（画布卡内媒体块，2026-08-23）。WebView 只能经 `asset:` 读这两棵子树，别的一律读不到；CSP 的 `img-src` / `media-src` 已含 `asset:` 与 `http://asset.localhost`，加子目录不用改 CSP。对应的 app 数据目录：`$APPDATA/article_images/`、`$APPDATA/canvas_media/blocks/`（媒体块文件，`<mediaId>.<ext>`）、`$APPDATA/dev-logs/error-log/`（dev 错误日志）。**文件拷进这些目录一律走 Rust 命令**（见 data-model.md 的命令清单），不经 plugin-fs，所以 fs:scope 不用为它们放宽。
- **http 白名单已删明文 `http://*`**；`https://*` 保留——网页文章/播客导入是「用户粘贴任意 URL」的产品功能，走 plugin-http，删通配即砍功能。缓解链条：CSP 限制 WebView 侧脚本 + fs 收紧限制可读文件，切断「XSS→读任意文件→外传」链。

## ⚠️ 已知安全隐患（改此区域前必读，另见 P0 清单）

1. ~~`csp: null`~~ —— 2026-07-04 已启用 CSP（prod `csp` + dev `devCsp` 分开，见 tauri.conf.json 安全节）。改 CSP 后必须回归：EPUB 阅读（blob iframe）、PDF（worker）、封面图、转写音频播放。
2. ~~`fs:scope: ["**"]`~~ —— 2026-07-04 已收紧（见上）。
3. `https://*` 通配保留（原因见上），**属已知接受的风险**：plugin-http 可请求任意 https 域名。若未来导入功能改走 Rust 侧带校验的抓取通道，应删除此条。`http://*` 已删除。
4. ~~`useEpub.ts` 的 `allowScriptedContent: true`~~ —— 已复核，实际为 `allowScriptedContent: false`（useEpub.ts:206），EPUB 脚本执行已禁用，此项隐患不成立。

**收紧原则**：改权限时逐条对照真实需求（AI 域名白名单、书籍所在目录 scope、开启 CSP），每收紧一条需回归：导入书、封面显示、翻译、向量化、转写、知乎抓取。

## 排查入口

- 打包失败：先看 `beforeBuildCommand`（前端构建）是否成功，再看 Rust 编译输出。
- 权限报错（"not allowed"）：对照 capabilities/*.json 是否缺对应 permission。
