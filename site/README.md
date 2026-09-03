# 问集官网

这个目录是官网的全部源码：一个单文件静态页（`index.html`，CSS 内联），不用框架、不用构建。

## 文件

- `index.html` — 页面本体，五段结构：导航 / 首屏 / 三步闭环 / 接进 Claude / 自带 key / 页脚
- `wenji-icon.png`（512）、`favicon.png`（64）、`apple-touch-icon.png`（180）— 都由 1024 源图 `sips -Z` 缩出

## 托管

Cloudflare Pages：

- 构建命令：留空
- 输出目录：`site`

## 待补占位

页面里所有占位都带 `<!-- TODO -->` 注释，搜 `TODO` 就能全部找到：

- 四张截图：首屏 wiki 页面、导入书架、wiki 页面与关系图、输出页与线索面板（改名换图标后再截）
- 下载按钮与 GitHub / 全部版本链接：暂时指向 `github.com/BeverlyShi/reading`，域名与仓库公开后替换
- 联系方式：页脚「联系作者」还是 `#`
- `og.png`：还没做，`<head>` 里的 `og:image` 先注释掉了，图做好放进本目录后把那行注释打开；`og:url` 也要等域名

待补的链接在页面上带虚线下划线，肉眼能认出来是占位。

## 本地预览

```
npx serve site
```

（在仓库根目录跑；或者直接用浏览器打开 `site/index.html` 也行。）
