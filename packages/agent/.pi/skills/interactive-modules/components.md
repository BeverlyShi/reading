# 组件对照表

写模块前先在第一部分按「要展示什么」挑组件，再到第二部分看它的用法和最小范例。范例都能直接写入，改数据和文字就能用。

## 一、按要展示的内容选

| 要展示的内容 | 用什么 | import |
| --- | --- | --- |
| 数量对比（各方法得分、各年份数据） | 柱状图 | recharts + @/components/ui/chart |
| 变化趋势（随时间涨跌） | 折线图 / 面积图 | recharts + @/components/ui/chart |
| 占比构成（各部分占多少） | 饼图 / 环形图 | recharts + @/components/ui/chart |
| 多维度比较（几个方案各项能力） | 雷达图 | recharts + @/components/ui/chart |
| 结构化对比（几样东西逐项比） | 表格 | @/components/ui/table |
| 分步流程（第一步、第二步……） | 步骤条 | @/components/reui/stepper |
| 分组切换（同一主题的几个视角） | 标签页 / 切换组 | @/components/ui/tabs、@/components/ui/toggle-group |
| 结论与提示（重点、注意事项） | 提示框 | @/components/ui/alert |
| 展开细节（先看要点，点开看详情） | 折叠面板 | @/components/ui/accordion |
| 时间顺序（发展历程、事件脉络） | 时间线 | @/components/reui/timeline |
| 关键数字（一两个核心指标） | 卡片 + 徽标 | @/components/ui/card、@/components/ui/badge |
| 完成度（进度、百分比） | 进度条 | @/components/ui/progress |
| 悬停看解释（术语、数据来源） | 悬浮提示 | @/components/ui/tooltip |

先问一句「用正文行不行」：只有两三个数字就写进句子；三五条要点写成列表；行列不多、不用交互的对比，用 markdown 表格写在正文里。

## 二、组件用法

### 图表（recharts + chart）

用于：数据点在 4 个以上、读者要看出高低、走势或占比时。不用于：只有两三个数字；数据没有可比性。

通用写法：

1. 图表一律包在 ChartContainer 里，并给出高度：className="h-[220px] w-full"（高度 160–320 之间按内容定）。
2. 每个系列在 ChartConfig 里写 label（图例和提示里显示的名字）和 color；color 用 var(--chart-1) 到 var(--chart-5)，按顺序取。图形里用 var(--color-<键名>) 引用这个颜色。这五个是由浅到深的灰（跟 app 的中性色一套）；要突出某一项（比如最高的那根柱子），给那一项用 var(--primary)（近黑），其余保持灰，一张图只突出一处。
3. 默认加 <ChartTooltip content={<ChartTooltipContent />} />；两个以上系列再加 <ChartLegend content={<ChartLegendContent />} />。
4. 坐标轴去掉刻度线和轴线：tickLine={false} axisLine={false}；网格只留横线 <CartesianGrid vertical={false} />。
5. 系列不超过 5 个；数据写在代码里。图里的坐标轴、图例文字来自数据，不用 EditableText；图表外的标题和说明照常用 EditableText。

柱状图（数量对比）：

```tsx
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts"
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { EditableText } from "@/components/ui/editable-text"

const DATA = [
  { method: "BLEU", score: 41 },
  { method: "ROUGE", score: 47 },
  { method: "BERTScore", score: 63 },
  { method: "LLM-judge", score: 78 },
]

const config = { score: { label: "Agreement", color: "var(--chart-1)" } } satisfies ChartConfig

export default function MethodScores() {
  return (
    <div className="flex flex-col gap-2 py-2">
      <p className="text-sm font-semibold"><EditableText id="title">Agreement with human ratings</EditableText></p>
      <ChartContainer config={config} className="h-[220px] w-full">
        <BarChart data={DATA} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="method" tickLine={false} axisLine={false} tickMargin={8} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey="score" fill="var(--color-score)" radius={4} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}
```

折线图 / 面积图（变化趋势）：把 BarChart / Bar 换成 LineChart / Line（type="monotone" stroke="var(--color-键名)" strokeWidth={2} dot={false}）或 AreaChart / Area（fill 与 stroke 用同一个颜色，fillOpacity={0.2}）。两个系列的例子：

```tsx
import { CartesianGrid, Line, LineChart, XAxis } from "recharts"
import {
  type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent,
} from "@/components/ui/chart"

const DATA = [
  { year: "2021", open: 12, closed: 30 },
  { year: "2022", open: 25, closed: 34 },
  { year: "2023", open: 41, closed: 37 },
  { year: "2024", open: 58, closed: 39 },
]

const config = {
  open: { label: "Open models", color: "var(--chart-1)" },
  closed: { label: "Closed models", color: "var(--chart-2)" },
} satisfies ChartConfig

export default function Trend() {
  return (
    <ChartContainer config={config} className="h-[220px] w-full py-2">
      <LineChart data={DATA} accessibilityLayer>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="year" tickLine={false} axisLine={false} tickMargin={8} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Line dataKey="open" type="monotone" stroke="var(--color-open)" strokeWidth={2} dot={false} />
        <Line dataKey="closed" type="monotone" stroke="var(--color-closed)" strokeWidth={2} dot={false} />
      </LineChart>
    </ChartContainer>
  )
}
```

饼图 / 环形图（占比构成）：每块的颜色写在数据里（fill: "var(--color-键名)"），ChartConfig 的键名与数据的 nameKey 对应；加 innerRadius 就是环形图。部分不超过 5 块，更多的合并成「其他」。

```tsx
import { Pie, PieChart } from "recharts"
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"

const DATA = [
  { part: "pretrain", share: 62, fill: "var(--color-pretrain)" },
  { part: "finetune", share: 23, fill: "var(--color-finetune)" },
  { part: "eval", share: 15, fill: "var(--color-eval)" },
]

const config = {
  share: { label: "Share" },
  pretrain: { label: "Pre-training", color: "var(--chart-1)" },
  finetune: { label: "Fine-tuning", color: "var(--chart-2)" },
  eval: { label: "Evaluation", color: "var(--chart-3)" },
} satisfies ChartConfig

export default function ComputeShare() {
  return (
    <ChartContainer config={config} className="mx-auto h-[220px] w-full py-2">
      <PieChart>
        <ChartTooltip content={<ChartTooltipContent nameKey="part" hideLabel />} />
        <Pie data={DATA} dataKey="share" nameKey="part" innerRadius={50} />
      </PieChart>
    </ChartContainer>
  )
}
```

雷达图（多维度比较）：维度 4–8 个；每个方案一个 Radar，fillOpacity 0.2–0.4，方案不超过 3 个。

```tsx
import { PolarAngleAxis, PolarGrid, Radar, RadarChart } from "recharts"
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"

const DATA = [
  { skill: "Reasoning", a: 80, b: 65 },
  { skill: "Coding", a: 72, b: 85 },
  { skill: "Writing", a: 90, b: 70 },
  { skill: "Math", a: 60, b: 78 },
  { skill: "Safety", a: 85, b: 75 },
]

const config = {
  a: { label: "Model A", color: "var(--chart-1)" },
  b: { label: "Model B", color: "var(--chart-2)" },
} satisfies ChartConfig

export default function Capabilities() {
  return (
    <ChartContainer config={config} className="mx-auto h-[260px] w-full py-2">
      <RadarChart data={DATA}>
        <ChartTooltip content={<ChartTooltipContent />} />
        <PolarGrid />
        <PolarAngleAxis dataKey="skill" />
        <Radar dataKey="a" fill="var(--color-a)" stroke="var(--color-a)" fillOpacity={0.3} />
        <Radar dataKey="b" fill="var(--color-b)" stroke="var(--color-b)" fillOpacity={0.3} />
      </RadarChart>
    </ChartContainer>
  )
}
```

### 表格（table）

用于：几样东西按同一组维度逐项对比，或要配合交互（排序、勾选、高亮）。不用于：两三行、不用交互，那就写 markdown 表格进正文。

写法：Table > TableHeader > TableRow > TableHead；TableBody > TableRow > TableCell。数字列右对齐加 tabular-nums；状态用 Badge，不用彩色文字。

```tsx
import { Badge } from "@/components/ui/badge"
import { EditableText } from "@/components/ui/editable-text"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const ROWS = [
  { id: "rag", name: "RAG", cost: "Low", latency: 320, status: "Mature" },
  { id: "ft", name: "Fine-tuning", cost: "High", latency: 120, status: "Mature" },
  { id: "agent", name: "Agent", cost: "Medium", latency: 1800, status: "Emerging" },
]

export default function Compare() {
  return (
    <Table className="my-2">
      <TableHeader>
        <TableRow>
          <TableHead>Approach</TableHead>
          <TableHead>Cost</TableHead>
          <TableHead className="text-right">Latency (ms)</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {ROWS.map(row => (
          <TableRow key={row.id}>
            <TableCell><EditableText id={`${row.id}-name`}>{row.name}</EditableText></TableCell>
            <TableCell><EditableText id={`${row.id}-cost`}>{row.cost}</EditableText></TableCell>
            <TableCell className="text-right tabular-nums">{row.latency}</TableCell>
            <TableCell><Badge variant="secondary"><EditableText id={`${row.id}-status`}>{row.status}</EditableText></Badge></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
```

### 步骤条（stepper）

用于：有先后顺序、一步一步做的流程，读者要逐步点开看每一步。不用于：没有先后的并列要点（用列表）；按日期排的事件（用时间线）。

写法：Stepper（defaultValue 是从 1 开始的步号）> StepperNav > StepperItem（step 步号）> StepperTrigger > StepperIndicator；步骤之间放 StepperSeparator（最后一步不放）；StepperPanel > StepperContent（value 对应步号）放每一步的说明。

```tsx
import {
  Stepper, StepperContent, StepperIndicator, StepperItem, StepperNav, StepperPanel,
  StepperSeparator, StepperTitle, StepperTrigger,
} from "@/components/reui/stepper"
import { EditableText } from "@/components/ui/editable-text"

const STEPS = [
  { id: "collect", title: "Collect", text: "Gather 200 labelled examples." },
  { id: "baseline", title: "Baseline", text: "Run the current prompt and record scores." },
  { id: "iterate", title: "Iterate", text: "Change one thing at a time and compare." },
]

export default function Process() {
  return (
    <Stepper defaultValue={1} className="flex flex-col gap-4 py-2">
      <StepperNav>
        {STEPS.map((step, index) => (
          <StepperItem key={step.id} step={index + 1}>
            <StepperTrigger className="flex items-center gap-2">
              <StepperIndicator>{index + 1}</StepperIndicator>
              <StepperTitle><EditableText id={`${step.id}-title`}>{step.title}</EditableText></StepperTitle>
            </StepperTrigger>
            {index < STEPS.length - 1 && <StepperSeparator className="mx-2" />}
          </StepperItem>
        ))}
      </StepperNav>
      <StepperPanel className="text-[13px]">
        {STEPS.map((step, index) => (
          <StepperContent key={step.id} value={index + 1}>
            <EditableText id={`${step.id}-text`}>{step.text}</EditableText>
          </StepperContent>
        ))}
      </StepperPanel>
    </Stepper>
  )
}
```

### 标签页（tabs）与切换组（toggle-group）

用于：同一内容的几个视角并列，一次只看一个（比如「原理 / 优点 / 局限」）。标签页切换的是整块内容；切换组适合切换图表的维度或筛选条件。不用于：要同时对比的内容（并排放或用表格）。

写法：TabsTrigger 必须放在 TabsList 里；TabsList 加 variant="line" 是下划线样式，默认是分段样式。ToggleGroup 的 defaultValue 是数组，单选不加属性，多选加 multiple。

```tsx
import { useState } from "react"
import { EditableText } from "@/components/ui/editable-text"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export default function Views() {
  const [level, setLevel] = useState("basic")
  return (
    <div className="flex flex-col gap-3 py-2">
      <ToggleGroup value={[level]} onValueChange={value => value[0] && setLevel(value[0])} variant="outline" size="sm">
        <ToggleGroupItem value="basic">Basic</ToggleGroupItem>
        <ToggleGroupItem value="advanced">Advanced</ToggleGroupItem>
      </ToggleGroup>
      <Tabs defaultValue="how">
        <TabsList variant="line">
          <TabsTrigger value="how">How it works</TabsTrigger>
          <TabsTrigger value="limits">Limits</TabsTrigger>
        </TabsList>
        <TabsContent value="how" className="pt-2">
          <EditableText id={`how-${level}`}>{level === "basic" ? "Retrieves passages, then answers." : "Embeds the query, ranks chunks, then conditions generation on the top k."}</EditableText>
        </TabsContent>
        <TabsContent value="limits" className="pt-2">
          <EditableText id={`limits-${level}`}>{level === "basic" ? "Only as good as what it finds." : "Recall drops on multi-hop questions."}</EditableText>
        </TabsContent>
      </Tabs>
    </div>
  )
}
```

### 提示框（alert）

用于：一段结论、一条注意事项、一个容易误解的地方。不用于：普通段落（写正文）；一页里放好几个（只留最重要的一个）。

写法：图标放第一个子元素，不写尺寸类；AlertTitle 一句话结论，AlertDescription 补充说明。默认样式中性；只有真正的风险提醒才用 variant="destructive"。

```tsx
import { Lightbulb } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { EditableText } from "@/components/ui/editable-text"

export default function Takeaway() {
  return (
    <Alert className="my-2">
      <Lightbulb />
      <AlertTitle><EditableText id="title">Bigger is not always better</EditableText></AlertTitle>
      <AlertDescription><EditableText id="text">A tuned 7B model beat the 70B baseline on this task.</EditableText></AlertDescription>
    </Alert>
  )
}
```

### 折叠面板（accordion）

用于：先看要点、点开看详情，比如常见问题、一个术语的几层解释。不用于：每一条都必须读的内容（直接写出来）。

写法：Accordion > AccordionItem（value 唯一）> AccordionTrigger + AccordionContent。默认展开第一项写 defaultValue={["第一项的 value"]}；允许同时展开多项加 multiple。

```tsx
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { EditableText } from "@/components/ui/editable-text"

const ITEMS = [
  { id: "what", q: "What is a context window?", a: "The amount of text the model can read at once." },
  { id: "why", q: "Why does it matter?", a: "Anything outside it is invisible to the model." },
]

export default function Faq() {
  return (
    <Accordion defaultValue={["what"]} className="py-2">
      {ITEMS.map(item => (
        <AccordionItem key={item.id} value={item.id}>
          <AccordionTrigger><EditableText id={`${item.id}-q`}>{item.q}</EditableText></AccordionTrigger>
          <AccordionContent><EditableText id={`${item.id}-a`}>{item.a}</EditableText></AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
```

### 时间线（timeline）

用于：按时间先后排的事件、发展历程。不用于：没有日期的步骤（用步骤条）。完整范例见 examples.md 范例一。

### 卡片、徽标、进度条、悬浮提示

用于：一两个核心指标（卡片 + 徽标）、完成度（进度条）、术语或数据来源的补充说明（悬浮提示）。卡片用完整结构 CardHeader / CardTitle / CardDescription / CardContent，不把所有东西塞进 CardContent。触发器换成按钮用 render。

```tsx
import { Info } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { EditableText } from "@/components/ui/editable-text"
import { Progress } from "@/components/ui/progress"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

export default function Metric() {
  return (
    <TooltipProvider>
      <Card size="sm" className="my-2 max-w-xs">
        <CardHeader>
          <CardDescription><EditableText id="label">Benchmark accuracy</EditableText></CardDescription>
          <CardTitle className="flex items-center gap-2 tabular-nums">
            87.4%
            <Badge variant="secondary"><EditableText id="delta">+6.1 pts</EditableText></Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex items-center gap-2">
          <Progress value={87} className="flex-1" />
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label="Source" />}>
              <Info />
            </TooltipTrigger>
            <TooltipContent><EditableText id="source">MMLU, 5-shot, reported in the paper.</EditableText></TooltipContent>
          </Tooltip>
        </CardContent>
      </Card>
    </TooltipProvider>
  )
}
```

### 调用 app（reading-app）

@/lib/reading-app 让模块和 app 打交道。用到的权限要写进围栏 JSON 的 permissions，并且要有 id（见 SKILL.md「调用 app 动作与主题数据」）。

- callApp(action, params)：调一个 app 动作，返回 Promise。被拒绝或失败时 reject，error.message 是给人看的短句，直接显示。动作、权限、参数、返回值见 SKILL.md 的动作表。
- useModuleContext()：返回 {page, topic, id}。page 是模块所在页面的路径，topic 是所属主题的目录名（页面不在主题里时为 null），id 是围栏里的 id。
- useTopicData(name, initial)：返回 [value, setValue]。读本主题共享数据 name（还没有时用 initial），同主题其他模块改了会实时更新；setValue(next) 或 setValue(prev => next) 整体写回，返回 Promise，写失败退回原值并 reject。要声明 "data" 权限；页面不在主题里时读取会报错，所以先看 useModuleContext().topic，为 null 就不渲染用它的子组件。

```tsx
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { callApp, useModuleContext } from "@/lib/reading-app"

export default function NewUnitPage() {
  const { topic } = useModuleContext()
  const [message, setMessage] = useState("")
  if (!topic) return <p className="py-2 text-xs text-muted-foreground">这一页不在主题里，用不了这个模块</p>
  const create = async () => {
    try {
      const { path } = await callApp("files.createPage", { path: "单元/第二周", markdown: "## 目标\n\n" }) as { path: string }
      await callApp("page.open", { path })
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }
  return (
    <div className="flex items-center gap-2 py-2">
      <Button size="sm" onClick={create}>新建第二周</Button>
      {message && <span className="text-xs text-danger">{message}</span>}
    </div>
  )
}
```

这个例子的围栏要写 "id":"new-unit"、"permissions":["files"]。

## 三、可 import 的全部路径

只能 import 这些：
   - react：useState / useEffect / useMemo 等
   - lucide-react：图标，如 Check、Circle、ChevronRight
   - @/lib/utils：cn() 合并类名
   - @/lib/module-state：useModuleState，见 SKILL.md
   - @/lib/reading-app：callApp、useModuleContext、useTopicData（调 app 动作与主题共享数据，要在围栏里声明 permissions）
   - @/components/plan：学习 / 研究计划组件 PlanOverview、PlanUnits、PlanCalendar、UnitGoals、UnitDeliverable、DeliverableSheet（笔记作答页页顶，app 建页时自己放），读本主题的 plan / progress 数据；用法见「学习计划制定」技能，平时不用
   - @/components/ui/editable-text：EditableText，见 SKILL.md
   - recharts：图表，BarChart、LineChart、AreaChart、PieChart、RadarChart、RadialBarChart、ScatterChart、ComposedChart 及 Bar、Line、Area、Pie、Radar、XAxis、YAxis、CartesianGrid、PolarGrid、PolarAngleAxis、Cell 等
   - @/components/ui/chart：ChartContainer、ChartTooltip、ChartTooltipContent、ChartLegend、ChartLegendContent，类型 ChartConfig
   - @/components/ui/table：Table、TableHeader、TableBody、TableFooter、TableRow、TableHead、TableCell、TableCaption
   - @/components/reui/stepper：Stepper、StepperNav、StepperItem、StepperTrigger、StepperIndicator、StepperSeparator、StepperTitle、StepperDescription、StepperPanel、StepperContent
   - @/components/reui/timeline：Timeline、TimelineItem、TimelineHeader、TimelineDate、TimelineTitle、TimelineIndicator、TimelineSeparator、TimelineContent
   - @/components/ui/tabs：Tabs、TabsList、TabsTrigger、TabsContent
   - @/components/ui/toggle-group：ToggleGroup、ToggleGroupItem
   - @/components/ui/toggle：Toggle
   - @/components/ui/alert：Alert、AlertTitle、AlertDescription、AlertAction
   - @/components/ui/accordion：Accordion、AccordionItem、AccordionTrigger、AccordionContent
   - @/components/ui/card：Card、CardHeader、CardTitle、CardDescription、CardContent、CardFooter
   - @/components/ui/badge：Badge（variant: default / secondary / outline / destructive）
   - @/components/ui/progress：Progress（value 0–100）
   - @/components/ui/tooltip：Tooltip、TooltipTrigger、TooltipContent、TooltipProvider
   - @/components/ui/button：Button（variant: default / outline / secondary / ghost / destructive / link；size: sm / default / lg / icon）
   - @/components/ui/collapsible：Collapsible、CollapsibleTrigger、CollapsibleContent
   - 其余库：react-dom、react-dom/client、react/jsx-runtime、sonner、class-variance-authority、clsx、tailwind-merge
   - 其余组件：@/components/ui/input、@/components/ui/dialog、@/components/ui/alert-dialog、@/components/ui/select、@/components/ui/popover、@/components/ui/scroll-area、@/components/ui/separator、@/components/ui/dropdown-menu、@/components/ui/context-menu、@/components/ui/sheet、@/components/ui/breadcrumb、@/components/ui/attachment、@/components/ui/command、@/components/ui/sonner

「其余组件」能用，但展示数据时优先用上面列出的；对话框、侧边抽屉这类弹层在模块里少用。
