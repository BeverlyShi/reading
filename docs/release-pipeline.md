# 发版流水线使用说明

面向「要发一个新版本给别人用」的场景。打包在 GitHub 的机器上跑，本机不用装 Xcode 也不用等编译。

产物是 macOS 的 `.dmg`（安装包）和 `.app`（应用本体），两种芯片（Intel / Apple Silicon）用同一个包。

---

## 一、发一个版本，五步

### 1. 改版本号（三处必须一致）

| 文件 | 改哪一行 |
|---|---|
| `package.json` | `"version": "1.0.0"` |
| `src-tauri/tauri.conf.json` | `"version": "1.0.0"` |
| `src-tauri/Cargo.toml` | `version = "1.0.0"` |

> Release 的标题「问集 1.0.0」取的是 `src-tauri/tauri.conf.json` 里的版本号，别漏改这一处。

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

- 打开仓库的 **Actions** 标签页，会看到一个叫 `Release` 的任务在跑。全程大约 15~30 分钟（编译 Rust 最慢；开了公证还要等 Apple 排队）。
- 跑完后去 **Releases** 页，会看到一个**草稿（Draft）**版本，产物已经挂在下面。
- 自己先下载 dmg 装一遍确认没问题，把发布说明写好，再点 **Publish release**。发布之前外人看不到；觉得不对可以直接删掉草稿重来。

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
| `TAURI_SIGNING_PRIVATE_KEY` | 自动更新用的签名私钥 | **暂时不用配**，等做「应用内自动更新」时再说 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 上面这把私钥的密码 | 同上，暂时不用配 |

几点说明：

- **证书和公证是两件事**：证书（前三项）解决「包是谁签的」，公证（中间三项）解决「Apple 认不认这个包」。只配证书不配公证也能跑，但用户首次打开仍可能被拦。
- 只要 `APPLE_CERTIFICATE` 没配，签名和公证会整组跳过，流水线照样绿。
- Secret 存进去之后**看不到原文**，只能覆盖重填。

---

## 三、手动触发（试跑、补发）

不想真打一个正式 tag，或者想在开发分支上先试一次：

```bash
gh workflow run release.yml --ref <分支名> -f tag=v0.9.0-test
```

- `--ref` 指定用哪个分支的代码。
- `-f tag=` 指定给这次产物挂的 tag 名（会自动创建）。测试就用 `-test` 之类的后缀，跟正式版本区分开。
- 也可以在网页上操作：Actions → 左侧选 `Release` → 右上角 **Run workflow**。
- 试跑完记得把草稿 Release 和测试 tag 删掉，别留在仓库里。

---

## 四、常见失败与处理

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

### 其他

Actions 页面点进失败的那一步，红色报错通常在日志最后二三十行。看不懂就把这段贴出来问。
