# 构建、发布与 App 权限配置

> 最后核实：2026-07-04 · 依据：直接读取配置文件

## 现状（重要）

**CI/CD 尚未建立**：仓库中没有 `.github/workflows/`。「.dmg 必须经 GitHub Actions 签名打包」是规划而非现实，目前只能本地构建（无签名）。建立 CI 时更新本文档。

## 构建命令

```bash
pnpm tauri dev     # 开发（热重载），devUrl http://localhost:1420
pnpm tauri build   # 本地生产构建（beforeBuildCommand: pnpm build → ../dist）
pnpm tsc --noEmit  # 类型检查
```

## 关键配置文件

| 文件 | 作用 |
|---|---|
| `src-tauri/tauri.conf.json` | App 出厂设置：产品名 `reading-sby`、identifier `com.tauri-app.reading-sby`、窗口 1280×900（dragDrop 关闭）、bundle targets: all、安全节 |
| `src-tauri/capabilities/default.json` | 主窗口权限清单（Tauri 2 capability 体系） |
| `src-tauri/capabilities/zhihu-fetch.json` | 知乎抓取 WebView 的独立权限（BEV-201） |

## 当前权限（default capability）

sql（execute/select/load）、dialog:open、fs:read-file、http、opener、窗口拖拽。

- **fs:scope 已收紧为 `$APPDATA/**` + `$APPCACHE/**`**（2026-07-04 审查修复）。用户经 dialog 选中的书籍/媒体文件走运行时授权，由 `tauri-plugin-persisted-scope` 跨重启持久化（lib.rs 中注册于 fs 之后）。**收紧前导入的存量书籍没有持久化授权，重开会读不到文件，需重新选择一次文件**（开发期可接受）。
- **http 白名单已删明文 `http://*`**；`https://*` 保留——网页文章/播客导入是「用户粘贴任意 URL」的产品功能，走 plugin-http，删通配即砍功能。缓解链条：CSP 限制 WebView 侧脚本 + fs 收紧限制可读文件，切断「XSS→读任意文件→外传」链。

## ⚠️ 已知安全隐患（改此区域前必读，另见 P0 清单）

1. ~~`csp: null`~~ —— 2026-07-04 已启用 CSP（prod `csp` + dev `devCsp` 分开，见 tauri.conf.json 安全节）。改 CSP 后必须回归：EPUB 阅读（blob iframe）、PDF（worker）、封面图、转写音频播放、AI 对话。
2. ~~`fs:scope: ["**"]`~~ —— 2026-07-04 已收紧（见上）。
3. `https://*` 通配保留（原因见上），**属已知接受的风险**：plugin-http 可请求任意 https 域名。若未来导入功能改走 Rust 侧带校验的抓取通道，应删除此条。`http://*` 已删除。
4. ~~`useEpub.ts` 的 `allowScriptedContent: true`~~ —— 已复核，实际为 `allowScriptedContent: false`（useEpub.ts:206），EPUB 脚本执行已禁用，此项隐患不成立。

**收紧原则**：改权限时逐条对照真实需求（AI 域名白名单、书籍所在目录 scope、开启 CSP），每收紧一条需回归：导入书、封面显示、翻译、向量化、转写、知乎抓取。

## 排查入口

- 打包失败：先看 `beforeBuildCommand`（前端构建）是否成功，再看 Rust 编译输出。
- 权限报错（"not allowed"）：对照 capabilities/*.json 是否缺对应 permission。
