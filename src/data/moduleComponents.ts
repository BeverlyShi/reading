/**
 * 内置组件：模块库「组件库 · 内置」里的印章。插入时把源码整份写进 reading-module 围栏，
 * 围栏里记下 component = { id, version }，页面上的实例从此和库里这份脱钩（库升级不影响已插入的）。
 *
 * - 源码一律 React，只用 wikiModuleSpec 的 MODULE_ALLOWED_IMPORTS 里的路径；文字都包 EditableText，
 *   插入后能直接改字。示例文字按界面语言出一份（用户内容，不走 i18n）。
 * - thumb 是缩略图种类：模块库按它画静态 SVG，不运行组件代码。
 * - 改了某个组件的源码就把 version + 1；已插入页面的实例停在旧版本。
 *
 * 学习计划组件（PLAN_COMPONENTS）不一样：插入的只是一行引用 `@/components/plan`，写法同「学习计划制定」技能
 * （packages/agent/.pi/skills/learning-plan/references/plan-data.md「模块」一节），样式跟着 app 走。
 */
import type { ModulePermission } from '@reading/core/wikiModuleSpec';

export type ComponentThumb = 'timeline' | 'checklist' | 'table' | 'steps' | 'quiz' | 'takeaway' | 'faq' | 'bars' | 'metric'
  | 'plan-overview' | 'plan-units' | 'plan-calendar' | 'plan-goals' | 'plan-deliverable';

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

const timeline = (lang: Lang) => `import { EditableText } from "@/components/ui/editable-text"
import { cn } from "@/lib/utils"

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
    <div className="flex flex-col py-2">
      {STEPS.map((step, index) => {
        const last = index === STEPS.length - 1
        return (
          <div key={step.id} className="flex gap-3">
            <div className="flex w-2.5 shrink-0 flex-col items-center pt-1">
              <span className={cn("size-2 shrink-0 rounded-full border-[1.5px] bg-background", index === 0 ? "border-primary" : "border-fg-5")} />
              {!last && <span className="mt-1 w-px flex-1 bg-border" />}
            </div>
            <div className={cn("flex min-w-0 flex-col gap-0.5", !last && "pb-3.5")}>
              <span className="text-meta text-muted-foreground"><EditableText id={\`\${step.id}-date\`}>{step.date}</EditableText></span>
              <span className="text-ui font-semibold text-foreground"><EditableText id={\`\${step.id}-title\`}>{step.title}</EditableText></span>
              <span className="text-ui leading-prose text-fg-2"><EditableText id={\`\${step.id}-text\`}>{step.text}</EditableText></span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
`;

const checklist = (lang: Lang) => `import { Check } from "lucide-react"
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
    <div className="flex flex-col py-1">
      {ITEMS.map(item => {
        const done = state.done.includes(item.id)
        return (
          <button key={item.id} type="button" role="checkbox" aria-checked={done} onClick={() => toggle(item.id)}
            className="flex h-8 w-full items-center gap-2 rounded-md px-1.5 text-left transition-colors hover:bg-muted">
            <span className={cn(
              "flex size-3.5 shrink-0 items-center justify-center rounded-xs border transition-colors",
              done ? "border-primary bg-primary text-primary-foreground" : "border-fg-5 bg-background",
            )}>
              {done && <Check className="module-stamp size-2.5" />}
            </span>
            <span className={cn("text-ui transition-colors", done ? "text-fg-4 line-through decoration-fg-5" : "text-foreground")}>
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
  return `import { EditableText } from "@/components/ui/editable-text"
import { cn } from "@/lib/utils"

const HEAD = ${JSON.stringify(head)}
// 数字列右对齐
const NUMERIC = [1, 2]
const ROWS = ${json(rows)}

export default function Compare() {
  return (
    <div className="my-2 overflow-hidden rounded-lg border border-border-soft">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="bg-sidebar">
            {HEAD.map((label, index) => (
              <th key={index} className={cn("h-7 px-2.5 text-meta font-normal text-muted-foreground", NUMERIC.includes(index) ? "text-right" : "text-left")}>
                <EditableText id={\`head-\${index}\`}>{label}</EditableText>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map(row => (
            <tr key={row.id} className="border-t border-border-soft">
              <td className="h-9 px-2.5 text-foreground"><EditableText id={\`\${row.id}-name\`}>{row.name}</EditableText></td>
              <td className="h-9 px-2.5 text-right tabular-nums text-foreground"><EditableText id={\`\${row.id}-cost\`}>{row.cost}</EditableText></td>
              <td className="h-9 px-2.5 text-right tabular-nums text-fg-2"><EditableText id={\`\${row.id}-time\`}>{row.time}</EditableText></td>
              <td className="h-9 px-2.5">
                {row.pick && (
                  <span className="inline-flex h-4.5 items-center rounded-full bg-muted px-1.5 text-meta text-fg-2">
                    <EditableText id={\`\${row.id}-pick\`}>{row.pick}</EditableText>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
`;
};

const steps = (lang: Lang) => `import { Fragment, useState } from "react"
import { Check } from "lucide-react"
import { EditableText } from "@/components/ui/editable-text"
import { cn } from "@/lib/utils"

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
  const [current, setCurrent] = useState(1)
  const active = STEPS[current - 1]
  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex items-center gap-1.5">
        {STEPS.map((step, index) => {
          const n = index + 1
          const isCurrent = n === current
          const past = n < current
          return (
            <Fragment key={step.id}>
              <button type="button" aria-current={isCurrent ? "step" : undefined} onClick={() => setCurrent(n)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 transition-colors hover:bg-muted">
                <span className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full border text-meta tabular-nums transition-colors",
                  isCurrent || past ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground",
                )}>
                  {past ? <Check className="size-2.5" /> : n}
                </span>
                <span className={cn("whitespace-nowrap text-xs", isCurrent ? "font-semibold text-foreground" : "text-muted-foreground")}>
                  <EditableText id={\`\${step.id}-title\`}>{step.title}</EditableText>
                </span>
              </button>
              {index < STEPS.length - 1 && <span className={cn("h-px min-w-3 flex-1 transition-colors", past ? "bg-primary" : "bg-border")} />}
            </Fragment>
          )
        })}
      </div>
      <div key={active.id} className="module-swap rounded-lg bg-hover px-3 py-2.5 text-ui leading-prose text-fg-2">
        <EditableText id={\`\${active.id}-text\`}>{active.text}</EditableText>
      </div>
    </div>
  )
}
`;

const quiz = (lang: Lang) => {
  const data = pick(lang, {
    question: '去伏见稻荷，几点上山人最少？',
    options: [{ id: 'a', text: '早上七点前' }, { id: 'b', text: '中午' }, { id: 'c', text: '下午三点' }],
    answer: 'a',
    right: '答对了。七点前上山，千本鸟居几乎没人。', wrong: '再想想。中午和下午正是旅行团最多的时候。',
  }, {
    question: 'When is Fushimi Inari least crowded?',
    options: [{ id: 'a', text: 'Before 7 am' }, { id: 'b', text: 'Noon' }, { id: 'c', text: '3 pm' }],
    answer: 'a',
    right: 'Correct. Before 7 am the gates are nearly empty.', wrong: 'Not quite. Noon and afternoon bring the tour groups.',
  });
  return `import { useState } from "react"
import { Check } from "lucide-react"
import { EditableText } from "@/components/ui/editable-text"
import { cn } from "@/lib/utils"

const QUIZ = ${json(data)}
const LETTERS = "ABCDEFGH"

export default function Quiz() {
  // 选的答案不保存：每次打开重新做
  const [picked, setPicked] = useState<string | null>(null)
  const correct = picked === QUIZ.answer
  return (
    <div className="flex flex-col gap-2.5 py-2">
      <p className="text-ui font-semibold text-foreground"><EditableText id="question">{QUIZ.question}</EditableText></p>
      <div role="radiogroup" className="flex flex-col gap-1.5">
        {QUIZ.options.map((option, index) => {
          const chosen = picked === option.id
          const right = option.id === QUIZ.answer
          return (
            <button key={option.id} type="button" role="radio" aria-checked={chosen} onClick={() => setPicked(option.id)}
              className={cn(
                "flex h-8 w-full items-center gap-2 rounded-md border px-2.5 text-left text-ui transition-colors",
                !chosen && "border-border bg-background text-foreground hover:border-fg-4",
                chosen && right && "border-primary bg-hover text-foreground",
                chosen && !right && "border-destructive bg-hover text-muted-foreground",
              )}>
              <span className="w-3.5 shrink-0 text-meta text-muted-foreground">{LETTERS[index]}</span>
              <span className="min-w-0 flex-1"><EditableText id={\`\${option.id}-text\`}>{option.text}</EditableText></span>
              {chosen && right && <Check className="module-stamp size-3 shrink-0 text-success" />}
            </button>
          )
        })}
      </div>
      {picked && (
        <p key={picked} className="module-rise flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className={cn("size-1.5 shrink-0 rounded-full", correct ? "bg-success" : "bg-destructive")} />
          {correct
            ? <EditableText id="right">{QUIZ.right}</EditableText>
            : <EditableText id="wrong">{QUIZ.wrong}</EditableText>}
        </p>
      )}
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
import { EditableText } from "@/components/ui/editable-text"

export default function Takeaway() {
  return (
    <div className="my-2 flex gap-2.5 rounded-lg border border-border-soft bg-hover px-3.5 py-3">
      <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-ui font-semibold text-foreground"><EditableText id="title">${data.title}</EditableText></p>
        <p className="text-ui leading-prose text-fg-2"><EditableText id="text">${data.text}</EditableText></p>
      </div>
    </div>
  )
}
`;
};

const faq = (lang: Lang) => `import { useState } from "react"
import { Plus } from "lucide-react"
import { EditableText } from "@/components/ui/editable-text"
import { cn } from "@/lib/utils"

const ITEMS = ${json(pick(lang, [
  { id: 'a', q: '要不要提前订门票？', a: '大部分寺庙现场买就行，热门的特别展要提前订。' },
  { id: 'b', q: '下雨天去哪？', a: '博物馆、锦市场，或者找一家咖啡馆坐一下午。' },
  { id: 'c', q: '交通卡买哪种？', a: '只在京都市内转，买一日券就够；要去大阪、奈良再考虑周游卡。' },
], [
  { id: 'a', q: 'Do I need tickets in advance?', a: 'Most temples sell at the gate; special exhibitions need booking.' },
  { id: 'b', q: 'What if it rains?', a: 'Museums, Nishiki Market, or a long afternoon in a cafe.' },
  { id: 'c', q: 'Which transit pass should I get?', a: 'A one-day city pass covers Kyoto; consider a regional pass only for Osaka or Nara.' },
]))}

export default function Faq() {
  // 默认展开第一条；开合不保存
  const [open, setOpen] = useState<string[]>([ITEMS[0].id])
  const toggle = (id: string) => setOpen(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  return (
    <div className="flex flex-col gap-1 py-2">
      {ITEMS.map(item => {
        const expanded = open.includes(item.id)
        return (
          <div key={item.id} className={cn("rounded-lg border transition-colors", expanded ? "border-border-soft bg-hover" : "border-transparent")}>
            <button type="button" aria-expanded={expanded} onClick={() => toggle(item.id)}
              className={cn(
                "flex min-h-9 w-full items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-ui text-foreground transition-colors",
                !expanded && "hover:bg-muted",
              )}>
              <span className="min-w-0"><EditableText id={\`\${item.id}-q\`}>{item.q}</EditableText></span>
              <Plus className={cn(
                "size-3 shrink-0 text-muted-foreground transition-transform duration-300 ease-[cubic-bezier(.22,1,.36,1)] motion-reduce:transition-none",
                expanded && "rotate-45",
              )} />
            </button>
            {expanded && (
              <div className="module-rise px-3 pb-3 text-ui leading-prose text-fg-2">
                <EditableText id={\`\${item.id}-a\`}>{item.a}</EditableText>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
`;

const bars = (lang: Lang) => {
  const data = pick(lang, {
    title: '第二天花得最多',
    text: '主要是交通和门票。单位：元',
    label: '花费（元）',
    rows: [{ day: '第一天', cost: 620 }, { day: '第二天', cost: 980 }, { day: '第三天', cost: 540 }, { day: '第四天', cost: 410 }],
  }, {
    title: 'Day 2 cost the most',
    text: 'Mostly transport and tickets. In US dollars.',
    label: 'Cost ($)',
    rows: [{ day: 'Day 1', cost: 88 }, { day: 'Day 2', cost: 140 }, { day: 'Day 3', cost: 76 }, { day: 'Day 4', cost: 58 }],
  });
  return `import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis } from "recharts"
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart"
import { EditableText } from "@/components/ui/editable-text"

const DATA = ${json(data.rows)}
const CONFIG = { cost: { label: ${JSON.stringify(data.label)}, color: "var(--chart-1)" } } satisfies ChartConfig
// 最高的那根用 primary 突出，其余浅灰
const TOP = Math.max(...DATA.map(row => row.cost))

export default function Bars() {
  return (
    <div className="flex flex-col gap-3.5 py-2">
      <div className="flex flex-col gap-0.5">
        <p className="text-ui font-semibold text-foreground"><EditableText id="title">${data.title}</EditableText></p>
        <p className="text-xs text-muted-foreground"><EditableText id="text">${data.text}</EditableText></p>
      </div>
      <ChartContainer config={CONFIG} className="h-[180px] w-full text-meta">
        <BarChart data={DATA} accessibilityLayer margin={{ top: 20 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
          <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
          <Bar dataKey="cost" fill="var(--color-cost)" radius={[4, 4, 0, 0]} maxBarSize={44}>
            {DATA.map(row => <Cell key={row.day} fill={row.cost === TOP ? "var(--primary)" : "var(--color-cost)"} />)}
            <LabelList dataKey="cost" position="top" offset={6} className="fill-fg-2 tabular-nums" />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  )
}
`;
};

const metric = (lang: Lang) => {
  const data = pick(lang, { label: '行程完成度', delta: '还剩 2 项', value: 62 }, { label: 'Trip planned', delta: '2 left', value: 62 });
  return `import { EditableText } from "@/components/ui/editable-text"

const VALUE = ${data.value}

export default function Metric() {
  return (
    <div className="my-2 flex max-w-64 flex-col gap-2.5 rounded-lg border border-border-soft px-3.5 py-3">
      <p className="text-xs text-muted-foreground"><EditableText id="label">${data.label}</EditableText></p>
      <div className="flex items-baseline gap-2">
        <span className="text-base font-semibold tabular-nums text-foreground"><EditableText id="value">${data.value}%</EditableText></span>
        <span className="inline-flex h-4.5 items-center rounded-full bg-muted px-1.5 text-meta text-fg-2"><EditableText id="delta">${data.delta}</EditableText></span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-border">
        <div className="h-full rounded-full bg-primary" style={{ width: VALUE + "%" }} />
      </div>
    </div>
  )
}
`;
};

export const BUILTIN_COMPONENTS: readonly BuiltinComponent[] = [
  { id: 'timeline', version: 2, thumb: 'timeline', name: { zh: '时间线', en: 'Timeline' }, keywords: ['sjx', 'timeline', '历程', '日程'], code: timeline },
  { id: 'checklist', version: 2, thumb: 'checklist', name: { zh: '清单', en: 'Checklist' }, keywords: ['qd', 'todo', '待办', '勾选'], code: checklist },
  { id: 'compare-table', version: 2, thumb: 'table', name: { zh: '对比表', en: 'Comparison table' }, keywords: ['dbb', 'table', '表格', '对比'], code: table },
  { id: 'steps', version: 2, thumb: 'steps', name: { zh: '步骤', en: 'Steps' }, keywords: ['bz', 'stepper', '流程'], code: steps },
  { id: 'quiz', version: 2, thumb: 'quiz', name: { zh: '小测验', en: 'Quiz' }, keywords: ['csy', 'quiz', '测验', '问答'], code: quiz },
  { id: 'takeaway', version: 2, thumb: 'takeaway', name: { zh: '结论卡', en: 'Takeaway' }, keywords: ['jlk', 'alert', '要点', '提示'], code: takeaway },
  { id: 'faq', version: 2, thumb: 'faq', name: { zh: '折叠问答', en: 'FAQ' }, keywords: ['zdwd', 'faq', 'accordion', '问答'], code: faq },
  { id: 'bar-chart', version: 2, thumb: 'bars', name: { zh: '柱状图', en: 'Bar chart' }, keywords: ['zzt', 'chart', '图表'], code: bars },
  { id: 'metric', version: 2, thumb: 'metric', name: { zh: '指标卡', en: 'Metric card' }, keywords: ['zbk', 'metric', '进度', '数字'], code: metric },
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

/** 模块库「学习计划」组：@/components/plan 里的组件，插入时只写引用 */
export interface PlanComponent {
  /** @/components/plan 导出的组件名 */
  component: 'PlanOverview' | 'PlanUnits' | 'PlanCalendar' | 'UnitGoals' | 'UnitDeliverable';
  /** 引用代码里默认导出的函数名 */
  fn: string;
  /** 围栏 id 的基础名：页内已有就加 -2、-3 */
  id: string;
  thumb: ComponentThumb;
  name: { zh: string; en: string };
  permissions: ModulePermission[];
}

/** 学习计划组的搜索别名（每个组件都认） */
export const PLAN_KEYWORDS = ['xxjh', '学习', '计划', 'plan', '进度'];

export const PLAN_COMPONENTS: readonly PlanComponent[] = [
  { component: 'PlanOverview', fn: 'Overview', id: 'overview', thumb: 'plan-overview', name: { zh: '学习总览', en: 'Study overview' }, permissions: ['data'] },
  { component: 'PlanUnits', fn: 'Units', id: 'units', thumb: 'plan-units', name: { zh: '单元列表', en: 'Units' }, permissions: ['data'] },
  { component: 'PlanCalendar', fn: 'Calendar', id: 'calendar', thumb: 'plan-calendar', name: { zh: '学习月历', en: 'Study calendar' }, permissions: ['data'] },
  { component: 'UnitGoals', fn: 'Goals', id: 'goals', thumb: 'plan-goals', name: { zh: '学习目标', en: 'Learning goals' }, permissions: ['data'] },
  { component: 'UnitDeliverable', fn: 'Deliverable', id: 'deliverable', thumb: 'plan-deliverable', name: { zh: '交付', en: 'Deliverable' }, permissions: ['files', 'data', 'assistant'] },
];

/** 引用代码：只 import 这一个组件、原样渲染。单元页的两个组件不写 unit，按所在页面找单元 */
export function planModuleCode(item: PlanComponent): string {
  return `import { ${item.component} } from "@/components/plan"

export default function ${item.fn}() {
  return <${item.component} />
}`;
}

/** 插入用的节点属性；takenIds 是本页已有的模块 id，id 撞了就加 -2、-3 */
export function planModuleAttrs(item: PlanComponent, lang: Lang, takenIds: Iterable<string>): Record<string, unknown> {
  const taken = new Set(takenIds);
  let id = item.id;
  for (let n = 2; taken.has(id); n++) id = `${item.id}-${n}`;
  return {
    version: 1,
    title: item.name[lang],
    format: 'react',
    code: planModuleCode(item),
    layout: 'block',
    width: 100,
    id,
    permissions: [...item.permissions],
  };
}
