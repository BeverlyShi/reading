/**
 * modulePlanKit — 模块沙箱里的「学习 / 研究计划」组件（import 路径 @/components/plan）。
 *
 * 只进隔离 iframe 的 bundle：数据全走 @/lib/reading-app 的主题共享数据，不碰 app 的 service、store。
 * 页面里的模块只写几行引用（<PlanOverview />、<UnitDeliverable unit="u1" />），代码跟着 app 升级；
 * 用户让助手改样式时，助手才把自己的实现写进模块。
 *
 * 两份共享数据（都在 <主题>/.data/ 下）：
 * - plan：助手按「学习计划制定」技能写的计划（开始日期、每周小时、单元与目标）。用户在日历里改开始日期 / 每周小时也写这里。
 * - progress：学习进度，平铺的键：manual-<单元> 自己标完成、quiz-<单元> 出题任务、grade-<单元> 批改任务。
 *   quiz- / grade- 由 assistant.run 写入 { status: 'running' | 'done' | 'failed', result?, error?, startedAt?, finishedAt? }。
 *
 * 单元按周对齐：每个单元从新的一周开始，占 ceil(预计小时 / 每周小时) 周。
 */
import * as React from 'react';
import { CalendarDays, Check, ChevronLeft, ChevronRight, CircleDot, Clock, LoaderCircle } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

// ── 数据形状 ─────────────────────────────────────────────

export interface PlanGoal {
  id: string;
  text: string;
  /** 怎么算达到（验收方式），可选 */
  check?: string;
}

export type DeliverableKind = 'quiz' | 'homework' | 'notes';

export interface PlanUnit {
  id: string;
  title: string;
  /** 所属阶段（单元列表按它分组），可选 */
  stage?: string;
  /** 预计学习小时 */
  hours: number;
  /** 单元页，相对主题目录（如「01 基础/01 基础.md」）；还没拆出来的单元不写 */
  page?: string;
  goals?: PlanGoal[];
  deliverable?: { kind: DeliverableKind; text?: string };
}

export interface Plan {
  /** 开始日期 YYYY-MM-DD */
  startDate?: string;
  hoursPerWeek?: number;
  units?: PlanUnit[];
}

export interface TaskSlot {
  status: 'running' | 'done' | 'failed';
  taskId?: string;
  startedAt?: number;
  finishedAt?: number;
  result?: unknown;
  error?: string;
}

export type Progress = Record<string, unknown>;

export type UnitStatus = 'todo' | 'grading' | 'revise' | 'passed' | 'manual';

/** 后台任务超过这么久还在「进行中」，多半是 app 中途关了：当作失败 */
const STALE_TASK_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ── 中英文案（沙箱读不到 app 的 i18n） ─────────────────────

const TEXTS = {
  zh: {
    empty: '还没有学习计划。让助手按「学习计划制定」帮你做一份。', // i18n-exception: 沙箱隔离 iframe 读不到 app 的 i18n，自带中英对照表
    doneOf: (done: number, total: number) => `已完成 ${done} / ${total} 个单元`, // i18n-exception: 同上
    startOn: (date: string) => `${date}开始`, // i18n-exception: 同上
    perWeek: (hours: number) => `每周 ${hours} 小时`, // i18n-exception: 同上
    span: (weeks: number, end: string) => `共 ${weeks} 周 · 预计 ${end}学完`, // i18n-exception: 同上
    thisWeek: (week: number) => `第 ${week} 周`, // i18n-exception: 同上
    notStarted: '还没开始', // i18n-exception: 同上
    allDone: '全部学完了', // i18n-exception: 同上
    now: '现在学', // i18n-exception: 同上
    study: '去学习', // i18n-exception: 同上
    notSplit: '快学到时让助手拆这一单元', // i18n-exception: 同上
    weeks: (a: number, b: number) => (a === b ? `第 ${a} 周` : `第 ${a}–${b} 周`), // i18n-exception: 同上
    monthTitle: (y: number, m: number) => `${y}年${m + 1}月`, // i18n-exception: 同上
    weekdays: ['一', '二', '三', '四', '五', '六', '日'], // i18n-exception: 同上
    startLabel: '开始日期', // i18n-exception: 同上
    hoursLabel: '每周小时', // i18n-exception: 同上
    date: (d: Date) => `${d.getMonth() + 1}月${d.getDate()}日`, // i18n-exception: 同上
    status: { todo: '未完成', grading: '批改中', revise: '需要修改', passed: '通过', manual: '手动完成' }, // i18n-exception: 同上
    kind: { quiz: '自测', homework: '作业', notes: '笔记' }, // i18n-exception: 同上
    deliverable: '交付', // i18n-exception: 同上
    takeQuiz: '去测试', // i18n-exception: 同上
    submit: '交给助手批改', // i18n-exception: 同上
    resubmit: '再交一次', // i18n-exception: 同上
    appeal: '我觉得我对了', // i18n-exception: 同上
    markDone: '自己标完成', // i18n-exception: 同上
    undoManual: '撤销', // i18n-exception: 同上
    quizRunning: '助手在出题，题目好了会显示在这里，可以先离开这一页。', // i18n-exception: 同上
    gradeRunning: '助手在批改，结果会显示在这里，可以先离开这一页。', // i18n-exception: 同上
    stale: '任务没有完成，可能中途关了 app。', // i18n-exception: 同上
    answerHint: '写下你的回答', // i18n-exception: 同上
    homeworkHint: '作业或笔记写在单独的页面里，链接到本页后交给助手批改。', // i18n-exception: 同上
    appealHint: '助手可能判错了。确认自己已经掌握，就直接标完成。', // i18n-exception: 同上
    passedNote: '这一单元算完成了。', // i18n-exception: 同上
    manualNote: '你自己标了完成。', // i18n-exception: 同上
    noUnit: (id: string) => `计划里没有单元「${id}」`, // i18n-exception: 同上
    quizTask: (title: string, page: string) => // i18n-exception: 同上
      `为学习单元「${title}」出 3–5 道自测题。先读单元页「${page}」（相对主题目录），再读页里列出、已经导入主题的学习材料；没导入的只按学习目标出。` + // i18n-exception: 同上
      '题目考理解和运用，不考死记，以简答为主。最后只输出一个 JSON：{"questions":[{"id":"q1","q":"题目"}]}', // i18n-exception: 同上
    gradeTask: (title: string, page: string, quiz: boolean) => // i18n-exception: 同上
      `批改学习单元「${title}」的交付。` + // i18n-exception: 同上
      (quiz // i18n-exception: 同上
        ? '题目和回答在 input 里，按学习目标判断每题是否答到点子上。' // i18n-exception: 同上
        : `只读单元页「${page}」（相对主题目录）和它用链接指向的作业、笔记页面，按学习目标和验收方式判断是否达标；笔记只提意见。` + // i18n-exception: 同上
          '单元页没有链接任何作业或笔记，就直接判 revise，summary 写「还没有交付：在单元文件夹里新建一页写好，再把链接贴到单元页」，不要去主题或资料库的别处找。') + // i18n-exception: 同上
      '标准：抓住要点就算对，不抠措辞。最后只输出一个 JSON：{"verdict":"pass" 或 "revise","summary":"一句话结论","comments":["具体哪里要改、怎么改"]}', // i18n-exception: 同上
  },
  en: {
    empty: 'No study plan yet. Ask the assistant to make one with the study-planning skill.',
    doneOf: (done: number, total: number) => `${done} of ${total} units done`,
    startOn: (date: string) => `Starts ${date}`,
    perWeek: (hours: number) => `${hours} h / week`,
    span: (weeks: number, end: string) => `${weeks} weeks · done by ${end}`,
    thisWeek: (week: number) => `Week ${week}`,
    notStarted: 'Not started',
    allDone: 'All done',
    now: 'Now',
    study: 'Study',
    notSplit: 'Ask the assistant to plan this unit when you get close',
    weeks: (a: number, b: number) => (a === b ? `Week ${a}` : `Weeks ${a}–${b}`),
    monthTitle: (y: number, m: number) => new Date(y, m, 1).toLocaleDateString('en', { year: 'numeric', month: 'long' }),
    weekdays: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
    startLabel: 'Start date',
    hoursLabel: 'Hours per week',
    date: (d: Date) => d.toLocaleDateString('en', { month: 'short', day: 'numeric' }),
    status: { todo: 'To do', grading: 'Grading', revise: 'Needs work', passed: 'Passed', manual: 'Marked done' },
    kind: { quiz: 'Self-test', homework: 'Homework', notes: 'Notes' },
    deliverable: 'Deliverable',
    takeQuiz: 'Take the test',
    submit: 'Send for grading',
    resubmit: 'Submit again',
    appeal: 'I think I got it',
    markDone: 'Mark as done',
    undoManual: 'Undo',
    quizRunning: 'The assistant is writing questions. They\'ll show up here; you can leave this page.',
    gradeRunning: 'The assistant is grading. The result will show up here; you can leave this page.',
    stale: 'The task didn\'t finish. The app may have been closed.',
    answerHint: 'Your answer',
    homeworkHint: 'Write homework or notes on their own page, link it here, then send it for grading.',
    appealHint: 'The assistant may be wrong. If you\'re sure you\'ve got it, mark it done.',
    passedNote: 'This unit is done.',
    manualNote: 'You marked this done.',
    noUnit: (id: string) => `No unit "${id}" in the plan`,
    quizTask: (title: string, page: string) =>
      `Write 3–5 self-test questions for the study unit "${title}". Read the unit page "${page}" (relative to the topic folder) first, then the study materials it lists that are already imported into the topic; for ones not imported, go by the learning goals. `
      + 'Test understanding and use, not recall; mostly short answers. End with only one JSON: {"questions":[{"id":"q1","q":"question"}]}',
    gradeTask: (title: string, page: string, quiz: boolean) =>
      `Grade the deliverable for the study unit "${title}". `
      + (quiz
        ? 'The questions and answers are in input; judge each answer against the learning goals. '
        : `Read only the unit page "${page}" (relative to the topic folder) and the homework or notes pages it links to; judge against the goals and how they're checked. For notes, only give feedback. `
          + 'If the unit page links no homework or notes, answer verdict "revise" with summary "Nothing submitted yet: write it on a new page in the unit folder and link it from the unit page" — don\'t search elsewhere in the topic or library. ')
      + 'An answer that gets the key points is right; don\'t nitpick wording. End with only one JSON: {"verdict":"pass" or "revise","summary":"one-line verdict","comments":["what to fix and how"]}',
  },
};

type Texts = typeof TEXTS.zh;

function texts(): Texts {
  const boot = document.querySelector<HTMLScriptElement>('script[data-token]');
  return (boot?.dataset.lang === 'en' ? TEXTS.en : TEXTS.zh) as Texts;
}

// ── 共享数据 ─────────────────────────────────────────────

interface ModuleContext { page: string; topic: string | null; id: string | null }

function app() {
  return window.readingModule as unknown as {
    call: (action: string, params?: unknown) => Promise<unknown>;
    getContext: () => ModuleContext;
  };
}

const reportError = (error: unknown) =>
  window.dispatchEvent(new ErrorEvent('error', { message: error instanceof Error ? error.message : String(error) }));

/** 和 @/lib/reading-app 的 useTopicData 同一套：首次读、订阅广播、整体写回；外加「读到了没有」 */
function useData<T extends object>(name: string, initial: T) {
  const initialRef = React.useRef(initial);
  const [state, setState] = React.useState<{ value: T; loaded: boolean }>({ value: initial, loaded: false });
  const latest = React.useRef(initial);
  React.useEffect(() => {
    let alive = true;
    const apply = (next: unknown) => {
      if (!alive) return;
      const value = next && typeof next === 'object' && !Array.isArray(next) ? next as T : initialRef.current;
      latest.current = value;
      setState({ value, loaded: true });
    };
    const onData = (event: Event) => {
      const detail = (event as CustomEvent<{ name: string; value: unknown }>).detail;
      if (detail?.name === name) apply(detail.value);
    };
    window.addEventListener('reading:data', onData);
    app().call('data.read', { name }).then(apply, error => {
      if (alive) setState(prev => ({ ...prev, loaded: true }));
      reportError(error);
    });
    return () => {
      alive = false;
      window.removeEventListener('reading:data', onData);
    };
  }, [name]);
  const update = React.useCallback(async (fn: (previous: T) => T) => {
    const previous = latest.current;
    const next = fn(previous);
    latest.current = next;
    setState({ value: next, loaded: true });
    try {
      await app().call('data.write', { name, value: next });
    } catch (error) {
      if (latest.current === next) {
        latest.current = previous;
        setState({ value: previous, loaded: true });
      }
      reportError(error);
    }
  }, [name]);
  return [state.value, update, state.loaded] as const;
}

/** 计划、进度和按周排出来的日程 */
export function usePlan() {
  const [plan, setPlan, planLoaded] = useData<Plan>('plan', {});
  const [progress, setProgress, progressLoaded] = useData<Progress>('progress', {});
  const schedule = React.useMemo(() => planSchedule(plan), [plan]);
  return { plan, setPlan, progress, setProgress, schedule, loaded: planLoaded && progressLoaded };
}

// ── 计算 ─────────────────────────────────────────────────

function parseDate(iso: string | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function isoOf(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 那一天所在那周的周一 */
export function mondayOf(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export interface ScheduledUnit {
  unit: PlanUnit;
  /** 第几周开始、第几周结束（从 1 数） */
  startWeek: number;
  endWeek: number;
}

export interface Schedule {
  units: ScheduledUnit[];
  totalWeeks: number;
  /** 第 1 周的周一；没有开始日期为 null */
  monday: Date | null;
}

/** 单元按周对齐：每个单元从新的一周开始，占 ceil(小时 / 每周小时) 周 */
export function planSchedule(plan: Plan): Schedule {
  const perWeek = Math.max(1, Number(plan.hoursPerWeek) || 1);
  const start = parseDate(plan.startDate);
  let week = 1;
  const units = (plan.units ?? []).map(unit => {
    const span = Math.max(1, Math.ceil((Number(unit.hours) || 0) / perWeek));
    const item = { unit, startWeek: week, endWeek: week + span - 1 };
    week += span;
    return item;
  });
  return { units, totalWeeks: week - 1, monday: start ? mondayOf(start) : null };
}

/** 今天是第几周（还没开始为 0） */
export function weekOfToday(schedule: Schedule, today = new Date()): number {
  if (!schedule.monday) return 0;
  const diff = Math.floor((mondayOf(today).getTime() - schedule.monday.getTime()) / DAY_MS);
  return diff < 0 ? 0 : Math.round(diff / 7) + 1;
}

function slot(progress: Progress, key: string): TaskSlot | null {
  const value = progress[key];
  if (!value || typeof value !== 'object') return null;
  const s = value as TaskSlot;
  if (s.status === 'running' && s.startedAt && Date.now() - s.startedAt > STALE_TASK_MS) {
    return { ...s, status: 'failed', error: texts().stale };
  }
  return s;
}

interface Grade { verdict: 'pass' | 'revise'; summary?: string; comments?: string[] }

function gradeOf(s: TaskSlot | null): Grade | null {
  if (s?.status !== 'done' || !s.result || typeof s.result !== 'object') return null;
  const r = s.result as Partial<Grade>;
  if (r.verdict !== 'pass' && r.verdict !== 'revise') return null;
  return {
    verdict: r.verdict,
    summary: typeof r.summary === 'string' ? r.summary : undefined,
    comments: Array.isArray(r.comments) ? r.comments.filter((c): c is string => typeof c === 'string') : [],
  };
}

export function unitStatus(unitId: string, progress: Progress): UnitStatus {
  if (progress[`manual-${unitId}`]) return 'manual';
  const s = slot(progress, `grade-${unitId}`);
  if (s?.status === 'running') return 'grading';
  const grade = gradeOf(s);
  if (grade?.verdict === 'pass') return 'passed';
  if (grade?.verdict === 'revise') return 'revise';
  return 'todo';
}

const isDone = (status: UnitStatus) => status === 'passed' || status === 'manual';

// ── 小件 ─────────────────────────────────────────────────

const STATUS_CLASS: Record<UnitStatus, string> = {
  todo: 'text-muted-foreground',
  grading: 'text-muted-foreground',
  revise: 'text-warning',
  passed: 'text-success',
  manual: 'text-success',
};

function StatusIcon({ status, current }: { status: UnitStatus; current?: boolean }) {
  if (isDone(status)) return <Check className="size-3.5 shrink-0 text-success" />;
  if (status === 'grading') return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />;
  if (current || status === 'revise') return <CircleDot className={cn('size-3.5 shrink-0', status === 'revise' ? 'text-warning' : 'text-primary')} />;
  return <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center"><span className="size-1.5 rounded-full bg-border" /></span>;
}

function openPage(path: string) {
  app().call('page.open', { path }).catch(reportError);
}

function Empty() {
  return <p className="py-2 text-ui text-muted-foreground">{texts().empty}</p>;
}

// ── 总览：进度 + 标签行 + 这周学什么 ─────────────────────────

export function PlanOverview() {
  const t = texts();
  const { plan, setPlan, progress, schedule, loaded } = usePlan();
  const [open, setOpen] = React.useState(false);
  if (!loaded) return <div className="h-16" />;
  if (!schedule.units.length) return <Empty />;

  const statuses = schedule.units.map(s => unitStatus(s.unit.id, progress));
  const done = statuses.filter(isDone).length;
  const total = schedule.units.length;
  const currentIndex = statuses.findIndex(s => !isDone(s));
  const current = currentIndex >= 0 ? schedule.units[currentIndex] : null;
  const week = weekOfToday(schedule);
  const end = schedule.monday ? addDays(schedule.monday, schedule.totalWeeks * 7 - 1) : null;

  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-ui font-semibold">{t.doneOf(done, total)}</span>
          {week > 0 && <span className="text-meta text-muted-foreground tabular-nums">{t.thisWeek(week)}</span>}
        </div>
        <Progress value={total ? Math.round((done / total) * 100) : 0} />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(v => !v)}>
          <CalendarDays data-icon="inline-start" className="size-3" />
          {schedule.monday ? t.startOn(t.date(parseDate(plan.startDate) ?? schedule.monday)) : t.notStarted}
        </Button>
        <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(v => !v)}>
          <Clock data-icon="inline-start" className="size-3" />
          {t.perWeek(Math.max(1, Number(plan.hoursPerWeek) || 1))}
        </Button>
        {end && <span className="px-1 text-meta text-muted-foreground">{t.span(schedule.totalWeeks, t.date(end))}</span>}
      </div>

      {open && (
        <div className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-meta text-muted-foreground">
              {t.startLabel}
              <Input type="date" className="w-40" value={plan.startDate ?? ''}
                onChange={e => {
                  const value = e.target.value;
                  if (parseDate(value)) setPlan(prev => ({ ...prev, startDate: value }));
                }} />
            </label>
            <label className="flex flex-col gap-1 text-meta text-muted-foreground">
              {t.hoursLabel}
              <Input type="number" min={1} max={80} className="w-24" value={String(plan.hoursPerWeek ?? '')}
                onChange={e => {
                  const value = Math.round(Number(e.target.value));
                  if (value >= 1 && value <= 80) setPlan(prev => ({ ...prev, hoursPerWeek: value }));
                }} />
            </label>
          </div>
          <PlanCalendarView schedule={schedule} statuses={statuses} currentIndex={currentIndex} />
        </div>
      )}

      <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2">
        {current ? (
          <>
            <span className="shrink-0 text-meta text-muted-foreground">{t.now}</span>
            <span className="min-w-0 flex-1 truncate text-ui font-semibold">{current.unit.title}</span>
            <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{t.weeks(current.startWeek, current.endWeek)}</span>
            {current.unit.page
              ? <Button size="sm" onClick={() => openPage(current.unit.page!)}>{t.study}</Button>
              : <span className="shrink-0 text-meta text-muted-foreground">{t.notSplit}</span>}
          </>
        ) : (
          <span className="flex items-center gap-1.5 text-ui"><Check className="size-3.5 text-success" />{t.allDone}</span>
        )}
      </div>
    </div>
  );
}

// ── 单元列表 ─────────────────────────────────────────────

export function PlanUnits() {
  const t = texts();
  const { progress, schedule, loaded } = usePlan();
  if (!loaded) return <div className="h-16" />;
  if (!schedule.units.length) return <Empty />;
  const statuses = schedule.units.map(s => unitStatus(s.unit.id, progress));
  const currentIndex = statuses.findIndex(s => !isDone(s));

  const groups: { stage: string; items: number[] }[] = [];
  schedule.units.forEach((s, i) => {
    const stage = s.unit.stage ?? '';
    const last = groups[groups.length - 1];
    if (last && last.stage === stage) last.items.push(i);
    else groups.push({ stage, items: [i] });
  });

  return (
    <div className="flex flex-col gap-3 py-2">
      {groups.map((group, gi) => (
        <div key={gi} className="flex flex-col gap-0.5">
          {group.stage && <p className="px-2 pb-1 text-meta font-semibold text-muted-foreground">{group.stage}</p>}
          {group.items.map(i => {
            const { unit, startWeek, endWeek } = schedule.units[i];
            const status = statuses[i];
            const current = i === currentIndex;
            return (
              <div key={unit.id} className={cn('flex items-center gap-2 rounded-md px-2 py-1.5', current && 'bg-muted')}>
                <StatusIcon status={status} current={current} />
                <span className={cn('min-w-0 flex-1 truncate text-ui', current && 'font-semibold')}>{unit.title}</span>
                {unit.deliverable && <Badge variant="outline">{t.kind[unit.deliverable.kind] ?? unit.deliverable.kind}</Badge>}
                {status !== 'todo' && <span className={cn('shrink-0 text-meta', STATUS_CLASS[status])}>{t.status[status]}</span>}
                <span className="w-16 shrink-0 text-right text-meta text-muted-foreground tabular-nums">{t.weeks(startWeek, endWeek)}</span>
                {unit.page
                  ? <Button variant={current ? 'default' : 'ghost'} size="sm" onClick={() => openPage(unit.page!)}>{t.study}</Button>
                  : <span className="w-[52px] shrink-0" />}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ── 按周月历 ─────────────────────────────────────────────

export function PlanCalendar() {
  const { progress, schedule, loaded } = usePlan();
  if (!loaded) return <div className="h-16" />;
  if (!schedule.units.length || !schedule.monday) return <Empty />;
  const statuses = schedule.units.map(s => unitStatus(s.unit.id, progress));
  return <div className="py-2"><PlanCalendarView schedule={schedule} statuses={statuses} currentIndex={statuses.findIndex(s => !isDone(s))} /></div>;
}

function PlanCalendarView({ schedule, statuses, currentIndex }: { schedule: Schedule; statuses: UnitStatus[]; currentIndex: number }) {
  const t = texts();
  const first = schedule.monday ?? mondayOf(new Date());
  const today = new Date();
  const initial = today >= first ? today : first;
  const [month, setMonth] = React.useState({ y: initial.getFullYear(), m: initial.getMonth() });
  const shift = (delta: number) => setMonth(({ y, m }) => {
    const d = new Date(y, m + delta, 1);
    return { y: d.getFullYear(), m: d.getMonth() };
  });

  // 这个月涉及的周：从 1 号所在周的周一，到月底所在周
  const monthStart = new Date(month.y, month.m, 1);
  const monthEnd = new Date(month.y, month.m + 1, 0);
  const rows: Date[] = [];
  for (let d = mondayOf(monthStart); d <= monthEnd; d = addDays(d, 7)) rows.push(d);
  const todayIso = isoOf(today);

  const unitOfWeek = (monday: Date) => {
    if (!schedule.monday) return -1;
    const week = Math.round((monday.getTime() - schedule.monday.getTime()) / DAY_MS / 7) + 1;
    return schedule.units.findIndex(s => week >= s.startWeek && week <= s.endWeek);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-ui font-semibold tabular-nums">{t.monthTitle(month.y, month.m)}</span>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" onClick={() => shift(-1)}><ChevronLeft className="size-3.5" /></Button>
          <Button variant="ghost" size="icon-sm" onClick={() => shift(1)}><ChevronRight className="size-3.5" /></Button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-px text-center text-meta text-muted-foreground">
        {t.weekdays.map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div className="flex flex-col gap-1.5">
        {rows.map(monday => {
          const index = unitOfWeek(monday);
          const status = index >= 0 ? statuses[index] : null;
          return (
            <div key={isoOf(monday)} className="flex flex-col gap-0.5">
              <div className="grid grid-cols-7 gap-px text-center text-meta tabular-nums">
                {Array.from({ length: 7 }, (_, i) => {
                  const day = addDays(monday, i);
                  const inMonth = day.getMonth() === month.m;
                  return (
                    <span key={i} className={cn(
                      'mx-auto flex size-5 items-center justify-center rounded-full',
                      !inMonth && 'text-fg-5',
                      isoOf(day) === todayIso && 'bg-primary text-primary-foreground',
                    )}>{day.getDate()}</span>
                  );
                })}
              </div>
              <div className={cn(
                'h-4 truncate rounded-sm px-1.5 text-tiny leading-4',
                index < 0 && 'bg-transparent',
                index >= 0 && status && isDone(status) && 'bg-success/10 text-success',
                index >= 0 && status === 'revise' && 'bg-warning/10 text-warning',
                index >= 0 && index === currentIndex && status !== 'revise' && 'bg-primary text-primary-foreground',
                index >= 0 && index > currentIndex && currentIndex >= 0 && 'bg-muted text-muted-foreground',
              )}>
                {index >= 0 ? schedule.units[index].unit.title : ''}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 单元页：学习目标 ─────────────────────────────────────

export function UnitGoals({ unit: unitId }: { unit: string }) {
  const t = texts();
  const { plan, loaded } = usePlan();
  if (!loaded) return <div className="h-10" />;
  const unit = plan.units?.find(u => u.id === unitId);
  if (!unit) return <p className="py-2 text-ui text-muted-foreground">{t.noUnit(unitId)}</p>;
  return (
    <ul className="flex flex-col gap-1.5 py-2">
      {(unit.goals ?? []).map(goal => (
        <li key={goal.id} className="flex items-start gap-2">
          <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground" />
          <span className="flex flex-col">
            <span className="text-ui">{goal.text}</span>
            {goal.check && <span className="text-meta text-muted-foreground">{goal.check}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ── 单元页：交付 ─────────────────────────────────────────

interface Question { id: string; q: string }

function questionsOf(s: TaskSlot | null): Question[] {
  if (s?.status !== 'done' || !s.result || typeof s.result !== 'object') return [];
  const list = (s.result as { questions?: unknown }).questions;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item, i) => {
    if (!item || typeof item !== 'object') return [];
    const q = (item as { q?: unknown }).q;
    const id = (item as { id?: unknown }).id;
    return typeof q === 'string' && q.trim() ? [{ id: typeof id === 'string' && id ? id : `q${i + 1}`, q }] : [];
  });
}

export function UnitDeliverable({ unit: unitId }: { unit: string }) {
  const t = texts();
  const { plan, progress, setProgress, loaded } = usePlan();
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  if (!loaded) return <div className="h-16" />;
  const unit = plan.units?.find(u => u.id === unitId);
  if (!unit) return <p className="py-2 text-ui text-muted-foreground">{t.noUnit(unitId)}</p>;

  const kind = unit.deliverable?.kind ?? 'quiz';
  const page = unit.page ?? app().getContext().page;
  const quiz = slot(progress, `quiz-${unitId}`);
  const grade = slot(progress, `grade-${unitId}`);
  const result = gradeOf(grade);
  const status = unitStatus(unitId, progress);
  const questions = questionsOf(quiz);
  const savedAnswers = (progress[`answers-${unitId}`] ?? {}) as Record<string, string>;
  const answerOf = (id: string) => answers[id] ?? savedAnswers[id] ?? '';

  const run = async (task: string, key: string, input: unknown) => {
    setBusy(true);
    setError('');
    try {
      await app().call('assistant.run', { task, input, writeTo: { data: 'progress', key } });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const unitInput = { unit: { id: unit.id, title: unit.title, goals: unit.goals ?? [], deliverable: unit.deliverable ?? null }, page };
  const takeQuiz = () => run(t.quizTask(unit.title, page), `quiz-${unitId}`, unitInput);
  const submit = async () => {
    if (kind === 'quiz' && questions.length) {
      const filled = Object.fromEntries(questions.map(q => [q.id, answerOf(q.id)]));
      await setProgress(prev => ({ ...prev, [`answers-${unitId}`]: filled }));
      await run(t.gradeTask(unit.title, page, true), `grade-${unitId}`, {
        ...unitInput,
        answers: questions.map(q => ({ id: q.id, question: q.q, answer: filled[q.id] })),
      });
    } else {
      await run(t.gradeTask(unit.title, page, false), `grade-${unitId}`, unitInput);
    }
  };
  const markDone = () => setProgress(prev => ({ ...prev, [`manual-${unitId}`]: { at: Date.now() } }));
  const undoManual = () => setProgress(prev => {
    const next = { ...prev };
    delete next[`manual-${unitId}`];
    return next;
  });

  const grading = grade?.status === 'running';
  const quizzing = quiz?.status === 'running';
  const canSubmit = !busy && !grading && !quizzing && (kind !== 'quiz' || (questions.length > 0 && questions.every(q => answerOf(q.id).trim())));

  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex items-center gap-2">
        <span className="text-ui font-semibold">{t.deliverable}</span>
        <Badge variant="outline">{t.kind[kind] ?? kind}</Badge>
        {status !== 'todo' && <span className={cn('text-meta', STATUS_CLASS[status])}>{t.status[status]}</span>}
      </div>
      {unit.deliverable?.text && <p className="text-ui text-muted-foreground">{unit.deliverable.text}</p>}

      {status === 'manual' && (
        <div className="flex items-center gap-2 rounded-lg bg-success/10 px-3 py-2 text-ui text-success">
          <Check className="size-3.5" />
          <span className="flex-1">{t.manualNote}</span>
          <Button variant="ghost" size="sm" onClick={undoManual}>{t.undoManual}</Button>
        </div>
      )}

      {status !== 'manual' && result?.verdict === 'pass' && (
        <div className="flex flex-col gap-1 rounded-lg bg-success/10 px-3 py-2">
          <span className="flex items-center gap-1.5 text-ui font-semibold text-success"><Check className="size-3.5" />{t.status.passed}</span>
          <span className="text-ui">{result.summary ?? t.passedNote}</span>
        </div>
      )}

      {status !== 'manual' && result?.verdict === 'revise' && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-warning/10 px-3 py-2">
          <span className="text-ui font-semibold text-warning">{t.status.revise}</span>
          {result.summary && <span className="text-ui">{result.summary}</span>}
          {!!result.comments?.length && (
            <ul className="flex list-disc flex-col gap-0.5 pl-4 text-ui">
              {result.comments.map((c, i) => <li key={i}>{c}</li>)}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="flex-1 text-meta text-muted-foreground">{t.appealHint}</span>
            <Button variant="ghost" size="sm" onClick={markDone}>{t.appeal} · {t.markDone}</Button>
          </div>
        </div>
      )}

      {kind === 'quiz' && status !== 'manual' && status !== 'passed' && (
        quizzing ? (
          <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />{t.quizRunning}</p>
        ) : questions.length > 0 && (
          <ol className="flex flex-col gap-3">
            {questions.map((q, i) => (
              <li key={q.id} className="flex flex-col gap-1.5">
                <span className="text-ui"><span className="tabular-nums text-muted-foreground">{i + 1}. </span>{q.q}</span>
                <textarea rows={3} placeholder={t.answerHint} value={answerOf(q.id)} disabled={grading}
                  onChange={e => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                  className="w-full resize-y rounded-md border bg-background px-2 py-1.5 text-ui outline-none focus-visible:ring-3 focus-visible:ring-ring/50" />
              </li>
            ))}
          </ol>
        )
      )}

      {kind !== 'quiz' && status === 'todo' && <p className="text-meta text-muted-foreground">{t.homeworkHint}</p>}

      {grading && <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />{t.gradeRunning}</p>}

      {(quiz?.status === 'failed' || grade?.status === 'failed') && (
        <p className="text-ui text-destructive">{grade?.status === 'failed' ? grade.error : quiz?.error}</p>
      )}
      {error && <p className="text-ui text-destructive">{error}</p>}

      {status !== 'manual' && status !== 'passed' && (
        <div className="flex flex-wrap gap-2">
          {kind === 'quiz' && (
            <Button variant={questions.length ? 'outline' : 'default'} size="sm" disabled={busy || quizzing || grading} onClick={takeQuiz}>
              {t.takeQuiz}
            </Button>
          )}
          {(kind !== 'quiz' || questions.length > 0) && (
            <Button size="sm" disabled={!canSubmit} onClick={submit}>{result ? t.resubmit : t.submit}</Button>
          )}
        </div>
      )}
    </div>
  );
}
