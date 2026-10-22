# 构建、发布与 App 安全配置

> 最后核实：2026-10-19（换 Electron 壳、删 Tauri 壳） · 依据：直接读取 `packages/desktop` 的源码与配置

## 现状（重要）

桌面 app 是 **Electron 壳**（`packages/desktop`）：主进程、预加载脚本在这里，界面是仓库根的 React 应用（`src/`），
数据层与多表事务命令在 `packages/core`（Node）。原 Tauri 壳（`src-tauri/`）已整块删除；只有早于 PR#720 的老分支
自带 `src-tauri`，`pnpm dev:branch` / `pnpm sw` 遇到这类分支会退回 `pnpm tauri dev`。

**CI（最小门禁）**：`.github/workflows/ci.yml` 在每个 PR 和 main push 上跑：pnpm 安装（带缓存）→ `pnpm tsc --noEmit`
→ ESLint 门禁（范围仅 `ConversationCanvas/`，与 eslint.config.js 一致，勿擅自扩大）→ `pnpm test`（vitest，Node 24，
测试依赖 node:sqlite）。ubuntu runner，不打安装包。

**发版流水线**：`.github/workflows/release.yml`（推 `v*` tag 或手动触发）在 macos-latest / windows-latest 上各跑
`dist:mac` / `dist:win`，产物挂 GitHub Release 草稿并留档 R2 `releases/<版本>/`；`release-promote.yml`（手动）
再把它推广到 `latest/`。操作步骤与文件布局见 `docs/release-pipeline.md`。

## 构建命令

```bash
pnpm dev:electron           # 开发 Electron 版（带助手），默认 localhost:1430，VITE_DEV_PORT 可改
pnpm dev:branch <分支名>    # 一键起某分支的 worktree Electron 开发版，端口从 1430 起自动挑空闲的
pnpm sw <分支名>            # 预览 app（_preview 里的 Electron 开发版，独占 1420）切到某分支
pnpm dev                    # 只起界面（纯浏览器，没有主进程：数据库 / 命令一律不可用）
pnpm --filter @reading/desktop dist:mac   # 本机出 Mac 安装包（universal dmg + zip）
pnpm --filter @reading/desktop dist:win   # 出 Windows 安装包（NSIS），流水线在 windows runner 上跑
pnpm tsc                    # 类型检查（根 + core / mcp / agent / desktop 各包）
```

`pnpm dev:electron`（`packages/desktop/scripts/dev.mjs`）同时起 vite（界面热更新）和 esbuild 监听（主进程），
主进程或 core 改了自动重打并重启窗口。开发版的 Electron 浏览器缓存在 `ReadingWiki-dev`，各窗口共用。

### 安装包怎么出来（dist:mac / dist:win 按顺序跑）

1. 仓库根 `pnpm build`：vite 打界面到根 `dist/`。
2. `packages/desktop/scripts/build.mjs`：esbuild 把主进程、预加载脚本（连同 `@reading/core` 源码）打成
   `packages/desktop/dist/*.cjs`，助手子进程（`packages/agent` 的 host）另打成 `dist/agent-host.mjs`；
   原生模块（钥匙串、分词）、electron-updater、Pi 不打进去，运行时从 node_modules 加载。
3. `scripts/stage.mjs mac|win`：在 `packages/desktop/build/` 摆 staging 目录——`build/app/`（package.json、`dist/`、
   界面 `renderer/`、npm 在干净目录里装的运行时 node_modules，绕开 pnpm 软链；Mac 原生包 x64 / arm64 两套都装）、
   `build/resources/`（`pi-config/` = 助手配置目录 `packages/agent/.pi`，与 ripgrep `bin/rg`，Mac 用 lipo 合成 universal）。
4. `scripts/pack.mjs mac|win`：去掉 pnpm 的环境变量后跑 electron-builder（配置 `packages/desktop/electron-builder.yml`），
   产物落 `packages/desktop/release/`（gitignore，`build/` 同样不入库）。

electron-builder 要点：appId `com.readingwiki.app`、productName `ReadingWiki`、Mac 显示名「深读」（`extendInfo.CFBundleDisplayName`）；
图标在 `packages/desktop/assets/`（`icon.icns` / `icon.ico`）；`asar: true`，原生 `.node` 与 Pi 包目录 `asarUnpack`；
Mac 是 ad-hoc 签名（`identity: "-"`，没有 Apple 开发者账号，未公证）、最低 12.0；Windows NSIS 一键安装、按用户安装、卸载不删数据。
版本号只有一处：`packages/desktop/package.json` 的 `version`。

自定义模块运行时由 `scripts/react-module-plugin.ts` 使用 esbuild 单独打包：开发服务提供 `/module-runtime/react.js`，
生产构建输出同路径静态资源，供隔离 iframe 加载 React 与已内置 UI 组件。接入契约见 [主题自定义模块](../实施-主题交互容器-20260908.md)。

## 数据目录与钥匙串（不能改）

| 项 | 值 | 说明 |
|---|---|---|
| 用户数据目录 | Mac `~/Library/Application Support/com.tauri-app.reading-sby`，Windows `%APPDATA%\com.tauri-app.reading-sby` | `packages/core/src/paths.ts` 写死（Tauri 时代的 bundle id），换壳原地沿用，**不能改**。库文件 `reading-sby.db`、`article_images/`、`canvas_media/`、`extension_token.txt` 等都在这里 |
| Electron 浏览器缓存（userData） | `ReadingWiki`（开发版 `ReadingWiki-dev`） | `main.ts` 里 `app.setPath('userData', …)`，与上面的数据目录分开 |
| 钥匙串服务名 | `wenji`（account = provider；读不到时回退旧名 `reading-sby` 并迁过来） | `packages/core/src/keychain`，**不能改**，否则已存的 Key 读不出来 |

主进程是唯一读钥匙串的进程，助手子进程要 Key 由主进程交给它（避免另一个进程再弹授权框）。

### 冒烟隔离开关

- `READING_DATA_DIR=<目录>`：数据目录换成这里（core 的 `getAppDataDir` 优先读它），不碰真实数据。
- `READING_KEYRING_SERVICE=<服务名>`：钥匙串改用这个服务名、且不回退旧服务名，碰不到真实 Key（读真实条目还会弹授权框卡住主线程）。

两个配套使用，跑打包后的 app 或开发版冒烟时都设上。更新重启时这两个变量（连同 `WENJI_UPDATE_URL`）会原样带给新进程
（`updateManifest.ts` 的 `RELAUNCH_ENV`）。

## 自动更新

主进程 `packages/desktop/src/updater.ts`，只在打包后启用（开发态查更新一律当「已是最新」）。清单在
`https://dl.readingwiki.com/latest/`（`WENJI_UPDATE_URL` 可换测试地址），由 electron-builder 生成、发版流水线改写后上传。

- **Mac**：没有正式签名，用不了 electron-updater（Squirrel.Mac 要求签名）。自己做：读 `latest-mac.yml` → 下载 zip 并核对 sha512
  → `ditto` 解压 → 用户点重启时起独立脚本，等本进程退出后把新 .app 换到原路径再打开。不在 .app 里跑、或原路径不可写
  （只读卷、App Translocation）就不自更新，界面改为「去官网下载」。
- **Windows**：electron-updater（generic provider，同一地址），不自动下载、退出时不自动装，按界面节奏来。

界面经平台层 `checkUpdate`（`src/platform/electron.ts`）调过去，启动 8 秒静默查一次、设置「关于」可手动查（`src/services/updater.ts`）。

## 安全配置

- **窗口**：界面隔离、沙箱、不给界面 Node；界面只能经预加载脚本挂在 `window.wenji` 上的桥调主进程（`preload.ts` / `ipc.ts`）。
  界面侧统一走 `src/platform`（守门测试 `tests/platformBoundary.test.ts` 拦直接 import electron）。
- **CSP**：在 `packages/desktop/src/protocol.ts`。打包后界面从 `app://bundle/` 加载，协议处理器给 HTML 响应加
  `Content-Security-Policy`；开发时界面来自 vite（热更新要内联脚本），不加 CSP。改 CSP 后必须回归：EPUB（blob iframe）、
  PDF（worker）、自定义模块 iframe（`blob:` 与 127.0.0.1:17872–17876）、YouTube 播放页、公式字体、封面图、转写音视频播放。
- **本地文件**：`asset://localhost/<编码后的绝对路径>`（地址格式与 Tauri 时代一致，正文里存的老地址照样能显示），
  只放行数据目录下的 `article_images` / `canvas_media` / `agent/attachments` 和界面授权过的音视频文件。
  文件拷进这些目录一律走主进程命令。
- **外网请求**：界面的 `appFetch` 经平台层走主进程（`packages/desktop/src/http.ts`）绕开 CORS；「用户粘贴任意 URL 导入」
  是产品功能，所以不设域名白名单——已知接受的风险，靠 CSP 限制界面脚本、asset 协议限制可读文件来切断「XSS→读任意文件→外传」链。
- **本机服务**：`localServer.ts` 只绑回环地址，端口 17872 起依次试到 17876，固定随机令牌（数据目录 `extension_token.txt`）。

## 排查入口

- 打包失败：按 dist 的四步逐个看——界面 `pnpm build`、主进程 `build.mjs`、`stage.mjs`（npm 安装 / ripgrep 下载 / lipo）、
  electron-builder 输出。
- 打包后的 app 白屏或资源 404：看 `app://` 协议是否指向 app 内的 `renderer/`（`protocol.ts`），以及 CSP 是否拦了资源。
- 打包后功能不可用（助手起不来、grep 不可用）：看 `extraResources` 的 `pi-config/`、`bin/rg` 是否在包里，原生 `.node` 是否在 asar 外。
