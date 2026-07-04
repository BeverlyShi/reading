# 构建、发布与 App 权限配置

> 最后核实：2026-07-03 · 依据：直接读取配置文件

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

## ⚠️ 已知安全隐患（改此区域前必读，另见 P0 清单）

1. `csp: null` —— 内容安全策略完全关闭。
2. `fs:scope: ["**"]` —— 允许读取整个文件系统，远超实际需要（书籍文件+封面目录）。
3. http 白名单末尾的 `https://*` / `http://*` 使前面的精确白名单（deepseek/siliconflow 等）形同虚设。
4. ~~`useEpub.ts` 的 `allowScriptedContent: true`~~ —— 已复核，实际为 `allowScriptedContent: false`（useEpub.ts:206），EPUB 脚本执行已禁用，此项隐患不成立。

**收紧原则**：改权限时逐条对照真实需求（AI 域名白名单、书籍所在目录 scope、开启 CSP），每收紧一条需回归：导入书、封面显示、翻译、向量化、转写、知乎抓取。

## 排查入口

- 打包失败：先看 `beforeBuildCommand`（前端构建）是否成功，再看 Rust 编译输出。
- 权限报错（"not allowed"）：对照 capabilities/*.json 是否缺对应 permission。
