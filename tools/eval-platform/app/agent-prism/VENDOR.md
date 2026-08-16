# agent-prism vendor 说明

本目录下的 `components/` 全部拷贝自开源项目 AgentPrism，非本仓库原创。

- 来源仓库：https://github.com/evilmartians/agent-prism
- 拷贝路径：`packages/ui/src/components/`
- commit：`dd8b685d7b092f526569df6370f2cb8b7949d0bb`
- 拷贝日期：2026-08-16
- 许可：MIT（见下方原始声明）

AgentPrism 的 UI 层是 shadcn 式「拷贝源码」分发（`@evilmartians/agent-prism-ui` 是 private
包，不发 npm），所以只能 vendor。配套的 `@evilmartians/agent-prism-data` /
`@evilmartians/agent-prism-types` 走 npm 依赖，见根 `package.json`。

## 为什么钉在 dd8b685 而不是 main

上游 main（当时 HEAD 是 `53a9078`）的 UI 已经用上「trace 运行错误态」那批新 API
（`collectRunErrorEntries` / `spanHasErrorSurface` / `errorCountLabel` 等），但 npm 上最新的
`agent-prism-data` 还停在 `0.0.9`，里面没有这些导出——照 main 拷会直接编不过。`dd8b685` 是这
批改动（`40fae63`）落地前的最后一个 commit，与 npm 0.0.9 对得上。等上游发新版 data 包，再把
vendor 目录整体升到 main、把错误态组件一起拿过来。

同理，`react-resizable-panels` 钉在 `^3.0.6`（上游声明的版本）：4.x 改了导出名，`PanelGroup`
/ `PanelResizeHandle` 都没了。

## 本地改动

上游按 Tailwind 3 编写，本仓库是 Tailwind 4；且本仓库 tsconfig 开了 `strict` /
`noUnusedLocals` / `noUnusedParameters`。凡有改动的文件，文件头都留了注释标注改动点。
汇总：

- `components/Badge.tsx`：`flex-shrink-0` → `shrink-0`（TW4 已移除前者）
- `index.ts`：本仓库自建的导出面，未拷贝上游 `packages/ui/src/index.ts`（上游那份带一堆
  `?raw` 源码导出，只服务于它自己的 storybook）
- 未拷贝上游 `packages/ui/src/theming/`（主题令牌生成脚本 + ThemePalette 演示组件，用不上）；
  组件真正依赖的令牌名单 `components/theme/index.ts` 已拷贝

主题色变量（`--agentprism-*`）定义在 `components/theme/theme.css`，由 `../index.css` 以
Tailwind 4 的 `@theme` 语法映射成 `--color-agentprism-*` 供工具类使用。

## 原始 LICENSE

```
The MIT License (MIT)

Copyright 2025 Evil Martians, Yuri Mikhin <urasergeevich@gmail.com>, Ivan Eltsov <ivan.eltsov@evilmartians.com>, Gleb Stroganov <strongeron@evilmartians.com>, Kirill Yakovenko <kyakovenko@evilmartians.com>

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
