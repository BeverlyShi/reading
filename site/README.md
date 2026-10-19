# 深读官网

这个目录是官网的全部源码：一个单文件静态页（`index.html`，CSS 内联），不用框架、不用构建。

## 文件

- `index.html` — 页面本体，五段结构：导航 / 首屏 / 三步闭环 / 接进 Claude / 自带 key / 页脚
- `media/promo.mp4` + `media/promo-poster.jpg` — 中文首页首屏的宣传片（28 秒，静音自动循环）与封面；源工程在仓库 `promo/`（不进 git），网页版由成片转码：1080p、H.264、faststart
- `wenji-icon.png`（512）、`favicon.png`（64）、`apple-touch-icon.png`（180）— 都由 1024 源图 `sips -Z` 缩出

## 托管

Cloudflare Pages：

- 构建命令：留空
- 输出目录：`site`

## 待补占位

页面里所有占位都带 `<!-- TODO -->` 注释，搜 `TODO` 就能全部找到：

- 三张截图：导入书架、wiki 页面与关系图、输出页与线索面板（改名换图标后再截）；中文首页首屏已换成宣传片，英文页首屏仍是截图占位（宣传片是中文字幕）
- 下载按钮与 GitHub / 全部版本链接：暂时指向 `github.com/BeverlyShi/reading`，域名与仓库公开后替换
- 联系方式：页脚「联系作者」还是 `#`
- `og.png`：还没做，`<head>` 里的 `og:image` 先注释掉了，图做好放进本目录后把那行注释打开；`og:url` 也要等域名

待补的链接在页面上带虚线下划线，肉眼能认出来是占位。

## 本地预览

```
npx serve site
```

（在仓库根目录跑；或者直接用浏览器打开 `site/index.html` 也行。）
