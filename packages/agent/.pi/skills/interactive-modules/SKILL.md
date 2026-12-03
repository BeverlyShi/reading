---
name: interactive-modules
description: 在 Reading 的页面里做交互模块时用。用户要在页面里加图表、时间线、清单、对比表、步骤流程、小测验、计算器这类能点、能改的组件，或者要改页面里已有的模块时，按这里的格式和规则写，再写进页面（有 read / edit / write 工具的直接改页面文件，否则用 browse_topics、edit_page）。
---

# 写交互模块

模块是页面里一块可以交互的组件，存成页面 markdown 里的一个 reading-module 代码块，在 app 里显示成一块能点、能改的界面。用户能在页面上直接改模块里的文字，勾选、展开这类状态会保存下来。

模块用本 app 内置的 shadcn 组件来搭，写法照 shadcn 的规范：先挑现成组件组合，再补少量布局类名，不自己拼样式。

同目录还有两份文件，写模块时按需读：

- components.md：组件对照表。要展示什么就用哪个组件、每个组件的用法和最小范例，以及能 import 的全部路径。**挑组件前先读它。**
- examples.md：几个完整的成品模块，可以照着改。

## 一、步骤

1. 先读要放模块的那一页（有 read 的直接 read 那个 .md 文件，否则用 browse_topics {"action":"read","title":"评测方法对比"}），想好模块放在哪一段后面。页面还没建的，建页时直接把模块写进正文（write 新文件，或 edit_page 的 create）。
2. 想清楚要展示什么（数量对比、变化趋势、时间顺序、逐项对比……），再读 components.md 第一部分挑组件，照第二部分的范例写。复杂的先想清楚数据，再写界面。
3. 照本文第二、第三部分写好模块代码块。
4. 写入：精确替换，旧文字选模块要跟在后面的那一段，新文字写成「那一段 + 空行 + 模块代码块」。有 edit 的用 edit（oldText / newText），否则用 edit_page 的 edit（old_text / new_text）。
5. 检查不过时，结果会带行列说明哪里不对（语法、import、导出），改好再写一次。用 edit 写的，文件已经写进去了，照着把那一块改掉。
6. 写好后告诉用户：模块在哪一页、能怎么用（比如「点一下就勾上，文字可以直接改」）。写入回执里有提醒（比如有文字没用 EditableText 包、写死了颜色）时，补改一次。

## 二、模块格式

````
```reading-module {"version":1,"title":"时间线","format":"react","layout":"block","width":100}
…源码…
```
````

1. 开头一行是单行 JSON：version 固定 1；title 是模块标题（不超过 120 字）；format 是 "react"（JSX/TSX，推荐）或 "html"；layout 是 "block"（独占一行）、"left" / "right"（靠左 / 靠右，文字环绕）；width 是宽度百分比 25–100。state 和 texts 不写，由 app 在用户操作时填。要调用 app 动作或读写主题数据的模块另加 id 和 permissions，见第三部分「调用 app 动作与主题数据」。
2. 代码块里是源码原样。源码里有连续反引号时，外面的围栏要比它更长。
3. 每次写入都会编译检查（语法、import、导出）：edit_page 不过就退回、不写入；文件工具照样写进去，结果里列出问题，照着改。

## 三、写法规则

### React

1. 用 export default 或 export function Pattern() 导出要显示的组件。辅助组件和函数写在同一段代码里，只有这一个文件。
2. TypeScript 只去掉类型，不做类型检查。
3. 只能 import components.md 第三部分列出的路径，不能装 npm 包。
4. 不用远程网址、CSS import、相对路径 import（./x）、动态 import()，不访问 app 的服务、数据和 Tauri；要和 app 打交道只走下面「调用 app 动作与主题数据」那几个动作。
5. 组件是本 app 的 shadcn / Base UI 版本，和网上常见的 Radix 版写法不同，照抄会出错，以 components.md 为准。最常踩的三处：
   - 触发器要换成别的元素时用 render，不用 asChild：<TooltipTrigger render={<Button variant="ghost" size="sm" />}>说明</TooltipTrigger>。
   - Accordion、ToggleGroup 的 defaultValue 是数组（defaultValue={["a"]}），多选加 multiple，没有 type 属性。
   - Select 的根上要传 items（选项数组）。

### 可编辑文字和保存状态

6. EditableText：<EditableText id="intro-title">默认文字</EditableText>。模块里给读者看的文字默认全部用它包：标题、正文、日期、标签、点开后的说明都算；数据数组里的文字在渲染处包（<EditableText id={`${item.id}-title`}>{item.title}</EditableText>）。只有按钮、图例、坐标轴这类界面控件的文字可以不包。不包的文字用户在页面上改不了，写入回执会提醒。id 在模块内必须稳定唯一（列表用数据里的 id，如 ${item.id}-title，不要用下标或随机值）；children 是默认的纯文字。
7. useModuleState：const [state, setState] = useModuleState({ done: [] })。一个模块一个状态对象，只能放 JSON，不超过 64KB。只有重开后要保留的交互状态才用它（勾选、答题结果）；临时的界面状态用普通 useState。

### 风格

8. 先用组件，再写样式。能用组件的不手搓 div：提示和结论用 Alert，标签和状态用 Badge，分隔用 Separator，逐项对比用 Table，数据用图表。组件先用自带的 variant 和 size；className 只管布局（宽度、间距、对齐），不改组件的颜色和字号。
9. 颜色只用语义类名，跟着 app 主题走：
   - 文字 text-foreground、text-muted-foreground；底色 bg-background、bg-card、bg-muted；边框 border。
   - 强调 bg-primary、text-primary（app 的近黑）。
   - 状态 text-success、text-warning、text-danger，浅底加透明度（bg-success/10）。状态色只表状态，不做装饰。
   - 图表系列 var(--chart-1) 到 var(--chart-5)，写在 ChartConfig 里（见 components.md）。
   - 不写 bg-blue-500、text-emerald-600 这类色板类名，不写 #333、rgb() 这类色号，不写 dark: 前缀。
10. 字号和字重跟 app 一致：标题 text-sm font-semibold（14px），正文 text-[13px]，界面文字 text-xs（12px），辅助信息 text-[11px]，最大 text-base（16px）。字重只用 font-normal 和 font-semibold。对齐排列的数字加 tabular-nums。
11. 间距和尺寸：
    - 排布用 flex 或 grid 配 gap-*，不用 space-x-* / space-y-*。宽高相等写 size-*；单行截断写 truncate；按条件切换类名用 cn()。
    - 图标默认 size-3（12px），13–14px 文字旁用 size-3.5。放在 Button、Alert 这类组件里的图标不写尺寸类，组件自己会管；Button 里的图标加 data-icon="inline-start" 或 data-icon="inline-end"。
    - 圆角只用 rounded-sm、rounded-md、rounded-lg、rounded-xl、rounded-full。
12. Tailwind 类名必须写完整，不能拼接（bg-${tone}/10 不会生效）。要按值切换，就用对象把值映射到完整类名。

### 沙箱

13. 样式只作用于模块自己的 iframe。模块没有外框，上下没有内边距，紧贴上下文的正文，需要的留白自己加（如 py-2）。高度跟着内容走（80–8000px），不要用 100vh。
14. iframe 不能联网：fetch / XHR / WebSocket 都被拦，图片和字体只能用 data: 或 blob: 地址。数据直接写在代码里。

### HTML 格式

15. 写成自包含的文档或片段，可以带 <style> 和内联的普通 <script>；不支持外部脚本、type="module"、内联 on* 事件属性和 javascript: 链接（用 addEventListener）。状态用 window.readingModule.getState() / setState(对象)，监听 "reading:state" 事件。HTML 格式用不了内置组件，能用 React 就用 React。

### 调用 app 动作与主题数据

16. 模块可以请 app 做几件事：打开本主题的页、读写本主题的共享数据、在本主题里新建页面和文件夹、请助手在后台做事。React 用 @/lib/reading-app 的 callApp(动作, 参数)、useTopicData、useModuleContext（完整 API 见 components.md「调用 app」，成品见 examples.md 范例四）；HTML 用 window.readingModule.call(动作, 参数)。
17. 围栏开头的 JSON 里声明：permissions 是这个模块要用的权限数组，只认 "files"、"data"、"assistant"；只要 permissions 不为空就必须写 id（模块编号，小写字母数字和 -，如 "id":"study-plan"，同一页里不重复，权限授权按它记）。例：{"version":1,"title":"学习清单","format":"react","id":"unit-checklist","permissions":["data"]}。没声明的权限一调就被拒，写入回执会提醒缺哪个。
18. 动作表（路径一律相对本主题目录，不能带 ..）：

| 动作 | 权限 | 参数 | 返回 |
|---|---|---|---|
| page.open | 不用 | {path, beside?} | null，打开本主题里的那一页；beside: true 开在旁边一栏（本页不动） |
| data.read | data | {name} | 那份数据（JSON 对象），没有时 null |
| data.write | data | {name, value} | null，整体覆盖写入 |
| data.patch | data | {name, values} | 合并后的整份数据；只改 values 里的顶层键（值为 null 删掉这个键），在盘上最新那份的基础上合并，几个模块同时写不会互相盖掉 |
| files.createFolder | files | {path, reuse?} | {path}，已存在就报错；reuse: true 时直接用已有的那个（返回带 existed: true） |
| files.createPage | files | {path, markdown, unique?} | {path}，没写 .md 自动补，已存在（页面名全库唯一）就报错；unique: true 时名字被占就在后面加「 2」「 3」，返回实际的 path；markdown 里可以带模块代码块，写坏了拒绝 |
| assistant.run | assistant | {task, input, writeTo:{data, key}, result?, skill?} | 立刻返回 {taskId}；结果写进共享数据 writeTo.data 的 writeTo.key，值是 {status:"running"\|"done"\|"failed", result?, error?}。result 是结果格式（quiz / notes-prompts / grade，不写就是任意 JSON），助手交回时按它校验。skill 点名一个技能让后台助手照着做（目前只有学习计划组件用的 unit-assessment） |
| assistant.chat | assistant | {text, skill?, context?:{label, data}, bind?:{data, key, kind}} | 新开一段助手对话并发出 text（skill 是技能 id，会换成技能词）；context.data 跟着发给助手，气泡上只显示「附带：label」；bind 时助手用 submit_result 交回的结果写进共享数据 bind.data 的 bind.key（kind：quiz / notes-prompts / grade / json），值是 {status, result?, session}。返回 {session}；助手正在回答时报错 |
| assistant.open | assistant | {session} | null，打开助手面板回到那段对话（session 取自 assistant.chat 的返回或共享数据里的 session） |

19. 共享数据：存在 <主题>/.data/<name>.json，name 小写字母数字和 -；值必须是 JSON 对象，不超过 256KB，每次整体写入；同一主题里所有用到它的模块（跨页面）都会实时看到更新。你自己也可以用 read / write 直接读写这个文件来初始化或调整数据，模块会跟着变。
20. 第一次用某类权限时 app 会问用户「允许 / 不允许」。模块要能体面地失败：页面不在主题里、用户不允许、参数不对时调用会 reject，错误信息是给人看的短句，接住它显示在模块里（不要白屏）；useModuleContext().topic 为 null 时直接显示「这一页不在主题里」之类的提示。

## 四、改已有模块

1. 用 read 读页面文件时，模块就是完整的 reading-module 代码块（开头一行 JSON 里还有 app 存的 state、texts）；用 edit 只替换代码块里要改的源码，开头那行 JSON 里的 state / texts 原样留着，用户改过的文字和保存的状态才不会丢。改了 EditableText 的 id 或状态结构时，把 JSON 里对应的 texts / state 去掉。
2. 用 browse_topics 读页面时，每个模块是一行占位 [reading-module m1: 标题 (react, code omitted)]；再传 module: "m1" 读完整源码、状态和文字。只改这个模块用 edit_page：{"action":"edit","title":"评测方法对比","module":"m1","code":"…"}，也可以只改 module_title / module_format / layout / width；改了 EditableText 的 id 或状态结构时传 reset_texts / reset_state。改页面别处文字时占位行原样留着，删掉占位行就是删掉这个模块。
3. 用户点了模块上的「让助手改」（消息是「把这页里的「某某」模块改成：……」）时：先照上面改好这一块，再把新样式存进「我的组件」（见下一条）。改完告诉用户：页面上已经换成新的，模块库「我的」里也能再插入。
4. 存组件（有 write 工具才做；没有就跳过）：组件是 wiki 根目录下 .reading/components/<id>.md 这个文件，全文只有一个 reading-module 代码块。
   - 开头一行 JSON：version 1；title 写组件名（看得出新样式，如「横向时间线」，不超过 120 字）；format 和源码照模块；texts 可以带；不写 state、layout、width；component 写 {"id":"<id>","version":<版本>,"base":"时间线 v1"}。
   - 新组件：id 自己起，只用字母、数字、_ 和 -（如 timeline-horizontal），先 ls .reading/components 看有没有重名，version 填 1。base 填原模块 JSON 里 component 对应的组件名加版本，原模块没有 component 就不写 base。
   - 给已有组件存新版本：先 read 那个文件，id 不变，version 加 1，整篇用 write 覆盖。
5. 用户要新做一个组件（「帮我做一个新组件」）时，写好后同样存起来；用户没指定页面就不用写进页面。

## 五、不做什么

1. 不拿模块代替普通正文：用文字、列表、表格就能说清楚的，直接写正文。只有两三个数字，写进句子里，不画图。
2. 不在模块里联网取数，数据直接写进代码。
3. 不为好看加颜色、阴影、渐变；一个模块里只突出一处。
4. 一次只改一个模块。
