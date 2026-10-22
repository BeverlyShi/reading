---
name: interactive-modules
description: 在 Reading 的页面里做交互模块时用。用户要在总结、概念、实体页里加时间线、清单、对比表、小测验、流程图、计算器这类能点、能改的组件，或者要改页面里已有的模块时，按这里的格式和规则写，再用 edit_page 写入。用到 browse_topics、edit_page 两个工具。
---

# 写交互模块

模块是页面里一块可以交互的组件，存成页面 markdown 里的一个 reading-module 代码块，在 app 里显示成一块能点、能改的界面。用户能在页面上直接改模块里的文字，勾选、展开这类状态会保存下来。

## 一、步骤

1. 先读要放模块的那一页：browse_topics {"action":"read","title":"评测方法对比"}，想好模块放在哪一段后面。页面还没建的，用 edit_page 的 create 建页时直接把模块写进 body。
2. 照第二、第三部分写好模块代码块，可以对照第四部分的范例。复杂的先想清楚数据，再写界面。
3. 写入：用 edit_page 的 edit 精确替换。old_text 选模块要跟在后面的那一段，new_text 写成「那一段 + 空行 + 模块代码块」。
4. 被退回时，返回会带行列说明哪里不对（语法、import、导出），改好再写一次。
5. 写好后告诉用户：模块在哪一页、能怎么用（比如「点一下就勾上，文字可以直接改」）。写入回执里有提醒（比如有文字没用 EditableText 包）时，补改一次。

## 二、模块格式

````
```reading-module {"version":1,"title":"时间线","format":"react","layout":"block","width":100}
…源码…
```
````

1. 开头一行是单行 JSON：version 固定 1；title 是模块标题（不超过 120 字）；format 是 "react"（JSX/TSX，推荐）或 "html"；layout 是 "block"（独占一行）、"left" / "right"（靠左 / 靠右，文字环绕）；width 是宽度百分比 25–100。state 和 texts 不写，由 app 在用户操作时填。
2. 代码块里是源码原样。源码里有连续反引号时，外面的围栏要比它更长。
3. 每次写入前都会编译检查（语法、import、导出），不过就退回，不会写入。

## 三、写法规则

### React

1. 用 export default 或 export function Pattern() 导出要显示的组件。辅助组件和函数写在同一段代码里，只有这一个文件。
2. TypeScript 只去掉类型，不做类型检查。
3. 只能 import 这些，不能装 npm 包：
   - react：useState / useEffect / useMemo 等
   - lucide-react：图标，如 Check、Circle、ChevronRight
   - @/lib/utils：cn() 合并类名
   - @/lib/module-state：useModuleState，见下
   - @/components/ui/editable-text：EditableText，见下
   - @/components/reui/timeline：Timeline、TimelineItem、TimelineHeader、TimelineDate、TimelineTitle、TimelineIndicator、TimelineSeparator、TimelineContent
   - recharts：图表，BarChart、LineChart、AreaChart、PieChart、RadarChart、RadialBarChart、ScatterChart、ComposedChart 及 Bar、Line、Area、Pie、Radar、XAxis、YAxis、CartesianGrid、PolarGrid、Cell 等
   - @/components/ui/chart：ChartContainer、ChartTooltip、ChartTooltipContent、ChartLegend、ChartLegendContent，类型 ChartConfig（配色与图例文字）
   - @/components/ui/table：Table、TableHeader、TableBody、TableFooter、TableRow、TableHead、TableCell、TableCaption
   - @/components/ui/button：Button（variant: default / outline / secondary / ghost / destructive / link；size: sm / default / lg / icon）
   - @/components/ui/card：Card、CardHeader、CardTitle、CardDescription、CardContent、CardFooter
   - @/components/ui/badge：Badge
   - @/components/ui/tabs：Tabs、TabsList、TabsTrigger、TabsContent
   - @/components/ui/accordion：Accordion、AccordionItem、AccordionTrigger、AccordionContent
   - @/components/ui/toggle：Toggle
   - @/components/ui/toggle-group：ToggleGroup、ToggleGroupItem
   - @/components/ui/alert：Alert、AlertTitle、AlertDescription、AlertAction
   - @/components/reui/stepper：Stepper、StepperNav、StepperItem、StepperTrigger、StepperIndicator、StepperSeparator、StepperTitle、StepperDescription、StepperPanel、StepperContent
   - @/components/ui/progress：Progress（value 0–100）
   - @/components/ui/collapsible：Collapsible、CollapsibleTrigger、CollapsibleContent
   - @/components/ui/tooltip：Tooltip、TooltipTrigger、TooltipContent、TooltipProvider
   - 其余库：react-dom、react-dom/client、react/jsx-runtime、sonner、class-variance-authority、clsx、tailwind-merge
   - 其余组件：@/components/ui/input、@/components/ui/dialog、@/components/ui/alert-dialog、@/components/ui/select、@/components/ui/popover、@/components/ui/scroll-area、@/components/ui/separator、@/components/ui/dropdown-menu、@/components/ui/context-menu、@/components/ui/sheet、@/components/ui/breadcrumb、@/components/ui/attachment、@/components/ui/command、@/components/ui/sonner
4. 不用远程网址、CSS import、相对路径 import（./x）、动态 import()，不访问 app 的服务、数据和 Tauri。
5. UI 组件是本 app 的 shadcn / Base UI 版本，网上基于 Radix 的写法不一定能用；缺的组件自己在代码里写。

### 可编辑文字和保存状态

6. EditableText：<EditableText id="intro-title">默认文字</EditableText>。模块里给读者看的文字默认全部用它包：标题、正文、日期、标签、点开后的说明都算；数据数组里的文字在渲染处包（<EditableText id={`${item.id}-title`}>{item.title}</EditableText>）。只有按钮、图例这类界面控件的文字可以不包。不包的文字用户在页面上改不了，写入回执会提醒。id 在模块内必须稳定唯一（列表用数据里的 id，如 ${item.id}-title，不要用下标或随机值）；children 是默认的纯文字。
7. useModuleState：const [state, setState] = useModuleState({ done: [] })。一个模块一个状态对象，只能放 JSON，不超过 64KB。只有重开后要保留的交互状态才用它（勾选、答题结果）；临时的界面状态用普通 useState。

### 样式和沙箱

8. Tailwind 类名必须写完整（bg-emerald-500），不能拼接（bg-${color}-500 不会生效），按值映射到完整类名。可以用 app 的浅色主题类名：bg-muted、text-muted-foreground、text-primary、border。
9. 样式只作用于模块自己的 iframe。模块没有外框，上下没有内边距，紧贴上下文的正文，需要的留白自己加（如 py-2）。高度跟着内容走（80–1200px），不要用 100vh。
10. iframe 不能联网：fetch / XHR / WebSocket 都被拦，图片和字体只能用 data: 或 blob: 地址。数据直接写在代码里。

### HTML 格式

11. 写成自包含的文档或片段，可以带 <style> 和内联的普通 <script>；不支持外部脚本、type="module"、内联 on* 事件属性和 javascript: 链接（用 addEventListener）。状态用 window.readingModule.getState() / setState(对象)，监听 "reading:state" 事件。

## 四、范例

### 范例一：文字能直接改的时间线

```tsx
import {
  Timeline, TimelineContent, TimelineDate, TimelineHeader,
  TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle,
} from "@/components/reui/timeline"
import { EditableText } from "@/components/ui/editable-text"

const STEPS = [
  { id: "init", date: "2024-03", title: "Project initialized", text: "Repository and first architecture set up." },
  { id: "beta", date: "2024-04", title: "Beta release", text: "Shipped to early testers for feedback." },
  { id: "launch", date: "2024-06", title: "Official launch", text: "Live for all users." },
]

export function Pattern() {
  return (
    <Timeline id="project-timeline" defaultValue={2} className="w-full max-w-md py-2">
      {STEPS.map((step, index) => (
        <TimelineItem key={step.id} step={index + 1}>
          <TimelineHeader>
            <TimelineDate><EditableText id={`${step.id}-date`}>{step.date}</EditableText></TimelineDate>
            <TimelineTitle><EditableText id={`${step.id}-title`}>{step.title}</EditableText></TimelineTitle>
          </TimelineHeader>
          <TimelineIndicator />
          <TimelineSeparator />
          <TimelineContent><EditableText id={`${step.id}-text`}>{step.text}</EditableText></TimelineContent>
        </TimelineItem>
      ))}
    </Timeline>
  )
}
```

### 范例二：勾选状态会保存的清单

```tsx
import { CheckCircle2, Circle } from "lucide-react"
import { useModuleState } from "@/lib/module-state"

const ITEMS = [
  { id: "read", text: "Read the source" },
  { id: "notes", text: "Write three key points" },
  { id: "explain", text: "Explain it to someone" },
]

export default function Checklist() {
  const [state, setState] = useModuleState({ done: [] as string[] })
  const toggle = (id: string) => setState(prev => ({
    ...prev,
    done: prev.done.includes(id) ? prev.done.filter(x => x !== id) : [...prev.done, id],
  }))
  return (
    <div className="space-y-1 py-2">
      {ITEMS.map(item => {
        const done = state.done.includes(item.id)
        return (
          <button key={item.id} type="button" onClick={() => toggle(item.id)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted">
            {done ? <CheckCircle2 className="size-4 text-primary" /> : <Circle className="size-4 text-muted-foreground" />}
            <span className={done ? "text-muted-foreground line-through" : ""}>{item.text}</span>
          </button>
        )
      })}
    </div>
  )
}
```

## 五、改已有模块

1. browse_topics 的 read 读页面时，每个模块是一行占位 [reading-module m1: 标题 (react, code omitted)]；再传 module: "m1" 读它的完整源码、保存的状态和文字。
2. 只改这个模块用 edit_page：{"action":"edit","title":"评测方法对比","module":"m1","code":"…"}。也可以只改 module_title / module_format / layout / width，页面其余文字不动。
3. 用户在模块里改过的文字和保存的状态默认保留；改了 EditableText 的 id 或状态结构时，传 reset_texts / reset_state 清空。
4. 改页面别处文字时，占位行原样留着；删掉占位行就是删掉这个模块。

## 六、不做什么

1. 不拿模块代替普通正文：用文字、列表、表格就能说清楚的，直接写正文。
2. 不在模块里联网取数，数据直接写进代码。
3. 一次只改一个模块。
