# 成品范例

几个完整模块，照着改数据和文字就能用。各组件单独的用法见 components.md。

## 范例一：文字能直接改的时间线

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

## 范例二：勾选状态会保存的清单

```tsx
import { CheckCircle2, Circle } from "lucide-react"
import { EditableText } from "@/components/ui/editable-text"
import { useModuleState } from "@/lib/module-state"
import { cn } from "@/lib/utils"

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
    <div className="flex flex-col gap-1 py-2">
      {ITEMS.map(item => {
        const done = state.done.includes(item.id)
        return (
          <button key={item.id} type="button" onClick={() => toggle(item.id)}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted">
            {done ? <CheckCircle2 className="size-3.5 text-primary" /> : <Circle className="size-3.5 text-muted-foreground" />}
            <span className={cn(done && "text-muted-foreground line-through")}>
              <EditableText id={`${item.id}-text`}>{item.text}</EditableText>
            </span>
          </button>
        )
      })}
    </div>
  )
}
```

## 范例三：结论 + 可切换维度的柱状图

结论放在最前面，图负责证明它；切换组换指标，不另画第二张图。

```tsx
import { useState } from "react"
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { EditableText } from "@/components/ui/editable-text"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

const DATA = [
  { model: "Small", accuracy: 61, cost: 1 },
  { model: "Medium", accuracy: 74, cost: 4 },
  { model: "Large", accuracy: 79, cost: 15 },
]

const METRICS = {
  accuracy: { label: "Accuracy (%)", color: "var(--chart-1)" },
  cost: { label: "Cost ($ / 1k calls)", color: "var(--chart-2)" },
} satisfies ChartConfig

type Metric = keyof typeof METRICS

export default function SizeTradeoff() {
  const [metric, setMetric] = useState<Metric>("accuracy")
  return (
    <div className="flex flex-col gap-3 py-2">
      <Alert>
        <AlertTitle><EditableText id="title">Medium is the sweet spot</EditableText></AlertTitle>
        <AlertDescription><EditableText id="text">Large adds 5 points of accuracy for almost 4x the cost.</EditableText></AlertDescription>
      </Alert>
      <ToggleGroup value={[metric]} onValueChange={value => value[0] && setMetric(value[0] as Metric)} variant="outline" size="sm">
        <ToggleGroupItem value="accuracy">Accuracy</ToggleGroupItem>
        <ToggleGroupItem value="cost">Cost</ToggleGroupItem>
      </ToggleGroup>
      <ChartContainer config={{ [metric]: METRICS[metric] }} className="h-[200px] w-full">
        <BarChart data={DATA} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="model" tickLine={false} axisLine={false} tickMargin={8} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey={metric} fill={`var(--color-${metric})`} radius={4} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}
```

## 范例四：跨页面共用一份学习计划（清单 + 进度条）

两个模块放在同一主题的两页里，读写同一份共享数据 plan（存在 <主题>/.data/plan.json）。清单在单元页里勾选，总览页上的进度条实时跟着变，按钮打开单元页。两个模块都要声明 "data" 权限并各有 id。

单元页（如「单元/第一周.md」）里的清单，围栏 JSON：{"version":1,"title":"第一周清单","format":"react","id":"week1-checklist","permissions":["data"]}

```tsx
import { Check, Circle } from "lucide-react"
import { EditableText } from "@/components/ui/editable-text"
import { useModuleContext, useTopicData } from "@/lib/reading-app"
import { cn } from "@/lib/utils"

const TASKS = [
  { id: "read-ch1", title: "读完第一章" },
  { id: "notes", title: "写一页读书笔记" },
  { id: "quiz", title: "做完课后小测" },
]

type Plan = { done: string[]; total: number }

function Checklist() {
  const [plan, setPlan] = useTopicData<Plan>("plan", { done: [], total: TASKS.length })
  const toggle = (id: string) => setPlan(prev => ({
    total: TASKS.length,
    done: prev.done.includes(id) ? prev.done.filter(item => item !== id) : [...prev.done, id],
  })).catch(() => { /* 写失败已退回原值 */ })
  return (
    <ul className="flex flex-col gap-1 py-2">
      {TASKS.map(task => {
        const done = plan.done.includes(task.id)
        return (
          <li key={task.id}>
            <button type="button" onClick={() => toggle(task.id)} className="flex items-center gap-2 text-[13px]">
              {done ? <Check className="size-3.5 text-success" /> : <Circle className="size-3.5 text-muted-foreground" />}
              <span className={cn(done && "text-muted-foreground line-through")}>
                <EditableText id={`${task.id}-title`}>{task.title}</EditableText>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

export default function Pattern() {
  const { topic } = useModuleContext()
  if (!topic) return <p className="py-2 text-xs text-muted-foreground">这一页不在主题里，清单存不了进度</p>
  return <Checklist />
}
```

总览页里的进度条，围栏 JSON：{"version":1,"title":"学习进度","format":"react","id":"plan-progress","permissions":["data"]}

```tsx
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { EditableText } from "@/components/ui/editable-text"
import { callApp, useModuleContext, useTopicData } from "@/lib/reading-app"

type Plan = { done: string[]; total: number }

function PlanProgress() {
  const [plan] = useTopicData<Plan>("plan", { done: [], total: 0 })
  const [message, setMessage] = useState("")
  const percent = plan.total > 0 ? Math.round((plan.done.length / plan.total) * 100) : 0
  const open = () => callApp("page.open", { path: "单元/第一周" })
    .catch(error => setMessage(error instanceof Error ? error.message : String(error)))
  return (
    <div className="flex flex-col gap-2 py-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold"><EditableText id="title">第一周进度</EditableText></span>
        <span className="tabular-nums text-muted-foreground">{plan.done.length} / {plan.total}</span>
      </div>
      <Progress value={percent} />
      <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={open}>去第一周</Button>
        {message && <span className="text-xs text-danger">{message}</span>}
      </div>
    </div>
  )
}

export default function Pattern() {
  const { topic } = useModuleContext()
  if (!topic) return <p className="py-2 text-xs text-muted-foreground">这一页不在主题里，看不到学习进度</p>
  return <PlanProgress />
}
```
