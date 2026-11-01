/**
 * 内置组件：模块库「组件库 · 内置」里的印章。插入时把源码整份写进 reading-module 围栏，
 * 围栏里记下 component = { id, version }，页面上的实例从此和库里这份脱钩（库升级不影响已插入的）。
 *
 * - 源码一律 React，只用 wikiModuleSpec 的 MODULE_ALLOWED_IMPORTS 里的路径；文字都包 EditableText，
 *   插入后能直接改字。示例文字按界面语言出一份（用户内容，不走 i18n）。
 * - thumb 是缩略图种类：模块库按它画静态 SVG，不运行组件代码。
 * - 改了某个组件的源码就把 version + 1；已插入页面的实例停在旧版本。
 */

export type ComponentThumb = 'timeline' | 'checklist' | 'table' | 'steps' | 'quiz' | 'takeaway' | 'faq' | 'bars' | 'metric';

export interface BuiltinComponent {
  id: string;
  version: number;
  thumb: ComponentThumb;
  /** 组件名，按界面语言 */
  name: { zh: string; en: string };
  /** 搜索别名 */
  keywords: string[];
  code: (lang: 'zh' | 'en') => string;
}

type Lang = 'zh' | 'en';
const pick = <T,>(lang: Lang, zh: T, en: T) => (lang === 'zh' ? zh : en);
const json = (value: unknown) => JSON.stringify(value, null, 2);

const timeline = (lang: Lang) => `import {
  Timeline, TimelineContent, TimelineDate, TimelineHeader,
  TimelineIndicator, TimelineItem, TimelineSeparator, TimelineTitle,
} from "@/components/reui/timeline"
import { EditableText } from "@/components/ui/editable-text"

const STEPS = ${json(pick(lang, [
  { id: 'a', date: '第一天', title: '岚山', text: '清晨去竹林，避开人流。' },
  { id: 'b', date: '第二天', title: '伏见稻荷', text: '早上七点前上山，千本鸟居人最少。' },
  { id: 'c', date: '第三天', title: '清水寺', text: '傍晚看日落，顺路走二年坂。' },
], [
  { id: 'a', date: 'Day 1', title: 'Arashiyama', text: 'Visit the bamboo grove early to avoid crowds.' },
  { id: 'b', date: 'Day 2', title: 'Fushimi Inari', text: 'Start the hike before 7 am.' },
  { id: 'c', date: 'Day 3', title: 'Kiyomizu-dera', text: 'Watch the sunset, then walk Ninenzaka.' },
]))}

export default function TimelineBlock() {
  return (
    <Timeline defaultValue={STEPS.length} className="w-full max-w-md py-2">
      {STEPS.map((step, index) => (
        <TimelineItem key={step.id} step={index + 1}>
          <TimelineHeader>
            <TimelineDate><EditableText id={\`\${step.id}-date\`}>{step.date}</EditableText></TimelineDate>
            <TimelineTitle><EditableText id={\`\${step.id}-title\`}>{step.title}</EditableText></TimelineTitle>
          </TimelineHeader>
          <TimelineIndicator />
          <TimelineSeparator />
          <TimelineContent><EditableText id={\`\${step.id}-text\`}>{step.text}</EditableText></TimelineContent>
        </TimelineItem>
      ))}
    </Timeline>
  )
}
`;

const checklist = (lang: Lang) => `import { CheckCircle2, Circle } from "lucide-react"
import { EditableText } from "@/components/ui/editable-text"
import { useModuleState } from "@/lib/module-state"
import { cn } from "@/lib/utils"

const ITEMS = ${json(pick(lang, [
  { id: 'a', text: '订好第一晚的住处' },
  { id: 'b', text: '买关西周游卡' },
  { id: 'c', text: '下载离线地图' },
  { id: 'd', text: '换一些现金' },
], [
  { id: 'a', text: 'Book the first night' },
  { id: 'b', text: 'Buy the rail pass' },
  { id: 'c', text: 'Download offline maps' },
  { id: 'd', text: 'Get some cash' },
]))}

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
              <EditableText id={\`\${item.id}-text\`}>{item.text}</EditableText>
            </span>
          </button>
        )
      })}
    </div>
  )
}
`;

const table = (lang: Lang) => {
  const head = pick(lang, ['方案', '花费', '耗时', '推荐'], ['Option', 'Cost', 'Time', 'Pick']);
  const rows = pick(lang, [
    { id: 'a', name: '新干线', cost: '¥ 1,450', time: '2 小时 15 分', pick: '最快' },
    { id: 'b', name: '夜间巴士', cost: '¥ 520', time: '8 小时', pick: '最省' },
    { id: 'c', name: '飞机', cost: '¥ 980', time: '3 小时', pick: '' },
  ], [
    { id: 'a', name: 'Bullet train', cost: '$210', time: '2 h 15 min', pick: 'Fastest' },
    { id: 'b', name: 'Night bus', cost: '$75', time: '8 h', pick: 'Cheapest' },
    { id: 'c', name: 'Flight', cost: '$140', time: '3 h', pick: '' },
  ]);
  return `import { Badge } from "@/components/ui/badge"
import { EditableText } from "@/components/ui/editable-text"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

const HEAD = ${JSON.stringify(head)}
const ROWS = ${json(rows)}

export default function Compare() {
  return (
    <Table className="my-2">
      <TableHeader>
        <TableRow>
          {HEAD.map((label, index) => (
            <TableHead key={index}><EditableText id={\`head-\${index}\`}>{label}</EditableText></TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {ROWS.map(row => (
          <TableRow key={row.id}>
            <TableCell><EditableText id={\`\${row.id}-name\`}>{row.name}</EditableText></TableCell>
            <TableCell className="tabular-nums"><EditableText id={\`\${row.id}-cost\`}>{row.cost}</EditableText></TableCell>
            <TableCell className="tabular-nums"><EditableText id={\`\${row.id}-time\`}>{row.time}</EditableText></TableCell>
            <TableCell>{row.pick && <Badge variant="secondary"><EditableText id={\`\${row.id}-pick\`}>{row.pick}</EditableText></Badge>}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
`;
};

const steps = (lang: Lang) => `import {
  Stepper, StepperContent, StepperIndicator, StepperItem, StepperNav, StepperPanel,
  StepperSeparator, StepperTitle, StepperTrigger,
} from "@/components/reui/stepper"
import { EditableText } from "@/components/ui/editable-text"

const STEPS = ${json(pick(lang, [
  { id: 'a', title: '选路线', text: '先定每天的主要景点，再排交通。' },
  { id: 'b', title: '订住处', text: '住在车站附近，换乘最省事。' },
  { id: 'c', title: '查天气', text: '出发前三天再确认一次。' },
], [
  { id: 'a', title: 'Plan the route', text: 'Pick the main stop for each day first.' },
  { id: 'b', title: 'Book a stay', text: 'Stay near a station to keep transfers short.' },
  { id: 'c', title: 'Check the weather', text: 'Look again three days before leaving.' },
]))}

export default function Steps() {
  return (
    <Stepper defaultValue={1} className="flex flex-col gap-4 py-2">
      <StepperNav>
        {STEPS.map((step, index) => (
          <StepperItem key={step.id} step={index + 1}>
            <StepperTrigger className="flex items-center gap-2">
              <StepperIndicator>{index + 1}</StepperIndicator>
              <StepperTitle><EditableText id={\`\${step.id}-title\`}>{step.title}</EditableText></StepperTitle>
            </StepperTrigger>
            {index < STEPS.length - 1 && <StepperSeparator className="mx-2" />}
          </StepperItem>
        ))}
      </StepperNav>
      <StepperPanel className="text-[13px]">
        {STEPS.map((step, index) => (
          <StepperContent key={step.id} value={index + 1}>
            <EditableText id={\`\${step.id}-text\`}>{step.text}</EditableText>
          </StepperContent>
        ))}
      </StepperPanel>
    </Stepper>
  )
}
`;

const quiz = (lang: Lang) => {
  const data = pick(lang, {
    question: '去伏见稻荷，几点上山人最少？',
    options: [{ id: 'a', text: '早上七点前' }, { id: 'b', text: '中午' }, { id: 'c', text: '下午三点' }],
    answer: 'a',
    right: '答对了。', wrong: '再想想。',
  }, {
    question: 'When is Fushimi Inari least crowded?',
    options: [{ id: 'a', text: 'Before 7 am' }, { id: 'b', text: 'Noon' }, { id: 'c', text: '3 pm' }],
    answer: 'a',
    right: 'Correct.', wrong: 'Try again.',
  });
  return `import { useState } from "react"
import { EditableText } from "@/components/ui/editable-text"
import { cn } from "@/lib/utils"

const QUIZ = ${json(data)}

export default function Quiz() {
  // 选的答案不保存：每次打开重新做
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <div className="flex flex-col gap-2 py-2">
      <p className="text-[13px] font-semibold"><EditableText id="question">{QUIZ.question}</EditableText></p>
      <div className="flex flex-wrap gap-2">
        {QUIZ.options.map(option => {
          const chosen = picked === option.id
          const right = option.id === QUIZ.answer
          return (
            <button key={option.id} type="button" onClick={() => setPicked(option.id)}
              className={cn(
                "rounded-full border px-3 py-1 text-[13px] hover:bg-muted",
                chosen && right && "border-primary bg-primary text-primary-foreground hover:bg-primary",
                chosen && !right && "border-destructive text-destructive",
              )}>
              <EditableText id={\`\${option.id}-text\`}>{option.text}</EditableText>
            </button>
          )
        })}
      </div>
      {picked && <p className="text-[12px] text-muted-foreground">{picked === QUIZ.answer ? QUIZ.right : QUIZ.wrong}</p>}
    </div>
  )
}
`;
};

const takeaway = (lang: Lang) => {
  const data = pick(lang, {
    title: '常寂光寺比竹林更值得去',
    text: '从嵯峨岚山站往北走十分钟，人少得多，石阶尽头的多宝塔前常常只有你一个人。',
  }, {
    title: 'Jojakko-ji beats the bamboo grove',
    text: 'Ten minutes north of the station, far fewer people, and the pagoda is often all yours.',
  });
  return `import { Lightbulb } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { EditableText } from "@/components/ui/editable-text"

export default function Takeaway() {
  return (
    <Alert className="my-2">
      <Lightbulb />
      <AlertTitle><EditableText id="title">${data.title}</EditableText></AlertTitle>
      <AlertDescription><EditableText id="text">${data.text}</EditableText></AlertDescription>
    </Alert>
  )
}
`;
};

const faq = (lang: Lang) => `import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { EditableText } from "@/components/ui/editable-text"

const ITEMS = ${json(pick(lang, [
  { id: 'a', q: '要不要提前订门票？', a: '大部分寺庙现场买就行，热门的特别展要提前订。' },
  { id: 'b', q: '下雨天去哪？', a: '博物馆、锦市场，或者找一家咖啡馆坐一下午。' },
], [
  { id: 'a', q: 'Do I need tickets in advance?', a: 'Most temples sell at the gate; special exhibitions need booking.' },
  { id: 'b', q: 'What if it rains?', a: 'Museums, Nishiki Market, or a long afternoon in a cafe.' },
]))}

export default function Faq() {
  return (
    <Accordion defaultValue={[ITEMS[0].id]} className="py-2">
      {ITEMS.map(item => (
        <AccordionItem key={item.id} value={item.id}>
          <AccordionTrigger><EditableText id={\`\${item.id}-q\`}>{item.q}</EditableText></AccordionTrigger>
          <AccordionContent><EditableText id={\`\${item.id}-a\`}>{item.a}</EditableText></AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
`;

const bars = (lang: Lang) => {
  const data = pick(lang, {
    title: '第二天花得最多',
    text: '主要是交通和门票。',
    label: '花费（元）',
    rows: [{ day: '第一天', cost: 620 }, { day: '第二天', cost: 980 }, { day: '第三天', cost: 540 }, { day: '第四天', cost: 410 }],
  }, {
    title: 'Day 2 cost the most',
    text: 'Mostly transport and tickets.',
    label: 'Cost ($)',
    rows: [{ day: 'Day 1', cost: 88 }, { day: 'Day 2', cost: 140 }, { day: 'Day 3', cost: 76 }, { day: 'Day 4', cost: 58 }],
  });
  return `import { Bar, BarChart, CartesianGrid, XAxis } from "recharts"
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { EditableText } from "@/components/ui/editable-text"

const DATA = ${json(data.rows)}
const CONFIG = { cost: { label: ${JSON.stringify(data.label)}, color: "var(--chart-3)" } } satisfies ChartConfig

export default function Bars() {
  return (
    <div className="flex flex-col gap-2 py-2">
      <div>
        <p className="text-[13px] font-semibold"><EditableText id="title">${data.title}</EditableText></p>
        <p className="text-[12px] text-muted-foreground"><EditableText id="text">${data.text}</EditableText></p>
      </div>
      <ChartContainer config={CONFIG} className="h-[200px] w-full">
        <BarChart data={DATA} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
          <ChartTooltip content={<ChartTooltipContent />} />
          <Bar dataKey="cost" fill="var(--color-cost)" radius={4} />
        </BarChart>
      </ChartContainer>
    </div>
  )
}
`;
};

const metric = (lang: Lang) => {
  const data = pick(lang, { label: '行程完成度', delta: '还剩 2 项', value: 62 }, { label: 'Trip planned', delta: '2 left', value: 62 });
  return `import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { EditableText } from "@/components/ui/editable-text"
import { Progress } from "@/components/ui/progress"

export default function Metric() {
  return (
    <Card size="sm" className="my-2 max-w-xs">
      <CardHeader>
        <CardDescription><EditableText id="label">${data.label}</EditableText></CardDescription>
        <CardTitle className="flex items-center gap-2 tabular-nums">
          <EditableText id="value">${data.value}%</EditableText>
          <Badge variant="secondary"><EditableText id="delta">${data.delta}</EditableText></Badge>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Progress value={${data.value}} />
      </CardContent>
    </Card>
  )
}
`;
};

export const BUILTIN_COMPONENTS: readonly BuiltinComponent[] = [
  { id: 'timeline', version: 1, thumb: 'timeline', name: { zh: '时间线', en: 'Timeline' }, keywords: ['sjx', 'timeline', '历程', '日程'], code: timeline },
  { id: 'checklist', version: 1, thumb: 'checklist', name: { zh: '清单', en: 'Checklist' }, keywords: ['qd', 'todo', '待办', '勾选'], code: checklist },
  { id: 'compare-table', version: 1, thumb: 'table', name: { zh: '对比表', en: 'Comparison table' }, keywords: ['dbb', 'table', '表格', '对比'], code: table },
  { id: 'steps', version: 1, thumb: 'steps', name: { zh: '步骤', en: 'Steps' }, keywords: ['bz', 'stepper', '流程'], code: steps },
  { id: 'quiz', version: 1, thumb: 'quiz', name: { zh: '小测验', en: 'Quiz' }, keywords: ['csy', 'quiz', '测验', '问答'], code: quiz },
  { id: 'takeaway', version: 1, thumb: 'takeaway', name: { zh: '结论卡', en: 'Takeaway' }, keywords: ['jlk', 'alert', '要点', '提示'], code: takeaway },
  { id: 'faq', version: 1, thumb: 'faq', name: { zh: '折叠问答', en: 'FAQ' }, keywords: ['zdwd', 'faq', 'accordion', '问答'], code: faq },
  { id: 'bar-chart', version: 1, thumb: 'bars', name: { zh: '柱状图', en: 'Bar chart' }, keywords: ['zzt', 'chart', '图表'], code: bars },
  { id: 'metric', version: 1, thumb: 'metric', name: { zh: '指标卡', en: 'Metric card' }, keywords: ['zbk', 'metric', '进度', '数字'], code: metric },
];

/** 一段源码像哪种缩略图：给「我的」组件挑缩略图，按 import 猜，猜不到给 null */
export function thumbForCode(code: string): ComponentThumb | null {
  if (code.includes('@/components/reui/timeline')) return 'timeline';
  if (code.includes('@/components/reui/stepper')) return 'steps';
  if (code.includes('@/components/ui/table')) return 'table';
  if (code.includes('@/components/ui/chart')) return 'bars';
  if (code.includes('@/components/ui/accordion')) return 'faq';
  if (code.includes('@/components/ui/progress')) return 'metric';
  if (code.includes('@/components/ui/alert')) return 'takeaway';
  if (code.includes('useModuleState')) return 'checklist';
  return null;
}
