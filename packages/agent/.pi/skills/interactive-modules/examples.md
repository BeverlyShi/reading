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
