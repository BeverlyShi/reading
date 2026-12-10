# 设计规范（Design Spec）

> 版本 v2.2 ｜ 2026-12-08（图标：线宽跟着字走，10–12px 1px、14px 起 1.25px；底座也只从图标表取；颜色与状态、对齐、命名规则）
> 版本 v2.1 ｜ 2026-11-04（图标：线宽固定 1.5px、语义图标表、同义图标合并、实心规则、10px 禁用单）
> 版本 v2 ｜ 2026-10-28（设计规范 v2：灰阶、字号、行高、圆角、阴影收成具名 token，守门测试扩到图标与颜色）
>
> 本文件只写**规则**，是落地代码时的单一事实源。各页面当时怎么落地的（尺寸、间距、交互细节）见 `design-patterns.md`。
> **写任何 UI、改任何颜色 / 字号 / 圆角前必读本文件；违反本规范的写法视为 bug。** token 都定义在 `src/App.css`。
> App 只有浅色，没有深色模式；新 token 只写一套值。

## 0. 三条总原则

1. **内容为主，界面退后**：界面骨架只用中性灰，颜色留给内容和状态。新元素默认中性色，确有含义才上彩色。
2. **品牌色是近黑 `oklch(0.205 0 0)`**：按钮、强调、选中一律近黑（`primary`）。唯一的彩色例外是**正文链接蓝** `--link`，只给能点走的东西。
3. **桌面工具的信息密度**：界面字号 10–16px、4px 网格、圆角克制。**每个值都有名字**：写不出名字的值就是规范外的值。

## 1. 颜色

### 1.1 中性色（界面骨架）

只用语义 token，**禁止** `gray-*` / `neutral-*` 等调色板类、写死的色号，以及 `/60 /70 /80` 这种透明度拼出来的灰。

| 角色 | 类 | 值 | 用在哪 |
|---|---|---|---|
| 文字 1 | `text-foreground` | oklch(0.145) | 标题、正文 |
| 文字 2 | `text-fg-2` | oklch(0.371) | 次要正文、说明段落、未选中的导航 |
| 文字 3 | `text-muted-foreground` | oklch(0.556) | 摘要、标签、表头、按钮里的灰字 |
| 文字 4 | `text-fg-4` | oklch(0.708) | 来源 · 时间等元信息、占位符 |
| 文字 5 | `text-fg-5` | oklch(0.87) | 分隔符「/」「·」、禁用态 |
| 页面面 | `bg-background` / `bg-card` / `bg-popover` | 白 | 页面、卡片、弹层 |
| 侧栏面 | `bg-sidebar` | oklch(0.985) | 侧栏、表头、弹窗底栏 |
| 悬停面 | `bg-hover` | oklch(0.98) | 行悬停、很浅的区块底 |
| 选中面 | `bg-muted` / `bg-sidebar-accent` | oklch(0.97) | 选中、chip、输入框底 |
| 线 | `border-border` | oklch(0.922) | 卡片描边、分区线 |
| 细线 | `border-border-soft` | oklch(0.95) | 列表行之间 |

蒙层上的半透明（黑底浮条里的 `text-white/80`、弹层外圈 `ring-foreground/10`、遮罩 `bg-black/20`）不算界面灰，可以用。

### 1.2 语义色

| Token | 值 | 用途 |
|---|---|---|
| `--primary` | oklch(0.205) | 主按钮、选中、强调、未读点（近黑小圆点，不是蓝） |
| `--link` | `#3457D5` | 正文里能点走的东西：页面 / 书 / 网址链接、出处角标（`bg-link/10`）、引用选取光环。悬空链接仍灰 |
| `--review` 一套 | `#7FA3EC` 等 | **只给** AI 改动批注（新增字底色、删除划线、批注卡） |
| `--success` | `#0E9F6E` | 成功、已完成、正常 |
| `--warning` | `#C88A0A` | 进行中、提醒、待审查；页内查找高亮 |
| `--destructive` | `#D53457` | 错误、失败、危险操作（原 `--danger` 别名已删） |
| `--unread` | `#D53457` | 「今天有新内容」的红点（侧栏、来源筛选），与 destructive 同值、语义分开 |
| `--ring` | oklch(0.708) | 聚焦描边，中性灰 |

- 功能色只以「彩点 + 灰字」出现：状态 chip 的圆点上色，文字用 `text-muted-foreground`。禁止彩色文字 + 彩色圆点双重发声。
- 功能色不做动作按钮。危险操作用 `variant="destructive"`（淡底红字），不用实心红。
- 同屏重复出现的 CTA 用安静款 `bg-primary/10 text-primary`，一屏只留一个实心主按钮。
- 浅底一律用主值的 10%~15%（`bg-destructive/10`）。
- 图表色 `--chart-1`～`--chart-5` 只在交互模块的图表里用，是 shadcn neutral 灰阶；突出某一项用 `--primary`。

### 1.3 内容类型色

只出现在类型图标、类型色块（12% 淡底 `bg-type-*/12 text-type-*`）、聊天回答的网页引用角标。禁止用于按钮或大面积底色。

| Token | 值 | 类型 |
|---|---|---|
| `--type-epub` | `#6879A6` | EPUB、摘录 |
| `--type-pdf` | `#C87A42` | PDF |
| `--type-article` | `#7E6FE3` | 网页文章、概念 |
| `--type-video` | `#2E9E96` | 视频 / 播客、实体 |
| `--type-topic` | `#B0568A` | 主题（学习主题页）。2026-10-28 从暖金改来，避免与「进行中 / 待审查」同色 |

wiki 页面的类型点与色块统一从 `wikiVisuals.ts` 的 `TYPE_META` 取。

### 1.4 例外的材质色

下列地方允许写死色值，已在守门测试的文件名单里登记原因：助手悬浮球的橙绿渐变（助手的身份标记）、划词浮条与阅读器工具条的毛玻璃、自动生成的书封配色、EPUB iframe 内的主题色、shadcn 图表的 recharts 覆盖、交互模块示例代码。新增例外要在名单里写原因。

## 2. 字体排印

### 2.1 字体族

`@theme` 里定义，全 app 引用，不在别处另写字体栈：

| Token | 类 | 用在哪 |
|---|---|---|
| `--font-sans` | `font-sans`（body 默认） | 一切界面。苹方 → 冬青黑 → 微软雅黑 → Segoe UI |
| `--font-mono` | `font-mono` | 代码、密钥、配对码。表格里的数字不用等宽，用 `tabular-nums` |
| `--font-serif` | `font-serif` | 只给内容：速递报头、摘录块、转写正文。界面里不用 |

启动页（`index.html`）和交互模块 iframe 读不到 app 的 CSS，各自照抄同一串 sans 字体栈。阅读器正文字体由用户自选，不受本规范约束。

### 2.2 字号与行高（界面最大 16px）

字号只用下面六个具名类，**不写 `text-[Npx]`**。每档自带行高，界面一律 1.5。

| 字号 | 类 | 行高 | 用途 |
|---|---|---|---|
| 16 | `text-base` | 1.4 | 文章 / 资料 / 文档页的大标题、页头面包屑（每页至多一个） |
| 14 | `text-sm` | 1.5 | 区块 / 弹窗 / 面板标题、wiki 正文 |
| 13 | `text-ui` | 1.5 | 列表条目标题、侧栏一级项、界面正文 |
| 12 | `text-xs` | 1.5 | 界面文字默认：按钮、筛选、菜单项、表格单元、输入框、摘要 |
| 11 | `text-meta` | 1.5 | 只给元信息：来源 / 时间 / 已收录、表头、分组小标题、表单小标签 |
| 10 | `text-tiny` | 1.2 | 只给角标、头像首字母 |

- 行高另有两档：标题多行时加 `leading-tight`（1.3）；说明段落、长文本加 `leading-prose`（1.7）。固定高度的单行控件可用 `leading-none`。不写 `leading-[数字]`。
- 小标题（设置分区、分组名）用 11px 灰字，不用大写字母加宽字距。
- **内容排版例外**（不收敛，写 `design-token-exception` 注释）：页头页面名 22 / 600（`DocCard.DOC_H1`，整页最大的字）；wiki 正文标题 H1 18 / H2 16 / H3 14、字重 600（`App.css` 的 `.wiki-headings`），正文 14 / 1.7；阅读器正文（用户可调）；代码块。
- 自定义字号要在 `src/lib/utils.ts` 的 tailwind-merge 配置里登记，否则 `cn()` 会把它当颜色和别的颜色类互相顶掉。

### 2.3 字重 2 档与数字

- 只两档：`font-normal`（400）给一切非标题；`font-semibold`（600）只给标题（文章标题、面包屑当前页、区块 / 弹窗 / 面板标题、列表条目标题）。
- 禁止 `font-medium`、`font-bold` 及更重 / 更轻、`font-[数字]`。
- 选中态只靠底色 / 深色字，不加粗。
- 对齐排列的数字一律 `tabular-nums`。

## 3. 图标

只用 lucide 一套。页面和 `components/ui` 底座都只从语义图标表 `src/components/ui/icons.ts` 取图标，不直接 import `lucide-react`。
方案与选型对比（为什么不换 Phosphor / Hugeicons / Tabler 等）见 2026-12-08 的图标方案页。

### 3.1 线宽：跟着旁边文字的笔画走

图标的线和旁边文字的笔画一样粗，图标才不比字抢眼。13px 常规字笔画约 1px：

| 图标尺寸 | 屏幕线宽 |
|---|---|
| 10、12 | 1px |
| 14、16 及以上 | 1.25px |

lucide 按 24 网格画、线宽 2 会跟着尺寸缩放（10px 只剩 0.83px）。`App.css` 的 `svg.lucide` 规则（base 层）用
`vector-effect: non-scaling-stroke` 按屏幕像素算线宽：默认 1px，`size-3.5` / `size-4` 及以上（或 `size={14}` 以上）1.25px。
底座里靠父元素 `[&>svg]:size-3.5` 定尺寸的地方，同处加 `[&>svg]:stroke-[1.25]`。
代码里不传 `strokeWidth`，也不传 `absoluteStrokeWidth`。
（v2.1 曾统一成 1.5px：12px 图标相当于 24 网格里 3 单位的线，比旁边的字粗，2026-12-08 改。）

### 3.2 尺寸

图标跟着旁边的字走，**`components/ui` 之外每个图标都要写尺寸**：

| 尺寸 | 类 | 配什么字 / 用在哪 |
|---|---|---|
| 10 | `size-2.5` | 11px 字旁：元信息行、表头排序箭头、下拉 ⌄ |
| 12 | `size-3` | **默认**，12–13px 字旁：按钮、筛选、菜单、行内操作 |
| 14 | `size-3.5` | 侧栏一级项、区块标题、28px 图标按钮 |
| 16 | `size-4` | 空状态提示、附件卡片 |

- shadcn 底座的兜底尺寸与上表一致：按钮 / 菜单 / 下拉 / 命令面板 / 输入框组 12，侧栏一级 14，徽标 10，附件 16。
- 只有图标的按钮 3 种外框：20（`size="icon-xs"`，图标 12，行内小钮）；24（`icon-sm`，图标 12，列表行悬停操作、⋯）；28（`icon`，图标 14，页头 / 工具条）。
- **10px 只给简单图形**（箭头、⌄、×、勾、点、锁这类）。线条多的图标缩到 10px 会糊，最小 12：
  Settings、SlidersHorizontal、Sparkles、Brain、Waypoints、Blocks、Boxes、Images、AudioLines（单子在 `icons.ts` 的 `NO_TINY_ICONS`）。

### 3.3 一个含义一个图标

`icons.ts` 按含义分组，每行注明含义。要表达的含义表里已有，就用表里那个；新含义先在表里加一行再用。
已合并掉、不再使用的同义图标：

| 含义 | 只用 | 不用 |
|---|---|---|
| 编辑、改名 | `Pencil` | PencilLine、Edit 系列 |
| 链接、网址 | `Link2` | Link |
| 新建页面 | `FilePlus` | FilePlus2 |
| 显示 / 阅读设置 | `SlidersHorizontal` | Settings2（应用设置仍用 `Settings`） |
| AI | `Sparkles` | Sparkle |
| 警告、出错 | `TriangleAlert` | AlertTriangle、CircleAlert |
| 确认、完成 | `Check` | CircleCheck、CheckCircle2（「全部已读」用 `CheckCheck`） |
| 代码、看源码 | `Code` | Code2 |
| 加载中 | `LoaderCircle` | Loader2 |
| 更多 | `Ellipsis` | MoreHorizontal |
| 表格 | `Table` | Table2 |
| 日期 | `CalendarDays` | Calendar |
| 出错（提示条） | `TriangleAlert` | OctagonX |

`SquarePen` 专指「新对话」，不当编辑用。
AI 有两个入口图标，分工固定：彩色光球 `AiCompanionIcon` 代表助手本身（打开 / 问助手）；`Sparkles` 是「让 AI 做这件事」的动作按钮。

命名：表里导出 lucide 原名（`X`、`Check`），不用 lucide 的 `XIcon`、`CheckIcon` 别名。和别的名字撞的三个统一带 Icon 后缀导出：
`BookIcon`、`ImageIcon`、`TableIcon`，页面里不再各自 `as`。

### 3.4 实心与线框

默认线框。实心只用在两处：开关的「开」态（`Pin` 已固定），媒体播放控件（`Play` 播放、`Square` 停止）。实心写 `fill-current` 或 `fill="currentColor"`。
「选中 / 当前」不换实心，跟文字一起变色、靠底色表示。不手画方块、圆点来代替图标。

### 3.4b 颜色与状态

- 默认继承文字色（`currentColor`），与同一行的字同色；次要用 `text-muted-foreground`，元信息行 `text-fg-4`；不用透明度灰。
- 图标按钮悬停：muted → foreground，同时出 `bg-muted` 底；不改线宽、不换实心。
- 禁用跟着控件的禁用样式走；危险色只在菜单项和确认按钮上用，列表里的垃圾桶平时是灰的；类型色只给内容类型图标（§1.3）。

### 3.4c 与文字对齐

- 图标和文字间距 4–6px，容器 `items-center`；多行文字旁的图标对第一行居中。
- 图标外框始终正方形，不拉伸、不裁切。

### 3.5 自绘 SVG 与其他

- 自绘的图标类 SVG（状态圈、导入进度环）线宽按 §3.1 同一档（12px 用 1，14px 用 1.25），圆头圆角；图形（地图连线、区域）1–1.5。都写 `design-token-exception` 注释。封面、头像、插图不受此约束。
- 不用 emoji 或 Unicode 字符当图标。
- 用户模块沙箱（`reactModuleSandbox`）和内置组件源码里的 lucide 给用户模块用，不走这张表。

## 4. 控件与间距

- 控件高度四档：20（徽标、行内小钮）/ 24（小按钮、筛选、浮条按钮、侧栏子项）/ **28（默认：按钮、搜索框、输入框、侧栏一级，弹窗里也一样）** / 32（面板主输入框）。不用 36 及以上的按钮。
- 4px 网格（Tailwind 默认刻度，含 0.5 半档），不写 `gap-[7px]` 类任意值。图标与文字 4–6px；同组元素 8px；卡片内区块 10–12px；卡片之间 16px；卡片内边距 14–16px；面板 / 页面内边距 20–24px。
- 弹窗：圆角 `rounded-xl`、标题 `text-sm font-semibold`、按钮默认尺寸、按钮间距 8。

## 5. 圆角（七档）

基准 `--radius: 10px`。只用下面七档，**不写 `rounded-[Npx]`**（`min()` / `calc()` / `var()` / `inherit` 表达式放行；1–2px 的小方块标记放行）。注意：裸 `rounded` 读的是 `--radius`，等于 10px，不要当小圆角用。

| 档 | 值 | 用在哪 |
|---|---|---|
| `rounded-xs` | 4 | 行内代码、复选框、抓手、文字高亮 |
| `rounded-sm` | 6 | 侧栏行、20–24px 小按钮 |
| `rounded-md` | 8 | 按钮、输入框、下拉项 |
| `rounded-lg` | 10 | 菜单、小卡片、浮动提示 |
| `rounded-xl` | 14 | 卡片、弹窗、面板、浮条 |
| `rounded-2xl` | 16 | 大容器、对话气泡 |
| `rounded-full` | — | chip、胶囊、圆点、头像 |

## 6. 阴影与层级

| 层 | 类 | 值 | 用在哪 |
|---|---|---|---|
| 0 | — | 只用边框 | 大多数界面 |
| 1 | `shadow-card` | `0 1px 2px rgba(0,0,0,.04)` | 静止卡片、选中的树节点 |
| 2 | `shadow-raise` | `0 4px 12px rgba(0,0,0,.08)` | 悬停浮起、拖拽、地图指引签 |
| 3 | `shadow-float` | `0 12px 32px rgba(0,0,0,.14)` | 浮条、选择器、拖动中的标签、调整大小的提示 |
| 4 | `shadow-panel` | `0 18px 50px rgba(30,41,80,.18)` | 助手面板 |

shadcn 底座里的 `shadow-sm / md / lg` 保留。不写 `shadow-[…]` 任意值和 `shadow-2xl`。

## 7. 动效

单一真源：CSS 变量 `--motion-*` / `--ease-*`（`App.css` 的 `:root`）与 `src/lib/motion.ts` 的 `MOTION`、`EASE_*`，两边数字一致；新代码不再手写时长和曲线。

- 时长三档（进场）：150ms 微反馈（变色、淡入淡出、按下、标签）/ 300ms 展开出现（面板、浮条）/ 450ms 入场揭晓（文件夹翻盖、地图揭晓）；超 600ms 需单独讨论。shadcn 底座弹层的 100ms 保留。
- 退场比进场快，约 2/3：微反馈 100ms、面板 200ms。**有进场就要有退场**：自写的浮层、面板、卡片关时用 `usePresence` 保持挂载播完再卸（base-ui 底座本来就这样）。
- 弹簧：`springEasing(SPRING.*)`（`lib/motion.ts`）把弹簧算成 WAAPI 的 `linear()` 缓动，不引 motion/react 也有 motion.dev 的手感。`snappy` 给选中底块 / 指示条（微过冲），`settle` 给页面进场小位移（不过冲）。
- 缓动三条：标准 `--ease-out` `cubic-bezier(.22,1,.36,1)`（进场、FLIP 位移）；退场 `--ease-in` `cubic-bezier(.4,0,1,1)`；回弹「盖章」`--ease-stamp` `cubic-bezier(.34,1.56,.64,1)`，只用于一次性确认时刻。
- 性能红线：只动 `opacity` / `transform` / `background-position`。宽高、上下左右、margin / padding、`grid-template-*`、`clip-path` 都不做过渡（lint `local/no-layout-transition` 拦）；尺寸变化一步到位，用 FLIP（`flipFrom` / `useFlipList`）补位移。虚拟列表不用 Motion 的 `AnimatePresence mode="popLayout"`；不用 View Transitions；不做两个页面的交叉淡化。
- 可访问性红线：系统开了「减少动态效果」时，位移、缩放、FLIP 全部跳过，只留 ≤100ms 的透明度（`.motion-*` 类与 `motionMs()` 已内置）；循环动画停在静止帧。
- 不动的：空状态与内容互换、首次启动与窗口恢复、数据刷新后的数字、预览标签换内容。

### 7.2 动效工具类

配 `usePresence(open, 退场毫秒)` 给的 `data-state="open|closed"` 用：

| 类 | 进 / 退 | 用在哪 |
|---|---|---|
| `motion-pop` | 150 / 100，scale .98 + 淡，原点由 `origin-*` 定 | 小浮层、浮条、卡片 |
| `motion-fade` | 150 / 100，只淡 | 子面板、提示 |
| `motion-drop` | 150 / 100，translateY -4px | 从上落下的面板（目录、笔记） |
| `motion-rise` | 300 / 200，translateY 8px | 底部批量选择条 |
| `motion-enter` | 150，只有进场 | 加载后结果出现；页面切换例外：主区从 0.4 透明度、偏 6px 用弹簧（`SPRING.settle`）浮到位，侧栏一级项间按上下方向，见 App `usePageEnterFade` |
- 节奏：呼吸 1.8s / 流光 4s。助手「正在思考」的流光字是唯一允许的渐变文字。

### 7.1 加载（2026-10-22，照原型「加载遮罩」方案 A）

- **启动页**：`index.html` 里的 `#boot-splash`，React 挂载前就画好（窗口 `backgroundColor` 同为白，`ready-to-show` 第一帧就是它）：
  白底居中，40px `bg-muted` 圆角 10 的图标块（lucide `BookOpen` 造型）+ 13px / 600 应用名，下面三个 5px 灰点轮流呼吸（1.2s，相位差 .15s）+ 12px 灰字「正在打开知识库…」。
  文案按界面语言换（`public/boot-splash.js`，打包后 CSP 不许内联脚本）。`BootSplash` 等根目录读过、书库读完、该根索引建好（失败也算）后淡出 320ms 并删掉节点，最多等 8 秒。
- **区域加载**：一律用 `LoadingVeil`（`components/LoadingVeil.tsx`），盖在正在加载的那块区域上（父元素 `relative`）：
  `bg-background/60` + `backdrop-blur-[8px]`，中间三个呼吸点 + 12px 灰字（默认「正在加载…」，各处可传自己的文案）。只盖加载的那块，侧栏不盖。
  加载 200ms 内不出白层（只留读屏文字），过了才 180ms 淡入；收起 180ms 淡出。`prefers-reduced-motion` 下点静止、不淡入淡出。
  已接入：PDF / 文章 / 纯文本 / YouTube 播放器、主题页正文、旧版输出页、转写时间块、速递文档、wiki 文档卡与侧栏速览、订阅列表首次加载（原骨架条）。
- **不用遮罩的**：按钮里、行内、气泡里的小加载（导入、订阅、翻译、改名、助手「正在思考…」）保持小转圈 / 闪字；EPUB 打开时的封面遮罩（`CoverLoading`）与知识库地图左上角的进度浮条照旧。


## 8. 守门测试

`tests/designTokens.test.ts` 扫 `src/**/*.{ts,tsx,css}`（排除 `__tests__`），命中即失败，报 文件:行:命中内容：

1. 字号写 `text-[Npx]`，或用了 `text-lg` 及以上；CSS `font-size` 不在 10 / 11 / 12 / 13 / 14 / 16。
2. 字重不是 400 / 600。
3. 传了 `strokeWidth`。
4. `components/ui` 之外的图标没写尺寸，或尺寸不在 10 / 12 / 14 / 16（尺寸由变量传入的放行）；`NO_TINY_ICONS` 上的图标用了 10px。
5. ts / tsx 里写死 `#hex` / `rgb()` / `rgba()` 色值。
6. 用了 Tailwind 调色板类（`red-500` 之类）。
7. 用了透明度灰：`text-foreground/数字`、`text-muted-foreground/数字`、`border-border/数字`、`bg-muted/数字`。
8. 圆角任意值 `rounded-[Npx]`，以及裸 `rounded`（它等于 10px，写明档位）。
9. 直接 import `lucide-react`（图标表、用户模块沙箱、内置组件源码、测试文件除外；底座也算）。
10. 图标表 `icons.ts` 里出现了 §3.3 已合并掉的同义图标。

例外：命中行或上一行写 `design-token-exception: 原因`；或进测试里的文件级名单（写明放行哪些规则、为什么，尽量少）。
守门测试只拦「档外」；「档内但用错地方」（比如面板标题用了 16）拦不住，新界面写完要对照 §2–§4 自查。

## 9. 界面语言（i18n）

界面文案中英双语（i18next + react-i18next），需求见 `docs/需求-中英双语界面-PRD-20261010.md`。

- **文案放哪**：`src/i18n/locales/<zh|en>/<namespace>.json`，一个功能区一个文件（`common` 放通用词与 `app.name`，
  另有 `sidebar` / `settings` / `time`……）。新 namespace 要在 `src/i18n/resources.ts` 两种语言各登记一次。
  资源静态打包、同步初始化，没有懒加载。
- **怎么写**：组件里 `const { t } = useTranslation('sidebar')`（跨 namespace 写 `t('common:save')`）；非组件代码
  `import i18n from '@/i18n'` 后 `i18n.t(...)`。带变量的句子用插值 `{{name}}`，不拼接字符串（中英语序不同）；
  数量用 i18next 复数（英文 `_one` / `_other`，中文只写 `_other`）；日期走 `Intl.DateTimeFormat`，参考
  `src/services/feed/formatTime.ts`。键以中文资源为类型源（`src/i18n/i18next.d.ts`），写错键 tsc 直接报错。
- **英文措辞**：核心产品词按 `docs/i18n-术语表.md`；导航项、页面标题 Title Case，按钮与菜单 Sentence case。
- **切换**：侧栏「设置」上方的语言按钮调 `setUiLanguage`；App 按语言给界面整棵套 `key`，切换即重挂（App 自身的
  导航栈与全局监听不动）。所以组件不必为语言变化单独订阅，`useMemo` 里算的文案、非 hook 的格式化函数也会换新。
- **默认语言与持久化**：启动语言同步决定——本机缓存（localStorage `ui_language`）→ 本机存储里已有别的键（老安装）按中文
  → 系统语言（`zh*` 中文，其余英文）；之后读 settings 表 `ui_language`（`getUiLanguage` / `saveUiLanguage`）。
  表里还没有时（第一次碰到语言设置）就地定下并写入：老安装（`hasExistingLibrary`：库里已有书或主题）定中文——语言功能
  上线前他们一直用中文，系统是英文也不该升级后突然变英文；新安装定为系统语言。之后只随用户手动切换改变。
- **发布开关**：`src/i18n/index.ts` 的 `I18N_RELEASED`。为 false 时只有开发版（`import.meta.env.DEV`）能切，发布版固定
  中文、不出切换按钮；批 3 全部翻完后已改为 true（正式开放）。
- **守门测试**：
  - `tests/i18nHardcoded.test.ts`（扫描口径在 `tests/i18nScan.ts`）：src 下去掉注释后仍有中文即失败，报 文件:行:内容。
    跳过 `__tests__`、`src/i18n/locales`、`src/data`、`src/services/prompts`（给 LLM 的提示词不是界面）。
    确属合理的中文（匹配中文标点的正则、分词停用词等）在命中行或上一行写 `i18n-exception: 原因`。
  - 待迁移名单 `tests/i18n-pending.json` 只减不增：名单外的文件不许有写死中文；名单里的文件翻完必须删掉（否则失败）；
    文件删了 / 改名了名单跟着改。重新生成整份名单的命令写在 `tests/i18nScan.ts` 文件头。
  - `tests/i18nLocales.test.ts`：中英每个 namespace 的键集合一致（复数后缀归一后比较），英文里不许有中文（语言名「中文」除外）。
- **测试环境**：`src/test-setup.ts` 把语言固定成中文（jsdom 的 `navigator.language` 是 en-US）；要测英文的用例自己
  `changeLanguage('en')`，收尾自动切回。
- **主进程侧文案**：`packages/core/src/uiLang.ts` 存一个全局开关（默认中文）。前端 `src/i18n/index.ts` 在每次
  `languageChanged`（启动定下语言、手动切换、读 settings 表后切换）时 `invoke('set_ui_language', { lang })`，
  不在桌面壳里跳过、失败只 `console.warn`。主进程返回给前端显示的报错 / 提示一律写
  `tr('中文', 'English')`：按 `isUiEn()` 二选一。（换壳前 Rust 侧是 `ui_lang.rs` 的 `tr!` 宏，口径相同。）
  - 不翻（保留中文并在行尾写 `// i18n-exception: 原因`）：写进文件 / 数据库 / git 历史的字符串（wiki 的 git 提交信息、
    `SEED_CLAUDE` 规范文件正文——英文界面下新建的 wiki 写英文版 `SEED_CLAUDE_EN`，由 `wiki_seed` 的 `lang` 参数选择，只在缺失时补写，已有的不动）、返回给 MCP 客户端的结果（`toolDispatch.ts`）、给 LLM 的提示词、
    匹配中文内容的规则（如 `packages/core/src/fts` 的「本段出自《」前缀、知乎抓取脚本里的风控文案正则）。
  - 日志（`console.log` / `console.error`）、只进日志不上屏的错误直接写英文，不走 `tr()`。
  - 前端不按主进程报错的文字分支；以后真要分支，用稳定的英文前缀码（如 `transcribe.ts` 的 `[AUTH]`），别匹配译文。

