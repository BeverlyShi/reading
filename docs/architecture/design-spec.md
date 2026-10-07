# 设计规范（Design Spec）

> 最后核实：2026-09-13（主题书架合并：主题首页 / 资料列表 / 主题工作区 / 订阅四屏按已验收 demo 落地，资料库文件夹卡退役）· 更早核实 2026-09-08（主题自定义 React/HTML 模块、文字编辑与环绕排版；主题文档右侧目录；主题详情灰阶分区与官方基础组件；保留顶部主导航样式例外） ｜ 版本：v1.1 ｜ 状态：功能色/类型色已定稿；品牌色统一（primary→钴蓝）已拍板未落地；深色模式逐屏走查暂缓；W 角标类型色用法已批准（BEV-329 PR2）
>
> 完整可视化版本（含色卡/活样例）见 Claude Artifact「深度阅读 App · 设计规范」。本文件是落地代码时的单一事实源。
> **写任何 UI、改任何颜色/字号/圆角前必读本文件；违反本规范的写法视为 bug。**

## 0. 三条总原则

1. **内容为主，界面退后**：界面骨架只用中性灰（语义变量），颜色留给内容和状态。新元素默认中性色，确有含义才上彩色。
2. **一个品牌色：钴蓝 `#3457D5`**：强调、选中、链接、AI 相关一律钴蓝。近黑 primary 已退役——`--primary` 即品牌钴蓝。
3. **桌面工具的信息密度**：字号偏小（主力 11–14px）、4px 网格、圆角克制。

## 1. 色彩

### 1.1 中性色（界面骨架）

一律用语义变量类（`bg-background` / `bg-card` / `bg-muted` / `text-foreground` / `text-muted-foreground` / `border-border` 等，定义在 `src/App.css`）。**禁止直接写灰色色号或 `gray-*`/`neutral-*` 类。**

### 1.2 品牌强调色

| Token | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--brand` 钴蓝 | `#3457D5` | `#6F8BFF` | 品牌色正式变量（Tailwind 类 `bg-brand`/`text-brand`）：CTA、导航选中、强调。画布 `--canvas-accent` 同源同值 |
| accent-strong | `#2743B5` | `#9DB0FF` | 强调态标题文字 |
| accent-tint | `#EEF1FD` | `#141C33` | 强调淡底 |
| 锚点靛蓝 `--anchor` | oklch(0.55 0.2 277) | oklch(0.72 0.16 277) | **仅限**追问边、锚点 chip |

### 1.3 功能色（状态语义，全 App 通用）

CSS 变量定义在 `src/App.css`（`:root` 浅色 / `.dark` 深色），经 `@theme inline` 映射为 Tailwind 类（`text-success`、`bg-warning` 等）。

| Token | 浅色 | 深色 | 语义 | 替换自 |
|---|---|---|---|---|
| `--success` | `#0E9F6E` | `#3DD6A0` | 成功、已完成 | emerald-* |
| `--warning` | `#C88A0A` | `#E5B454` | 进行中、提醒、待处理 | amber-* |
| `--danger` | `#D53457` | `#F5758F` | 错误、失败、危险操作 | red-*；`--destructive` 同步改此值 |
| `--progress` | `#3457D5` | `#6F8BFF` | 解析/转写/AI 处理进度 | teal-*（进度语义那部分） |

用法：文字/圆点/进度条直接用主值；浅底用 `10%~15%` 半透明（如 `bg-danger/10`）。功能色只表状态，不做装饰。

### 1.4 内容类型色（格式识别）

比功能色低半档饱和度的「灰调」，**只出现在三处**：① 类型图标、② 缩略图占位底（12% 半透明）、③ 聊天回答的 W 网页引用角标（淡底 12%）；禁止用于按钮或大面积底色。

| Token | 浅色 | 深色 | 类型 | 替换自 |
|---|---|---|---|---|
| `--type-epub` | `#6879A6` | `#8FA0C9` | EPUB 书籍 | slate-500 |
| `--type-pdf` | `#C87A42` | `#E0A175` | PDF | orange-* |
| `--type-article` | `#7E6FE3` | `#A89DF2` | 网页文章 | violet-* |
| `--type-video` | `#2E9E96` | `#5FC5BD` | 视频/播客 | teal-*（类型语义那部分） |

### 1.5 颜色预算（一屏的用色纪律）

颜色多从来不是色板问题，而是「出场资格」问题。每一屏内：

- **品牌色主角只有一个**：CTA / 导航选中态用 `--brand`。同屏重复出现的 CTA（如每个主题组的「深入研究」）用安静款 `bg-brand/10 text-brand`，不用实心填充。
- **功能色只以「彩点 + 灰字」出现**：状态 chip 的圆点带语义色，文字一律 `text-muted-foreground`。禁止彩色文字 + 彩色圆点双重发声。进度百分比数字同样灰字，只有进度条本身上色。
- **功能色禁止用于动作按钮**：按钮不是状态（「深入研究」曾是绿色实心按钮 = 违规范例）。唯一例外：危险操作可用 `--danger` 描边幽灵按钮。
- **类型色只在类型图标和缩略图底**上出现。
- **激励暖金是专属领地**：火焰/连读点/目标环等「打卡激励」元素保留暖金（`--warning` 同族），但暖金不得出现在导航、按钮、普通状态上。
- 顶部主导航按已确认的 ReUI `c-tabs-7` line 示例，选中项使用中性 `text-foreground` 与同色下划线；数量徽标保留品牌淡底。此处是导航选中统一钴蓝规则的局部例外。

### 1.6 AI 极光渐变

`#5E5CE6 → #0A84FF → #5AC8FA → #BF5AF2`。只在「AI 正在思考/生成/分类」等待态使用，静止界面禁止渐变；必须带 `prefers-reduced-motion` 降级。

### 1.7 画布专用色板

`--canvas-*` 全套变量（18 个）定义在 `src/App.css`，画布内一切颜色必须取自它们，禁止混用全局灰或裸色号。

布局模板的皮肤跑在独立的沙箱 iframe 里，继承不到应用的 `:root`，所以宿主把这套变量的当前值
读出来注进皮肤文档（`ConversationCanvas/canvasTokens.ts` 的 `CANVAS_TOKEN_NAMES` 就是这份白名单）——
模板代码里同样只准写 `var(--canvas-*)`，不写裸色号，深色模式才跟得上。区域与槽位的宿主外观也照此办理：
**模板区域**用 1px 虚线 `--canvas-bd` + `color-mix(--canvas-node 45%)` 的浅底（是「一块地」而不是一张卡）；
**空槽位**用 1.5px 虚线 `--canvas-bd`，hover / **拖动落点高亮**统一换成实线 `--canvas-accent`
+ `--canvas-accent-soft` 底（落点还额外套一圈 2px accent 描边）。危险动作（删区域 / 删槽位）沿用全局
`--destructive`，是画布内唯一允许的非 `--canvas-*` 颜色。

## 2. 字体排印

字体家族：界面 = 系统字体（默认无衬线）；token/数据/代码 = 系统等宽；阅读器正文 = 用户自选，不受本规范约束。

### 2.1 字号 7 档（只允许这 7 档）

| 档位 | 字号 | 写法 | 用途 |
|---|---|---|---|
| micro | 10px | `text-[10px]` | 角标、chip 内文字 |
| caption | 11px | `text-[11px]` | 标签、辅助说明、时间戳 |
| footnote | 12px | `text-xs` | 列表元信息、次要正文 |
| body-s | 13px | `text-[13px]` | UI 主力正文（macOS 控件标准） |
| body | 14px | `text-sm` | 对话正文、面板正文 |
| title | 16px | `text-base` | 卡片/面板标题 |
| page-title | 20px | `text-xl` | 页面大标题（每页至多一个） |

**禁止**半像素字号（12.5/11.5/10.5/9.5px）与 9px；存量按就近取整收敛（12.5→12 或 13，11.5→11，10.5→10，9.5/9→10）。

### 2.2 字重与数字

- 四档：400 正文 / 500 标签按钮 / 600 标题强调 / 700 页面大标题。禁止 `font-[650]` 等中间值（存量收敛为 600）。
- 对齐排列的数字一律 `tabular-nums`。
- 行高：正文 1.6–1.7，标题 1.3–1.4。

## 3. 圆角（6 档封顶）

基准 `--radius: 10px`。只允许 `rounded-sm(6) / md(8) / lg(10) / xl(14) / 2xl(16) / full`，**禁止任意值圆角**。

| 组件 | 档位 |
|---|---|
| chip、胶囊、圆点、头像 | full |
| 小按钮、输入框、下拉项 | md |
| 普通按钮、菜单、小卡片 | lg |
| 卡片、弹层、面板 | xl |
| 大容器、对话气泡 | 2xl |

存量任意值收敛：9/10→lg，5→sm，8→md，12/14→xl，16→2xl。

## 4. 间距

4px 网格（Tailwind 默认刻度，含 0.5 半档），禁止 `gap-[7px]` 类任意值。图标与文字 4–6px；同组元素 8px；卡片内区块 10–12px；卡片之间 16px；卡片内边距 14–16px；面板/页面内边距 20–24px。

## 5. 阴影与层级

四层：0 平面（只用边框）/ 1 `shadow-sm` 静止卡片 / 2 `shadow-md` 悬停浮起、拖拽 / 3 `shadow-lg~xl` 弹层菜单对话框。画布内例外：写作卡片静止用 `--canvas-shadow`，编辑态叠 `--canvas-shadow-lg` + 1px `--canvas-accent` 描边。

## 6. 动效

- 时长三档：150ms 微反馈 / 300ms 展开出现 / 450–550ms 入场揭晓；超 600ms 需单独讨论。
- 缓动两条：标准 `cubic-bezier(.22,1,.36,1)`；回弹「盖章」`cubic-bezier(.34,1.56,.64,1)`（仅一次性确认时刻）。
- 性能红线：只动 `opacity` / `transform` / `background-position`。
- 可访问性红线：循环动画必须带 `prefers-reduced-motion` 降级。
- 节奏：呼吸 1.8s / 流光 4s。

## 7. 待办与状态

- ✅ 功能色/类型色 v1.1 定稿（PR #420）
- ✅ 品牌色统一收官：`--primary` 与 `--ring` 切换为品牌钴蓝（浅 #3457D5 / 深 #6F8BFF，深色 primary 前景配深字）；全库 `text-primary`/`bg-primary` 等 90+ 处随变量自动生效
- ✅ 3 处 violet 标签（「已钉住」「手动管理」「新」）归入品牌钴蓝淡色用法（`text-brand` + `bg-brand/10~12`）
- ✅ 字号/圆角/字重存量漂移全量收敛（映射见 §2.1 / §3；例外保留：`rounded-[min(...)]` 动态表达式、`rounded-[inherit]`。原「画布岛屿领地 `rounded-[24px]`」的例外已随老画布退役消失，2026-08-23；画布现在的圆角是写作卡片 14px / 组件方块 10px / 模板区域 20px / 槽位框 14px，写在 `ConversationCanvas/canvas.css` 里）
- ⏸ 深色模式逐屏走查（暂缓；但新变量的深色值必须同步写入 `.dark`，防止现状退化）

## 主题详情页（2026-09-08）

> 历史口径：左栏宽度、资料文件夹结构与文档卡片尺寸已被下文「主题工作区」取代，冲突处以下文为准。

- 左侧资料使用 `bg-muted`，中央文档和右侧关系区使用 `bg-card` / `bg-background`；保持语义颜色，不新增全局调色板。资料文件夹只用一层展开结构，Attachment sm 的边界弱化为 `border-border/50`，长标题最多两行。
- 中央一张官方 Card 包住完整文档，轻圆角、`ring-border/40`、无阴影；标题与正文共用内边距，不逐段卡片化。右栏用淡分隔线和间距划分。来源预览栏及顶层导航延续原行为。
- 主题目录通过面包屑右侧的 shadcn Button 开关，展开为正文旁的实际占宽列，宽度 140–220px；正文与目录整体最大宽 1000px，收起后文档最大宽 800px。目录为简洁文字列表，层级缩进，当前章节以 primary 文字和左侧短线标记；长目录使用 ScrollArea，保持页面内布局。
- 新增基础组件采用 shadcn base-nova 的 Base UI 版本；Attachment 和 Card 源码的 `cn` 导入适配现有 `@/lib/utils`，Button 与全局样式不覆盖，无新增依赖。
- 文档 `/` 插入面板采用 shadcn base-nova Command（cmdk）：正文继续承接输入和方向键，Tiptap 提供候选与插入位置；面板展示分组、当前选中项、空结果和快捷键提示，鼠标悬停与键盘共用选中状态。
- 交互模块作为 Tiptap 原子块嵌入正文，容器使用语义边框与背景，支持百分比宽度、独占一行及左右文字环绕；浮动作用于 React NodeView 外层。正文容器不超过 520px 时转为全宽整行。模块内容在独立 iframe 中渲染；React 格式内置浅色语义 token 并按源码生成 Tailwind 样式，HTML 格式使用作者样式。`/` 菜单「自定义模块」在块内提供代码输入与「显示」/「编辑代码」切换。React 显示态增加「编辑文字」/「完成文字编辑」，虚线标示可输入文案；当前 Timeline 的日期、标题、描述自动接入，其他模块通过 EditableText 接入，文字模式暂停作者点击交互。

## 主题书架合并各屏（2026-09-13）

视觉唯一标准是用户已验收的 demo（`.design/topic-merge-demo/`，不入库）。demo 色值映射到语义 token：
`#fff`→`bg-background`/`bg-card`、`#171717`→`text-foreground`、`#f5f5f5`→`bg-muted`、`#737373`→`text-muted-foreground`、
`#e5e5e5`→`border-border`、`#fafafa`→`bg-sidebar`、`#efefef`→`bg-sidebar-accent`、`#3457D5`→`primary`。状态点用 `STATUS_DOT`，
类型色块 `bg-type-*/12 text-type-*`，红点沿用 `bg-red-500`。通用小件：`.icon-btn` = 28px、无边框、`text-muted-foreground`，
悬停 `bg-muted` 字变深；`.btn.sm.ghost` = 高 28、12px 字、`rounded-md`、无边框，悬停出浅底；chip = 高 22、`rounded-full bg-muted`、11px。

### 侧栏

- 左侧常驻 `AppSidebar`，展开态底色 `bg-sidebar`，选中行 `bg-sidebar-accent`；顶部留 38px 拖拽带给 macOS 红绿灯，
  折叠态窄栏宽于 shadcn 默认 3rem（覆盖 `--sidebar-width-icon`）。固定主题行悬停出 ×（圆角 `rounded-sm`，demo 为 4px，取就近档）。

### 主题首页

- 2026-10-06 起（工作台首页拆出）主题首页只放主题：页头「工作台 › 主题」面包屑（验收后去掉了「主题」大标题，只留 sr-only 的 h1），资料托盘已删（资料走侧栏「资料」直达列表），
  审查提示条搬到工作台首页。托盘那套「灰托盘套白卡」的样式由工作台首页的「最近」沿用，见下。
- 标题行：左面包屑（12px 灰字），右搜索框（宽 220、高 32）/「显示」/「地图」/ 新建主题，行最小高 36、垂直居中。
  「显示」「地图」同款细边框按钮（高 32、`rounded-lg`，激活 `bg-muted`）；「显示」面板宽 300，布局大块按钮当前项品牌色描边 + `bg-primary/6`，
  分组 / 排序是 `bg-muted` 小分段控件（照 .design/topic-status-groups/PlanC）。文件夹卡栅格 `repeat(auto-fill, minmax(172px, 1fr))`，
  文件夹区域按 Rare UI 几何宽高比 321 / 322（约与卡宽等高），标题最多两行，副标题 = 状态点 · 相对时间 ·（已固定）图钉。
- **局部视觉例外（文件夹卡）**：采用 Rare UI 文件夹（Folder）的几何与动效，浅色白版——白色底板、磨砂翻盖
  （`rgb(245 245 245 / 70%)` + `backdrop-filter: blur(6px)`）、描边 `#d4d4d4`、三张错位纸：封面纸露第一份资料（有封面显示封面，
  否则类型色 12% 混卡片底色 + 标题），中间纸是第二份资料的类型色淡底 + 横线，最后一张横线纸；翻盖上不写任何数量（验收时去掉了原先左下角的「N 份资料 · M 篇文档」）。
  悬停或键盘聚焦时翻盖 `rotateX(-45deg)`、纸张扇形散开，450ms 标准缓动；`prefers-reduced-motion` 下保持静止造型。
  写在 `components/topics/TopicFolderVisual.tsx` + `topic-folder-visual.css`，许可（MIT）见同目录 `RARE-UI-LICENSE.txt`；不改全局 token。
  「⋯」淡入与新卡 / 改状态后的一闪高亮在 `components/topics/topicHome.css`。
- 状态分组条（2026-10-07 起，`TopicStatusBand`）：横跨内容区、高 40、圆角 10、底色状态色 10%（`STATUS_TINT`），外层 `bg-background` 吸顶；
  左整块按钮 = 箭头（展开朝下、收起朝右）+ `StatusRing`（14px）+ 14px 粗体状态名，右侧「+」平时隐藏、悬停 / 聚焦显示；不显示组内数量。
- 列表布局表格：`rounded-xl border`，三列 `minmax(0,1fr) 180px 150px`，表头 42 高 `bg-muted` 12.5px 灰字吸顶，行高 48、悬停 `bg-muted/50`；
  分组行同状态色浅底。最近编辑沿用 `formatRelativeEdited`。
- 看板布局（2026-10-07，`TopicsBoard`，照 PlanC `isBoard`）：列间距 14；展开的列 `flex: 1 1 0`、`bg-muted`、圆角 14、内边距 6 / 8，
  列头高 44 = 整块收起按钮（向下箭头 + `StatusRing` + 15px 粗体状态名）+ 悬停出现的「+」；收起的列是宽 52 的同色竖条，
  向右箭头 + 状态圈 + 竖排状态名（`writing-mode: vertical-rl`、字距 3px）。卡片白底、1px 浅边框、圆角 10、内边距 12×14，悬停边框加深 + 轻阴影；
  标题 14px 粗体最多两行（已固定带图钉），底行 12px 灰字：左资料类型色块（`FormatTile sm`，按格式去重最多 3 个）、右最近编辑。
  拖动中卡片透明度 .35，可放的列内描边 2px 品牌色 + 品牌色 5% 浅底；空列 1.5px 虚线框（圆角 10、高 72）「拖到这里」。不报数。
- 旧分组横幅 `rounded-xl border-primary/14 bg-primary/8`，13px 字。地图视图容器 `rounded-xl border`，高 `calc(100vh - 180px)`、至少 540px。

### 工作台首页（2026-10-06）

视觉标准是原型 `.design/workbench-home/project/`（`Main` / `LinkTopic` / `Empty` 画板，不入库），色值照上面的映射换成语义 token。

- 版式：顶部 28px 拖拽带；内容区最宽 1040 居中、`px-8`；标题「工作台」20px / 700，不带副标题与计数（验收时去掉）。下面依次是审查提示条与两栏：左「待办」右「最近」，`flex-wrap` 按 3 : 2 分（最小 460 / 300），窄了上下堆叠，栏间距 32。
- 审查提示条：沿用 `ReviewBanner`（有未审查改动的页面才出现），`border-warning/30 bg-warning/10`，可展开列出页面链接。
  它自带 12px 下边距，有它时两栏往上收，间距与没有时一致。
- 待办卡：`rounded-[14px] border bg-card`，阴影 `0 1px 2px rgba(0,0,0,.04)`。
  - 顶部输入行高 44、左侧「+」，聚焦时整行 `bg-sidebar`；有字时右侧出 11px「回车」提示。空列表时占位改「比如：研究 AI 生物医药」，
    下面两行说明文案（照 Empty 画板）。
  - 未完成行最小高 44，`px-3.5`，行间 `border-border/50` 细线，悬停 `bg-black/[0.025]`。复选框 16px、`rounded-[5px]`、
    1.5px `border-foreground/25` 描边，悬停描边变品牌色。文字 13px 单行省略。
  - 已关联：行尾主题标签 chip（高 24、`rounded-full bg-muted`、11px 灰字，最宽 260）= `STATUS_DOT` 状态点 + 状态名 + 「·」+
    主题名（`text-foreground`）+ chevron，悬停 `bg-sidebar-accent`；链接解析不到主题时换成灰色「主题已删除」，不可点。
  - 未关联：悬停 / 行内键盘聚焦 / 无悬停能力设备上才出现「开始研究」**安静款**（`bg-primary/10 text-primary`，高 28、12px / 500，
    每行都有一个，按 1.5 颜色预算不用实心）+ 28px「⋯」。已关联的行同样悬停出「⋯」。菜单开着时这组按钮常显。
  - 「⋯」菜单宽 196（`TopicActionsMenu` 的 `MENU_ITEM`）：未关联 = 开始研究（新建主题）/ 关联到已有主题… / 删除（destructive）；
    已关联 = 解除关联 / 删除。
  - 「待办」栏标题旁不报未完成数。底部「已完成」折叠按钮（不带数字）12px 灰字带 chevron；已完成行高 40：实心灰勾（`bg-muted-foreground/70`，白勾，点了取消完成）+
    删除线灰字 + 右侧 11px「随主题完成 · 10月2日」/「手动完成 · 9月30日」。
  - 没选 wiki 目录：卡里给「先选择 wiki 目录」说明 + 安静款「选择 wiki 目录」；读失败：错误文案 + ghost「重试」，不给输入行。
- 关联已有主题弹层：shadcn `Command`（与主题页正文 `/` 菜单同一套），放在宽 440 的 Dialog 里；顶部 40 高搜索行，候选按 研究中 / 待研究 /
  阶段完成 分组（11px 灰字组名），行高 32 = 6px 状态点 + 标题（命中段加粗）+ 选中时 11px「↵ 关联」，底部快捷键提示行。
- 最近：灰托盘 `rounded-2xl bg-muted border-border/70 p-1.5` 套白卡 `rounded-lg bg-background p-1`；一行 = 28px 类型色块（`rounded-lg`）+
  13px 标题 + 11px 灰字副标题，悬停 `bg-black/[0.035]`。色块颜色**不照原型**，统一取 app 的类型色：wiki 页取
  `TYPE_META[type].tile`（主题 = warning，与类型色点同源；主题页 = 品牌色淡底；概念 = article 紫；实体 = video 青；内容总结 / 摘录 = epub），
  资料取格式色（`topicVisuals.formatTileClass`）。
- toast：一律走 sonner（深色底），删除、关联、解除关联、开始研究、随主题自动打勾都带「撤销」。

### 资料列表

- 工具行最小高 60（`px-6 pt-4 pb-3`）：面包屑、「未归类 | 全部」分段（`.seg`：高 32、`bg-muted` 底、选中白底轻阴影；不带数量）、搜索、
  格式 / 主题筛选 ghost 下拉（只在全部，放在排序左侧）、排序、导入。
- 行：勾选框 + 类型色块 + 标题（未读蓝点）与「来源 · 格式」+「所在主题」chip（最多 2 个 + `+N`）+ 日期；悬停出 阅读 / 放进主题 / ⋯。
- 选中浮条：底部居中 `rounded-xl border bg-background`，阴影 `0 12px 32px rgba(0,0,0,.14)`，出现动画 300ms，`motion-reduce` 下关闭。

### 主题工作区

- 左栏宽 296、`bg-muted`、右边框，收起为 46px 窄条；树节点、组标题、「也在：」chip 照 demo `.grp .node .kids .also`。分栏之间是细分隔线。
- 头部状态胶囊高 26，下拉宽 196；目录开关在状态胶囊左侧。
- 文档卡片（`DocCard`）：外层白底，留白 24 / 28 / 110；卡片最大宽 760 居中、`rounded-xl`（14）、1px 描边、内边距 28 / 36 / 40；
  标题 20px / 700，元信息 chip 行。原文信息条 `rounded-lg bg-muted`。
- **共享页横幅**：只读态 `border-black/[0.06] bg-muted/70`；编辑态走功能色 warning 的暖色警示（`border-warning/35 bg-warning/10`，
  文字取 warning 与黑色混合），正文加 1.5px 虚线 `outline-warning/55` 外框。这是「功能色只以彩点 + 灰字出现」的局部例外：
  编辑共享页是需要警示的状态，不是装饰。

### 订阅

- 订阅页没有自己的中间栏：文件夹与源挂在全局侧栏「订阅」下（子项样式同 `SUB_ITEM`，未看用 `RED_DOT`），
  末尾「发现更多源」进**发现页**（面包屑「订阅 / 发现」，内容区最大宽 1000）。
- 发现页：页头「添加来源」+「OPML ⌄」；标签行 =「✓ 已订阅 · N」+ 竖分隔线 + 7 个目录分类（`分类 · 已订阅/总数`），默认第一个分类。
  分类视图是卡片网格（`repeat(auto-fill,minmax(280px,1fr))`、`gap-3`；卡片 `rounded-xl border bg-card`、内边距 14，头像 + 标题/两行说明 +
  右侧 `outline`「+ 订阅」或 `secondary`「✓ 已订阅」，后者点开取消订阅确认）。「已订阅」视图是表格：源（第二行小字为目录分类名或
  「自行添加」）/ 文件夹 / 拉取频率 / 最近拉取 / 启用 / ⋯，列宽由表头与行共用常量钉死。
- 列表是通栏：标题行（当前源名 / 全部条目 + 刷新、全部标记已看两枚 ghost 按钮）下面一道线，条目平铺；行悬停加很淡的底色
  （demo 行不可点，这里可点开正文）。
- 未看条目在行左 24px 留白正中亮蓝点，样式同资料列表的未读蓝点（`size-1.5 rounded-full bg-primary`），与标题首行垂直对齐；
  绝对定位不占位，看过之后标题不跳，标题颜色与字重不随状态变。
- 「收录 ⌄」分裂按钮：两段 `h-7` 相连（`.split`），分两种样式（`CollectSplitButton` 的 `variant`）：
  - 列表行用**安静款**（`quiet`）：两段都是 `bg-primary/10 text-primary`、悬停 `bg-primary/15`，中间 `border-primary/20` 分隔。
    每行都有一个，按 1.5 颜色预算不用实心。未收录的行**平时隐藏**（`opacity-0` 留占位、点不中，点击落到行上开正文），
    悬停这一行、行内有键盘焦点、⌄ 菜单开着、正在收录、无悬停能力的设备（`hover:none`）时显示。
  - 正文面板用**实心主按钮**（`solid`）：实心 primary、中间 30% 白分隔，一屏只有一个。
- 「✓ 已收录到 X」12px `text-muted-foreground`，主题名 `text-foreground font-medium`，可点开整屏阅读；列表行里常驻，不随悬停显隐。
