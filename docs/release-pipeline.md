# 发版流水线使用说明

面向「要发一个新版本给别人用」的场景。打包在 GitHub 的机器上跑，本机不用装 Xcode 也不用等编译。

一次跑两个平台（矩阵，互不牵连，一个挂了另一个照出包）：

| 平台 | runner | 产物 |
|---|---|---|
| macOS | `macos-latest` | `.dmg`（安装包）和 `.app`（应用本体），Intel / Apple Silicon 同一个包 |
| Windows | `windows-latest` | NSIS 安装包 `*-setup.exe`，x64，装到当前用户目录（不用管理员权限） |

产物有两个去处：GitHub Releases（草稿，留档 + 人工确认）和 Cloudflare R2（对外分发，官网下载按钮
指的就是它）。**仓库是 private，Releases 的附件外人下不了**，所以给别人的链接一律走 R2。

---

## 一、发一个版本，五步

### 1. 改版本号（三处必须一致）

| 文件 | 改哪一行 |
|---|---|
| `package.json` | `"version": "1.0.0"` |
| `src-tauri/tauri.conf.json` | `"version": "1.0.0"` |
| `src-tauri/Cargo.toml` | `version = "1.0.0"` |

> Release 的标题「问集 1.0.0」取的是 `src-tauri/tauri.conf.json` 里的版本号，别漏改这一处；
> R2 的留档路径 `releases/<版本>/` 也取自它。改完 `Cargo.toml` 在 `src-tauri/` 下跑一次
> `cargo metadata --format-version 1 > /dev/null` 把 `Cargo.lock` 里的版本号一起刷新。
>
> 官网 `site/index.html` 里那行「当前版本 x.y.z」是手写的，发版时顺手改掉。

### 2. 提交

```bash
git commit -am "chore: 发布 1.0.0"
git push
```

### 3. 打 tag

```bash
git tag v1.0.0
```

tag 名字必须是 `v` 开头（`v1.0.0`），流水线只认这个前缀。

### 4. 推 tag（这一步才真正触发打包）

```bash
git push origin v1.0.0
```

### 5. 看进度、发布

- 打开仓库的 **Actions** 标签页，会看到一个叫 `Release` 的任务在跑，两个平台各一格。全程大约 15~30 分钟（编译 Rust 最慢；开了公证还要等 Apple 排队）。
- 跑完后去 **Releases** 页，会看到一个**草稿（Draft）**版本，两个平台的产物都挂在下面；同时 R2 上的 `latest/` 已经被这一版覆盖（官网下载按钮立刻生效，不等你点 Publish）。
- 自己先下载 dmg / exe 各装一遍确认没问题，把发布说明写好，再点 **Publish release**。发布之前外人看不到；觉得不对可以直接删掉草稿重来。

---

## 二、Secrets 清单（配了才会签名，不配也能打包）

不配任何 Secret 也能跑完，只是产出的是**未签名**的包：自己电脑上能装，别人下载后 macOS 会弹「无法验证开发者」。要给别人用就得配下面这些。

配置位置：仓库 **Settings → Secrets and variables → Actions → New repository secret**。

| 名字 | 是什么 | 从哪拿 |
|---|---|---|
| `APPLE_CERTIFICATE` | 签名证书本身（文本形式） | 钥匙串里找到 **Developer ID Application** 证书 → 右键导出为 `.p12` → 终端里 `base64 -i 证书.p12 \| pbcopy` → 粘贴 |
| `APPLE_CERTIFICATE_PASSWORD` | 上一步导出 `.p12` 时设的密码 | 你自己设的那个 |
| `APPLE_SIGNING_IDENTITY` | 用哪个身份签名 | 形如 `Developer ID Application: 张三 (A1B2C3D4E5)`；终端 `security find-identity -v -p codesigning` 能列出来，整行引号里的内容照抄 |
| `APPLE_ID` | 开发者账号邮箱 | 你登录 developer.apple.com 用的邮箱 |
| `APPLE_PASSWORD` | **App 专用密码**（不是账号登录密码） | appleid.apple.com → 登录 → 「登录与安全」→「App 专用密码」→ 生成一个，形如 `abcd-efgh-ijkl-mnop` |
| `APPLE_TEAM_ID` | 团队编号，10 位字母数字 | developer.apple.com → Membership（会员详情）页上的 Team ID |
| `TAURI_SIGNING_PRIVATE_KEY` | 自动更新用的签名私钥 | **必配**（自动更新上线后），填 `~/.tauri/wenji.key` 的全文，见下面第三节 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 上面这把私钥的密码 | 本项目的私钥没设密码，**不用配** |

几点说明：

- **证书和公证是两件事**：证书（前三项）解决「包是谁签的」，公证（中间三项）解决「Apple 认不认这个包」。只配证书不配公证也能跑，但用户首次打开仍可能被拦。
- 只要 `APPLE_CERTIFICATE` 没配，签名和公证会整组跳过，流水线照样绿。
- Secret 存进去之后**看不到原文**，只能覆盖重填。

---

## 二·五、R2 分发（官网下载按钮指的地方）

仓库是 private，GitHub Releases 的附件外人下不了，所以官网的下载链接指向 Cloudflare R2 的
公开域名。流水线在 tauri-action 之后多跑一步，把包按下面的布局传上去。

**bucket**：`wenji-releases`

| 对象路径 | 是什么 |
|---|---|
| `releases/<版本>/<原文件名>` | 留档，按版本号分目录，永不覆盖（版本号取 `tauri.conf.json`） |
| `latest/ReadingWiki-macOS.dmg` | 最新 macOS 包，固定地址，每次发版覆盖 |
| `latest/ReadingWiki-Windows-Setup.exe` | 最新 Windows 安装包，同上 |
| `latest/version.json` | `{"version":"0.9.0","tag":"v0.9.0"}`，给官网/更新检查读 |
| `latest/latest.json` | 自动更新清单，已装的 app 读的就是它（格式见第三节） |

`latest/` 下的对象带 `Cache-Control: public, max-age=300`（5 分钟），发版后不用等太久就能拿到新包。

需要三个 Secret，都在 Cloudflare 控制台拿（**R2 → 管理 API 令牌 → 创建 API 令牌**，权限选
「对象读写」并限定到 `wenji-releases` 这一个 bucket）：

| 名字 | 是什么 | 从哪拿 |
|---|---|---|
| `R2_ACCOUNT_ID` | Cloudflare 账号 ID | R2 概览页右侧，或 S3 兼容端点 `https://<账号ID>.r2.cloudflarestorage.com` 里那一段 |
| `R2_ACCESS_KEY_ID` | 令牌的 Access Key ID | 创建令牌时给一次 |
| `R2_SECRET_ACCESS_KEY` | 令牌的 Secret Access Key | 同上，**只显示一次**，当场存好 |

三个都不配也不会红：上传那步的 `if` 判到 `R2_ACCESS_KEY_ID` 为空就整步跳过，只出 Releases 草稿。

bucket 还要接一个公开访问的域名（R2 → 设置 → 自定义域名）：`dl.readingwiki.com`，官网
`site/index.html` 里的下载链接已指向它。官网本身托管在 Cloudflare Pages（连 GitHub 仓库，输出目录
`site`，无构建命令），绑 `readingwiki.com`。

---

## 三、自动更新

已装的 app 自己发现新版、下载、装上、重启。更新源同样是 R2（private 仓库的 Releases 外人下不了）。

### 签名密钥（最要紧的一件事）

更新包必须用一把固定的私钥签名，app 里写死了对应的公钥，验不过的包一律拒装。

- 私钥：`~/.tauri/wenji.key`（开发者本机，无密码）。
- 公钥：写死在 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。
- CI 用的 Secret：`TAURI_SIGNING_PRIVATE_KEY` = 私钥文件的**全文**（`cat ~/.tauri/wenji.key | pbcopy`）；
  密码那个 Secret 不用配（这把私钥没设密码）。

> **私钥丢了 = 所有已装的 app 永远收不到更新**。换一把新的，老版本验签一律失败，只能让每个用户
> 自己去官网重下重装。**务必另存一份备份**（密码管理器 / 离线介质），别只躺在这一台机器的
> `~/.tauri/` 里。

### 清单长什么样

地址固定在 `https://dl.readingwiki.com/latest/latest.json`（app 里写死，见 `plugins.updater.endpoints`）：

```json
{
  "version": "0.9.1",
  "notes": "问集 0.9.1",
  "pub_date": "2026-09-12T10:00:00Z",
  "platforms": {
    "darwin-aarch64": { "signature": "…", "url": "https://dl.readingwiki.com/releases/0.9.1/ReadingWiki.app.tar.gz" },
    "darwin-x86_64":  { "signature": "…", "url": "…（同一个 universal 包）" },
    "darwin-universal": { "signature": "…", "url": "…" },
    "windows-x86_64": { "signature": "…", "url": "https://dl.readingwiki.com/releases/0.9.1/ReadingWiki_0.9.1_x64-setup.exe" }
  }
}
```

- macOS 更新走 `.app.tar.gz`（原地替换 `.app`），不是 dmg；dmg 只给人手动下载装。
- Windows 更新就是那个 `*-setup.exe`，`installMode: passive` = 静默装完自己重启。

### 谁生成它

`scripts/release/updater-manifest.mjs`，两个子命令：

1. `fragment` — 每个平台的 build job 跑一次，在自己的 bundle 目录里找更新器产物和 `.sig`，
   产出该平台的 `platforms` 片段，用 artifact 传出去；
2. `merge` — 独立的 `manifest` job（`needs: build`）把两个片段合成 `latest.json` 传到 R2。

**为什么要等两个平台都成功**：清单是一份整体，只发一半等于给另一半平台的用户推一个下不动的
地址，更新会一直失败。所以 macOS 那格挂了，Windows 的清单也不会发。

tauri-action 自己也能生成一份清单（`includeUpdaterJson`），但它写的地址指向 private 仓库的
Releases 附件，用户下不动，所以关掉了。

### app 那边的行为

- 启动 8 秒后静默查一次（`src/hooks/useUpdateCheck.ts`）。有新版只弹一条 toast「问集有新版本 x.y.z」，
  点「查看」才出更新弹窗；点「稍后」本次运行不再提示，重开 app 会再问。
- 设置面板（阅读器右上角齿轮）底部有「关于」：当前版本 + 手动「检查更新」，能区分「已是最新版本」
  和「检查失败，稍后再试」。
- **开发态和浏览器预览一律不查**（`pnpm dev` 装不上更新包，查了也白查）。

### 第一次带自动更新的版本是 0.9.1

更新器是 0.9.1 才加进去的，**0.9.0 装机的用户收不到任何提示**——他们的 app 里根本没有更新器。
这批人只能手动去官网重下一次。从 0.9.1 起才是自动的。

---

## 四、手动触发（试跑、补发）

不想真打一个正式 tag，或者想在开发分支上先试一次：

```bash
gh workflow run release.yml --ref <分支名> -f tag=v0.9.0-test
```

- `--ref` 指定用哪个分支的代码。
- `-f tag=` 指定给这次产物挂的 tag 名（会自动创建）。测试就用 `-test` 之类的后缀，跟正式版本区分开。
- 也可以在网页上操作：Actions → 左侧选 `Release` → 右上角 **Run workflow**。
- 试跑完记得把草稿 Release 和测试 tag 删掉，别留在仓库里。

---

## 五、常见失败与处理

### 证书密码错

日志里出现 `security: SecKeychainItemImport: MAC verification failed` 或导入证书那步失败。

→ `APPLE_CERTIFICATE_PASSWORD` 和导出 `.p12` 时设的密码对不上。重新导出一次证书，密码用简单点的，两个 Secret 一起更新（base64 内容也要重贴）。

### 公证被拒

日志里 `notarytool` 返回 `Invalid` 或 `Rejected`。Apple 只说「不通过」，具体原因要单独查：

```bash
xcrun notarytool log <日志里给的 submission-id> \
  --apple-id <你的邮箱> --password <App 专用密码> --team-id <TeamID>
```

常见原因：用了错误类型的证书（必须是 **Developer ID Application**，不是 Development 或 Distribution）、App 专用密码过期、Team ID 填错。

### Rust 编译超时

任务卡在编译，跑满 60 分钟被掐断。

→ 一般是缓存没命中（第一次跑、或改了依赖）导致全量编译。**先直接重跑一次**（Actions 页面右上角 Re-run failed jobs），第二次有缓存通常十几分钟就过。连续两次都超时再考虑调大 `release.yml` 里的 `timeout-minutes`。

### Windows 那格挂了，macOS 没事

矩阵 `fail-fast: false`，两个平台互不牵连——重跑失败的那格即可（Actions 页右上角 Re-run
failed jobs），已经成功的那格产物还在。

Windows 侧常见的是原生依赖编译不过（keyring 的 `windows-native` 等）。日志里找第一个
`error:` 开头的 Rust 报错，不在最后几行。

### 其他

Actions 页面点进失败的那一步，红色报错通常在日志最后二三十行。看不懂就把这段贴出来问。
