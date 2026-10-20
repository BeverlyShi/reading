# 发版流水线使用说明

面向「要发一个新版本给别人用」的场景。打包在 GitHub 的机器上跑，本机不用等打包。

发版分两段，中间隔一道人工确认：

1. **构建**（`.github/workflows/release.yml`，推 tag 自动跑）：两个平台各出安装包，挂到 GitHub Release
   草稿，并留档到 R2 的 `releases/<版本>/`。**这一段不影响任何用户**。
2. **推广**（`.github/workflows/release-promote.yml`，手动跑）：把 `releases/<版本>/` 放进 R2 的 `latest/`——
   官网下载按钮立刻拿到新包，已装的 app 下次查更新就会看到。

| 平台 | runner | 命令 | 产物（`packages/desktop/release/`） |
|---|---|---|---|
| macOS | `macos-latest` | `pnpm --filter @reading/desktop dist:mac` | `ReadingWiki-<版本>-mac-universal.dmg` / `.zip`（各带 `.blockmap`）、`latest-mac.yml` |
| Windows | `windows-latest` | `pnpm --filter @reading/desktop dist:win` | `ReadingWiki-<版本>-win-x64-Setup.exe`（带 `.blockmap`）、`latest.yml` |

两个平台互不牵连（`fail-fast: false`），一个挂了另一个照出包。Mac 是 universal 包（Intel / Apple 芯片
通用），ad-hoc 签名（没有 Apple 开发者账号），用户首次打开要在「系统设置 → 隐私与安全性」里放行；
Windows 是 NSIS 一键安装、装到当前用户目录，未签名，暂标「测试版」。

**仓库是 private，Releases 的附件外人下不了**，给别人的链接一律走 R2（`dl.readingwiki.com`）。

---

## 一、发一个版本

### 1. 改版本号

只改一处：`packages/desktop/package.json` 的 `"version"`。安装包文件名、更新清单、R2 目录、Release 标题
都取它。tag 必须等于 `v` + 这个版本号，对不上流水线第一步就失败。

> 官网几个 html 里的「当前版本 x.y.z」是手写的，推广完再改（见第 7 步）。

### 2. 合入 main

照常走分支 → PR → CI 绿 → 合入（见 CLAUDE.md）。

### 3. 推 tag（触发构建）

```bash
git checkout main && git pull
git tag v0.9.2
git push origin v0.9.2
```

### 4. 等构建

Actions 页的 `Release` 任务：先 `prepare`（定版本、建草稿 Release「深读 0.9.2」），再两个平台的 `build`
并行。跑完后：

- Releases 页有一个**草稿**，挂着两个平台的全部产物；
- R2 `releases/0.9.2/` 有同样一套文件（R2 Secrets 没配就只有草稿）。

### 5. 本机装一遍

从 Release 草稿（或 `https://dl.readingwiki.com/releases/0.9.2/ReadingWiki-0.9.2-mac-universal.dmg`）
下载装上，打开、助手能回复、读一本书，确认能用。

### 6. 推广到 latest/

```bash
gh workflow run release-promote.yml -f version=0.9.2
```

（或网页：Actions → `Release Promote` → Run workflow，填版本号。）跑完看任务摘要，列出了写进 `latest/` 的
每个文件。同时去 Releases 页把草稿的发布说明写好、点 **Publish release**（只是留档，对外分发不靠它）。

- 某个平台的安装包不在 `releases/0.9.2/` 里就跳过该平台（比如 Windows 那格挂了，先只推 Mac）；
  之后补上了再跑一次 promote 即可。
- 安装包在、但清单缺了或清单引用的文件缺了，整次失败，`latest/` 一个文件都不动。
- **回退**：对上一个版本再跑一次 promote。

### 7. 官网切链接

官网下载按钮指 `https://dl.readingwiki.com/latest/ReadingWiki-macOS.dmg`、
`…/latest/ReadingWiki-Windows-Setup.exe`，版本文字改成新版本号（中英 4 个 html），合入后核对线上。

---

## 二、R2 布局

**bucket**：`wenji-releases`，公开域名 `dl.readingwiki.com`（R2 → 设置 → 自定义域名）。

| 对象路径 | 谁写 | 是什么 |
|---|---|---|
| `releases/<版本>/ReadingWiki-<版本>-mac-universal.dmg` / `.zip`（+ `.blockmap`） | 构建 | Mac 留档；zip 是自动更新用的 |
| `releases/<版本>/ReadingWiki-<版本>-win-x64-Setup.exe`（+ `.blockmap`） | 构建 | Windows 留档，也是 Windows 的更新包 |
| `releases/<版本>/latest-mac.yml`、`latest.yml` | 构建 | electron-builder 原样清单，文件地址是相对文件名 |
| `releases/<版本>-test/…` | 试跑 | 同上一套，见第四节 |
| `latest/ReadingWiki-macOS.dmg` | 推广 | 官网 Mac 下载按钮 |
| `latest/ReadingWiki-Windows-Setup.exe` | 推广 | 官网 Windows 下载按钮 |
| `latest/latest-mac.yml`、`latest/latest.yml` | 推广 | 自动更新清单，已装的 app 读这里；文件地址改写成 `https://dl.readingwiki.com/releases/<版本>/<文件名>` |
| `latest/version.json` | 推广 | `{"version":"0.9.2","tag":"v0.9.2"}` |

`latest/` 下的对象都带 `Cache-Control: public, max-age=300`（5 分钟）。

清单改写由 `scripts/release/rewrite-update-yml.mjs` 做：只动 `url:` / `path:` 两种行，其余（sha512、size）
原样；会核对清单里的 `version` 与要推广的版本一致，拒绝已经是绝对地址的清单（防止改两遍）。为什么要改写：
electron-builder 写的是相对文件名，app 会把它拼在清单所在目录后面，也就是 `latest/<文件名>`，而安装包只在
`releases/<版本>/`。

老 Tauri 时代留下的 `latest/Wenji-*`、`latest/latest.json` 不删也不再更新（没有存量用户）。

---

## 三、Secrets 清单

配置位置：仓库 **Settings → Secrets and variables → Actions**。

| 名字 | 是什么 | 从哪拿 |
|---|---|---|
| `R2_ACCOUNT_ID` | Cloudflare 账号 ID | R2 概览页右侧，或 S3 兼容端点 `https://<账号ID>.r2.cloudflarestorage.com` 里那一段 |
| `R2_ACCESS_KEY_ID` | R2 API 令牌的 Access Key ID | R2 → 管理 API 令牌 → 创建（权限「对象读写」，限定到 `wenji-releases`），创建时给一次 |
| `R2_SECRET_ACCESS_KEY` | 同一令牌的 Secret Access Key | 同上，**只显示一次**，当场存好 |

- 构建：三个都不配也不会红，只跳过 R2 上传，产物只在 Release 草稿里。
- 推广：没配直接失败（推广就是写 R2）。
- `GITHUB_TOKEN` 是 Actions 自带的，不用配。

**不再需要的**：Tauri 时代的 `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
（更新器签名私钥）和 `APPLE_*` 一组（Mac 现在是 ad-hoc 签名）。Secrets 里留着无害，可以删。
但 **`~/.tauri/wenji.key` 这把私钥本身请保留备份**（密码管理器 / 离线介质）：万一要给装着老 Tauri 版的人
推一次更新，只有它签的包能被老版本接受。

将来有了 Apple 开发者账号要正式签名公证，再在 `release.yml` 的 Mac 打包步骤加证书相关 env
（electron-builder 认 `CSC_LINK` / `CSC_KEY_PASSWORD` / `APPLE_ID` 等），并把 `electron-builder.yml` 的
`identity: "-"` 去掉。

---

## 四、试跑（不打正式 tag）

规则只看 ref：**在 tag 上跑 = 正式；在分支上跑 = 试跑**。

```bash
gh workflow run release.yml --ref <分支名>
```

试跑不建 Release，只把产物传到 R2 `releases/<版本>-test/`（同一版本每次试跑覆盖），和正式版分开。下载：
`https://dl.readingwiki.com/releases/0.9.2-test/ReadingWiki-0.9.2-mac-universal.dmg`。
`-test` 目录不能推广（promote 会拒绝）。R2 Secrets 没配时试跑只能看日志，拿不到包。

试跑用的是 `--ref` 那个分支上的 workflow 文件，所以改 `release.yml` 本身也能先在分支上验。
`release-promote.yml` 只能对已存在的版本跑，改它之后可以对某个已推广的版本再推一次来验证（结果不变）。

要补发某个已有 tag（比如 Windows 那格挂了想整体重跑）：Actions 页 Re-run failed jobs；或
`gh workflow run release.yml --ref v0.9.2`。附件按同名覆盖。

---

## 五、常见失败与处理

### prepare 报「tag 是 vX，但版本是 Y」

忘了改 `packages/desktop/package.json` 的版本，或 tag 打错。删掉 tag（`git push origin :refs/tags/v0.9.2`
+ `git tag -d v0.9.2`），改好版本合入 main 后重打。

### 「缺少产物 …」

electron-builder 的产物名和流水线核对的名字对不上（改过 `electron-builder.yml` 的 `artifactName`？）。
日志里会列出 `release/` 里实际有什么。两边要一起改，推广流程里的名字也一样（`release-promote.yml`）。

### stage 那步下载失败

`packages/desktop/scripts/stage.mjs` 会从 GitHub 下载 ripgrep、用 npm 拉原生包的其它架构版本。网络抖动
直接 Re-run failed jobs。报「ripgrep 校验失败」说明下载内容不对，不要改 sha256 绕过，先查原因。

### 一个平台挂了，另一个没事

重跑失败的那格即可（Actions 页右上角 Re-run failed jobs），附件按同名覆盖。也可以先只推广成功的那个平台。

### 其他

Actions 页面点进失败的那一步，红色报错通常在日志最后二三十行。看不懂就把这段贴出来问。
