# Reading 收藏（Chrome 插件）

把当前网页的正文抽出来，发给本机运行的 Reading app 入库。纯 JS + Manifest V3，**没有构建步骤**，
这个目录就是插件本体；也不联任何外部服务，只往 `127.0.0.1` 发请求。

## 安装（三步）

1. **加载插件**：Chrome 打开 `chrome://extensions`，右上角开「开发者模式」，点「加载已解压的扩展程序」，
   选中本目录（`extension/`）。
2. **拿 token**：启动 Reading app，token 在
   `~/Library/Application Support/com.tauri-app.reading-sby/extension_token.txt`
   （首次启动自动生成的 64 位十六进制串）。app 的设置页入口尚未接上，暂时直接读这个文件；
   也可以在 app 的 devtools 里 `invoke('get_extension_import_token')`，会连端口一起返回。
3. **填 token**：右键插件图标 →「选项」，粘贴 token → 保存 → 点「测试连接」，显示「连上了」即可用。

之后在任意文章页点工具栏的 Reading 图标：角标出现绿色 ✓ 就是已存进 app（同一 URL 再存会更新原条目，
不会重复新建）。

## 失败对照

角标变红 ✗ 时，把鼠标停在插件图标上看 tooltip，对照下表：

| 提示                       | 原因                                     | 怎么办                                              |
| -------------------------- | ---------------------------------------- | --------------------------------------------------- |
| 连不上 Reading（已试 …）   | app 没启动，或本机端口全被占             | 打开 Reading app 再点一次                           |
| token 不对                 | token 填错，或 app 换过 token 文件       | 重新复制 `extension_token.txt` 的内容，回选项页粘贴 |
| 这个页面没抽出正文         | 不是文章页 / 正文靠脚本延迟渲染          | 等页面加载完再点；实在抽不出就用 app 内导入         |
| 这个页面不允许插件运行     | `chrome://`、应用商店、本地 PDF 等受限页 | 换普通网页                                          |
| 正文超过 10MB              | 单篇上限                                 | 拆开或用 app 内导入                                 |
| 黄色 `!` 角标 + 弹出选项页 | 还没配 token                             | 按上面第 3 步填一次                                 |

## 目录结构

- `manifest.json` — MV3 清单：工具栏按钮 + service worker + `http://127.0.0.1/*` 权限
- `background.js` — service worker：注入抽取脚本 → 探测端口（17872–17876）→ 带 token POST `/import` → 角标反馈
- `content.js` — 页面侧抽取：`Readability.parse()` 出正文，组装 payload
- `vendor/Readability.js` — Mozilla Readability 0.6.0（原样 vendor，Apache-2.0，见 `vendor/LICENSE.md`）
- `options.html` / `options.js` — token 设置页与「测试连接」
- `icons/` — 纯色占位图标

## 和 app 的接口

app 侧实现见 `packages/desktop/src/localServer.ts`：

- `GET /ping` → `{"ok":true,"app":"reading"}`，不需要 token，用来认端口
- `GET /auth-check` → 带 `X-Import-Token` 头，对返回 200、错返回 401，「测试连接」用
- `POST /import` → 头 `X-Import-Token`，body `{url, title, html, siteName?, capturedAt?}`
  （`capturedAt` 是毫秒时间戳数字），成功 200 / token 错 401 / 内容不合法 400 / 超 10MB 413
