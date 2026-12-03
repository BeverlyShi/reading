/**
 * modulePlanKit — 模块沙箱里的「学习 / 研究计划」组件（import 路径 @/components/plan）。
 *
 * 只进隔离 iframe 的 bundle：数据全走 @/lib/reading-app 的主题共享数据，不碰 app 的 service、store。
 * 页面里的模块只写几行引用（<PlanOverview />、<UnitDeliverable />），代码跟着 app 升级；
 * 用户让助手改样式时，助手才把自己的实现写进模块。
 *
 * 一个主题里可以有几份计划，各装在一个计划文件夹里（学习指南在文件夹根，单元页在它的子文件夹里）。
 * 主题共享数据（都在 <主题>/.data/ 下）：
 * - plans：计划登记表 { plans: [{ id, folder }] }，folder 相对主题目录。组件从所在页面往上找，第一个登记过的计划文件夹
 *   就是自己的计划；一个都不在、主题里还有老结构（计划直接建在主题根）时读老的 plan / progress。
 * - plan-<id>：助手按「学习计划制定」技能写的计划（开始日期、每周小时、单元的目标与材料）。用户在日历里改开始日期 / 每周小时也写这里。
 *   单元「展开」= 写了目标和材料；没展开的只有标题和小时，点「展开」让助手补。
 * - progress-<id>：学习进度，只由 app 写，平铺的键：page-<单元> 单元页建在哪（点「去学习」时 app 按计划数据建）、
 *   manual-<单元> 自己标完成、quiz-<单元> 出题、grade-<单元> 批改（{ status: 'running' | 'done' | 'failed', result?, error?, … }）。
 *
 * 单元按周对齐：每个单元从新的一周开始，占 ceil(预计小时 / 每周小时) 周。
 */
import * as React from 'react';
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, LoaderCircle } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { buildUnitPageMarkdown, unitPageName, type PlanMaterial } from '@reading/core/planUnitPage';
import {
  LEGACY_PLAN_DATA, LEGACY_PROGRESS_DATA, PLAN_REGISTRY_DATA, parsePlanRegistry, planDataNames, planOfPage,
} from '@reading/core/wikiModuleSpec';

export type { PlanMaterial };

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
  /** 老数据：单元页，相对计划文件夹（如「01 基础/01 基础.md」；老结构相对主题目录）。新计划不写，单元页记在进度的 page-<单元> */
  page?: string;
  goals?: PlanGoal[];
  /** 学习材料（2–4 条一手来源）；单元页建好后以页面为准 */
  materials?: PlanMaterial[];
  /** 老数据：交付方式。新计划不写，进单元后由用户选 */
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
    empty: '这个主题还没有学习计划。在助手里输入 /学习计划 开始。', // i18n-exception: 沙箱隔离 iframe 读不到 app 的 i18n，自带中英对照表
    notUnitPage: '这一页不是学习计划里某个单元的页面', // i18n-exception: 同上
    doneOf: (done: number, total: number) => `已完成 ${done} / ${total} 个单元`, // i18n-exception: 同上
    progressLabel: (done: number, total: number) => `进度：已完成 ${done} / ${total} 个单元`, // i18n-exception: 同上
    startOn: (date: string) => `${date}开始`, // i18n-exception: 同上
    perWeek: (hours: number) => `每周 ${hours} 小时`, // i18n-exception: 同上
    endBy: (end: string) => `预计 ${end}学完`, // i18n-exception: 同上
    thisWeek: (week: number) => `第 ${week} 周`, // i18n-exception: 同上
    totalWeeks: (weeks: number) => `共 ${weeks} 周`, // i18n-exception: 同上
    notStarted: '还没开始', // i18n-exception: 同上
    allDone: '全部学完了', // i18n-exception: 同上
    now: '现在学', // i18n-exception: 同上
    study: '去学习', // i18n-exception: 同上
    expand: '展开', // i18n-exception: 同上
    expandStage: '展开这一阶段', // i18n-exception: 同上
    expandText: (label: string) => (label.startsWith('阶段') ? `展开${label}` : `展开「${label}」`), // i18n-exception: 同上
    notExpanded: '这一单元还没展开：让助手补上目标和材料', // i18n-exception: 同上
    nextNotExpanded: '下一阶段还没展开', // i18n-exception: 同上
    goalsTitle: '学习目标', // i18n-exception: 同上
    materialsTitle: '学习材料', // i18n-exception: 同上
    minutes: (n: number) => `约 ${n} 分钟`, // i18n-exception: 同上
    preview: (title: string) => `看看「${title}」学什么`, // i18n-exception: 同上
    weeks: (a: number, b: number) => (a === b ? `第 ${a} 周` : `第 ${a}–${b} 周`), // i18n-exception: 同上
    monthTitle: (y: number, m: number) => `${y} 年 ${m + 1} 月`, // i18n-exception: 同上
    prevMonth: '上个月', // i18n-exception: 同上
    nextMonth: '下个月', // i18n-exception: 同上
    weekdays: ['一', '二', '三', '四', '五', '六', '日'], // i18n-exception: 同上
    startLabel: '开始日期', // i18n-exception: 同上
    hoursLabel: '每周小时', // i18n-exception: 同上
    date: (d: Date) => `${d.getMonth() + 1} 月 ${d.getDate()} 日`, // i18n-exception: 同上
    status: { todo: '未交付', grading: '批改中', revise: '需要修改', passed: '通过', manual: '手动完成' }, // i18n-exception: 同上
    kind: { quiz: '自测', homework: '作业', notes: '笔记' }, // i18n-exception: 同上
    deliverLine: (kind: string, text: string) => `${kind}：${text}`, // i18n-exception: 同上
    checkLine: (check: string) => `怎么算做到：${check}`, // i18n-exception: 同上
    goalMet: '做到了', // i18n-exception: 同上
    deliverable: '交付', // i18n-exception: 同上
    takeQuiz: '去测试', // i18n-exception: 同上
    submit: '交给助手批改', // i18n-exception: 同上
    resubmit: '改完再交', // i18n-exception: 同上
    appeal: '我有不同意见', // i18n-exception: 同上
    undoManual: '撤销', // i18n-exception: 同上
    quizRunning: '助手在出题，题目好了会显示在这里，可以先离开这一页。', // i18n-exception: 同上
    stale: '任务没有完成，可能中途关了 app。', // i18n-exception: 同上
    answerHint: '写下你的回答', // i18n-exception: 同上
    homeworkHint: '作业或笔记写在单独的页面里，链接到本页后交给助手批改。', // i18n-exception: 同上
    appealHint: '助手可能判错了。确认自己已经掌握，就直接标完成。', // i18n-exception: 同上
    passedTitle: '通过了，这个单元算完成', // i18n-exception: 同上
    passedNote: '这一单元算完成了。', // i18n-exception: 同上
    gradedOn: (date: string) => `${date} · 助手批改`, // i18n-exception: 同上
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
    empty: 'This topic doesn\'t have a study plan yet. Type /study-plan in the assistant to start.',
    notUnitPage: 'This page isn\'t a unit page in the study plan',
    doneOf: (done: number, total: number) => `${done} of ${total} units done`,
    progressLabel: (done: number, total: number) => `Progress: ${done} of ${total} units done`,
    startOn: (date: string) => `Starts ${date}`,
    perWeek: (hours: number) => `${hours} h / week`,
    endBy: (end: string) => `Done by ${end}`,
    thisWeek: (week: number) => `Week ${week}`,
    totalWeeks: (weeks: number) => `${weeks} weeks`,
    notStarted: 'Not started',
    allDone: 'All done',
    now: 'Now',
    study: 'Study',
    expand: 'Expand',
    expandStage: 'Expand this stage',
    expandText: (label: string) => `Expand "${label}"`,
    notExpanded: 'Not expanded yet: ask the assistant to add goals and materials',
    nextNotExpanded: 'The next stage isn\'t expanded yet',
    goalsTitle: 'Learning goals',
    materialsTitle: 'Study materials',
    minutes: (n: number) => `about ${n} min`,
    preview: (title: string) => `What "${title}" covers`,
    weeks: (a: number, b: number) => (a === b ? `Week ${a}` : `Weeks ${a}–${b}`),
    monthTitle: (y: number, m: number) => new Date(y, m, 1).toLocaleDateString('en', { year: 'numeric', month: 'long' }),
    prevMonth: 'Previous month',
    nextMonth: 'Next month',
    weekdays: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
    startLabel: 'Start date',
    hoursLabel: 'Hours per week',
    date: (d: Date) => d.toLocaleDateString('en', { month: 'short', day: 'numeric' }),
    status: { todo: 'Not submitted', grading: 'Grading', revise: 'Needs work', passed: 'Passed', manual: 'Marked done' },
    kind: { quiz: 'Self-test', homework: 'Homework', notes: 'Notes' },
    deliverLine: (kind: string, text: string) => `${kind}: ${text}`,
    checkLine: (check: string) => `Counts as done when: ${check}`,
    goalMet: 'Done',
    deliverable: 'Deliverable',
    takeQuiz: 'Take the test',
    submit: 'Send for grading',
    resubmit: 'Revise and resubmit',
    appeal: 'I disagree',
    undoManual: 'Undo',
    quizRunning: 'The assistant is writing questions. They\'ll show up here; you can leave this page.',
    stale: 'The task didn\'t finish. The app may have been closed.',
    answerHint: 'Your answer',
    homeworkHint: 'Write homework or notes on their own page, link it here, then send it for grading.',
    appealHint: 'The assistant may be wrong. If you\'re sure you\'ve got it, mark it done.',
    passedTitle: 'Passed. This unit is done',
    passedNote: 'This unit is done.',
    gradedOn: (date: string) => `${date} · Graded by the assistant`,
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

function lang(): 'zh' | 'en' {
  const boot = document.querySelector<HTMLScriptElement>('script[data-token]');
  return boot?.dataset.lang === 'en' ? 'en' : 'zh';
}

function texts(): Texts {
  return TEXTS[lang()] as Texts;
}

// ── 共享数据 ─────────────────────────────────────────────

interface ModuleContext { page: string; topic: string | null; id: string | null }

function app() {
  return window.readingModule as unknown as {
    call: (action: string, params?: unknown) => Promise<unknown>;
    getContext: () => ModuleContext;
  };
}

const subscribeContext = (notify: () => void) => {
  window.addEventListener('reading:context', notify);
  return () => window.removeEventListener('reading:context', notify);
};

/** 模块所在页面（相对 wiki）与主题目录；页面改名时跟着变 */
function useModuleLocation(): { page: string; topic: string | null } {
  const page = React.useSyncExternalStore(subscribeContext, () => app().getContext().page);
  const topic = React.useSyncExternalStore(subscribeContext, () => app().getContext().topic);
  return { page, topic };
}

const pageKey = (rel: string) => (/\.md$/i.test(rel) ? rel : `${rel}.md`).toLowerCase();

/** 计划文件夹里的路径 → 相对主题目录（老结构 folder 为空，原样） */
export function pathInTopic(folder: string, path: string): string {
  const clean = path.replace(/^\/+/, '');
  return folder ? `${folder}/${clean}` : clean;
}

/** 单元页建在哪（相对计划文件夹）：进度里的 page-<单元>（app 建的），老数据看 unit.page；还没建为 null */
export function unitPagePath(unit: PlanUnit, progress: Progress): string | null {
  const entry = progress[`page-${unit.id}`];
  const page = entry && typeof entry === 'object' ? (entry as { page?: unknown }).page : null;
  if (typeof page === 'string' && page.trim()) return page;
  return unit.page?.trim() ? unit.page : null;
}

/** 单元展开了没有：写了目标和材料（老数据建过单元页的也算） */
export function isExpanded(unit: PlanUnit, progress: Progress): boolean {
  if (unitPagePath(unit, progress)) return true;
  return !!unit.goals?.length && !!unit.materials?.length;
}

/**
 * 当前页面是计划里哪个单元的单元页。上下文里的 page 相对 wiki 根（「主题/计划/01 基础/01 基础.md」），
 * 单元页路径相对计划文件夹（「01 基础/01 基础.md」；老结构 folder 为空、相对主题目录）：补上主题与计划文件夹再比，
 * 不分大小写、没写 .md 的补上。
 */
export function unitOfPage(plan: Plan, page: string, topic: string | null, folder = '', progress: Progress = {}): PlanUnit | null {
  if (!topic || !page) return null;
  const here = pageKey(page);
  return plan.units?.find(unit => {
    const path = unitPagePath(unit, progress);
    return !!path && pageKey(`${topic}/${pathInTopic(folder, path)}`) === here;
  }) ?? null;
}

const reportError = (error: unknown) =>
  window.dispatchEvent(new ErrorEvent('error', { message: error instanceof Error ? error.message : String(error) }));

/**
 * 和 @/lib/reading-app 的 useTopicData 同一套：首次读、订阅广播、整体写回；外加「读到了没有」。
 * name 为 null 时不读（还不知道读哪份）；name 变了从头读，读到之前不算 loaded（不拿上一份顶着）。
 */
function useData<T extends object>(name: string | null, initial: T) {
  const initialRef = React.useRef(initial);
  const [state, setState] = React.useState<{ name: string | null; value: T; loaded: boolean }>({ name: null, value: initial, loaded: false });
  const latest = React.useRef(initial);
  React.useEffect(() => {
    if (!name) return;
    let alive = true;
    latest.current = initialRef.current;
    const apply = (next: unknown) => {
      if (!alive) return;
      const value = next && typeof next === 'object' && !Array.isArray(next) ? next as T : initialRef.current;
      latest.current = value;
      setState({ name, value, loaded: true });
    };
    const onData = (event: Event) => {
      const detail = (event as CustomEvent<{ name: string; value: unknown }>).detail;
      if (detail?.name === name) apply(detail.value);
    };
    window.addEventListener('reading:data', onData);
    app().call('data.read', { name }).then(apply, error => {
      if (alive) setState(prev => (prev.name === name ? { ...prev, loaded: true } : { name, value: initialRef.current, loaded: true }));
      reportError(error);
    });
    return () => {
      alive = false;
      window.removeEventListener('reading:data', onData);
    };
  }, [name]);
  const update = React.useCallback(async (fn: (previous: T) => T) => {
    if (!name) return;
    const previous = latest.current;
    const next = fn(previous);
    latest.current = next;
    setState({ name, value: next, loaded: true });
    try {
      await app().call('data.write', { name, value: next });
    } catch (error) {
      if (latest.current === next) {
        latest.current = previous;
        setState({ name, value: previous, loaded: true });
      }
      reportError(error);
    }
  }, [name]);
  /** 只改几个顶层键（null = 删掉）：app 在盘上最新那份上合并，不会盖掉别处同时写进来的键 */
  const patch = React.useCallback(async (values: Record<string, unknown>) => {
    if (!name) return;
    const merged: Record<string, unknown> = { ...(latest.current as Record<string, unknown>) };
    for (const [key, value] of Object.entries(values)) {
      if (value === null) delete merged[key];
      else merged[key] = value;
    }
    latest.current = merged as T;
    setState({ name, value: merged as T, loaded: true });
    try {
      const next = await app().call('data.patch', { name, values });
      if (next && typeof next === 'object' && !Array.isArray(next)) {
        latest.current = next as T;
        setState({ name, value: next as T, loaded: true });
      }
    } catch (error) {
      // 没写成：按盘上的重读一次
      app().call('data.read', { name }).then(value => {
        const fresh = (value && typeof value === 'object' && !Array.isArray(value) ? value : initialRef.current) as T;
        latest.current = fresh;
        setState({ name, value: fresh, loaded: true });
      }, () => {});
      throw error;
    }
  }, [name]);
  const current = state.name === name ? state : { value: initialRef.current, loaded: false };
  return [current.value, update, current.loaded, patch] as const;
}

/** 这一页用哪份计划：计划文件夹（相对主题目录，老结构为空）与两份数据名 */
export interface PlanLocation {
  folder: string;
  plan: string;
  progress: string;
}

/**
 * 按登记表找这一页的计划：从页面所在目录往上，第一个计划文件夹；一个都不在就读老结构的 plan / progress
 * （主题里没有老计划时读到空，显示引导）。登记表还没读到时为 null。
 */
export function usePlanLocation(): PlanLocation | null {
  const { page, topic } = useModuleLocation();
  const [registry, , loaded] = useData<Record<string, unknown>>(PLAN_REGISTRY_DATA, {});
  const entry = React.useMemo(() => (topic ? planOfPage(parsePlanRegistry(registry), page, topic) : null), [registry, page, topic]);
  const folder = entry?.folder ?? '';
  const names = entry ? planDataNames(entry.id) : null;
  const plan = names?.plan ?? LEGACY_PLAN_DATA;
  const progress = names?.progress ?? LEGACY_PROGRESS_DATA;
  return React.useMemo(() => (loaded ? { folder, plan, progress } : null), [loaded, folder, plan, progress]);
}

/** 计划、进度和按周排出来的日程；location 是这一页对上的那份计划 */
export function usePlan() {
  const location = usePlanLocation();
  const [plan, setPlan, planLoaded] = useData<Plan>(location?.plan ?? null, {});
  const [progress, setProgress, progressLoaded, patchProgress] = useData<Progress>(location?.progress ?? null, {});
  const schedule = React.useMemo(() => planSchedule(plan), [plan]);
  return {
    plan, setPlan, progress, setProgress, patchProgress, schedule,
    folder: location?.folder ?? '',
    progressName: location?.progress ?? LEGACY_PROGRESS_DATA,
    loaded: !!location && planLoaded && progressLoaded,
  };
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

/** 状态彩点：未交付灰、批改中 / 需要修改黄、通过绿 */
const STATUS_DOT: Record<UnitStatus, string> = {
  todo: 'bg-fg-5',
  grading: 'bg-warning module-breathe',
  revise: 'bg-warning',
  passed: 'bg-success',
  manual: 'bg-success',
};

function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', className)} />;
}

/** 单元行的状态图标：完成绿勾、批改中转圈、进行中描边圈 + 呼吸点、没展开虚线圈、未开始小灰点 */
function StatusIcon({ status, current, expanded }: { status: UnitStatus; current: boolean; expanded: boolean }) {
  if (isDone(status)) return <Check className="size-3.5 shrink-0 text-success" />;
  if (status === 'grading') return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />;
  if (current) {
    return (
      <svg aria-hidden="true" viewBox="0 0 14 14" className="size-3.5 shrink-0 text-primary">
        {/* design-token-exception: 自绘状态圈（进行中），线宽 1.5 与 lucide 一致 */}
        <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <circle className="module-breathe" cx="7" cy="7" r="2.5" fill="currentColor" />
      </svg>
    );
  }
  if (!expanded) {
    return (
      <svg aria-hidden="true" viewBox="0 0 14 14" className="size-3.5 shrink-0 text-fg-5">
        {/* design-token-exception: 自绘状态圈（还没展开的单元画虚线圈），线宽 1.5 与 lucide 一致 */}
        <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2.2" />
      </svg>
    );
  }
  return <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center"><Dot className="bg-fg-5" /></span>;
}

/** 上下文里的页面（相对 wiki 根）→ 相对主题目录 */
function pageInTopic({ page, topic }: ModuleContext): string {
  return topic && page.toLowerCase().startsWith(`${topic.toLowerCase()}/`) ? page.slice(topic.length + 1) : page;
}

/** 打开一页：path 相对主题目录 */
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
  const { study, expand, opening } = useUnitActions();
  const [open, setOpen] = React.useState(false);
  if (!loaded) return <div className="h-16" />;
  if (!schedule.units.length) return <Empty />;

  const statuses = schedule.units.map(s => unitStatus(s.unit.id, progress));
  const expanded = schedule.units.map(s => isExpanded(s.unit, progress));
  const done = statuses.filter(isDone).length;
  const total = schedule.units.length;
  const currentIndex = statuses.findIndex(s => !isDone(s));
  const current = currentIndex >= 0 ? schedule.units[currentIndex] : null;
  const week = weekOfToday(schedule);
  const end = schedule.monday ? addDays(schedule.monday, schedule.totalWeeks * 7 - 1) : null;
  const chip = 'inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2.5 text-xs text-fg-2 outline-none transition-colors duration-150 hover:text-foreground aria-expanded:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50';
  const currentExpanded = currentIndex >= 0 && expanded[currentIndex];
  // 学到已展开部分的最后一个单元：提示下一阶段还没展开
  const next = currentIndex >= 0 ? schedule.units[currentIndex + 1] : undefined;
  const nextUnexpanded = currentExpanded && !!next && !expanded[currentIndex + 1] ? next.unit : null;

  return (
    <div className="flex flex-col gap-3.5 py-2">
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-ui font-semibold">{t.doneOf(done, total)}</span>
          <span className="text-meta text-muted-foreground tabular-nums">
            {week > 0 ? `${t.thisWeek(week)} · ${t.totalWeeks(schedule.totalWeeks)}` : t.totalWeeks(schedule.totalWeeks)}
          </span>
        </div>
        <div role="img" aria-label={t.progressLabel(done, total)} className="flex items-center gap-1">
          {schedule.units.map((s, i) => (
            <span key={s.unit.id} style={{ flex: `${s.endWeek - s.startWeek + 1} 1 0` }} className={cn(
              'h-1.5 rounded-full',
              isDone(statuses[i]) ? 'bg-primary' : i === currentIndex ? 'bg-muted-foreground module-breathe' : 'bg-muted',
            )} />
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={chip} aria-expanded={open} onClick={() => setOpen(v => !v)}>
          <CalendarDays className="size-3" />
          {schedule.monday ? t.startOn(t.date(parseDate(plan.startDate) ?? schedule.monday)) : t.notStarted}
        </button>
        <button type="button" className={chip} aria-expanded={open} onClick={() => setOpen(v => !v)}>
          <Clock className="size-3" />
          {t.perWeek(Math.max(1, Number(plan.hoursPerWeek) || 1))}
        </button>
        {end && <span className="px-1 text-meta text-muted-foreground">{t.endBy(t.date(end))}</span>}
      </div>

      {open && (
        <div className="module-rise flex flex-col gap-3 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-meta text-muted-foreground">
              {t.startLabel}
              <Input type="date" className="w-40 tabular-nums" value={plan.startDate ?? ''}
                onChange={e => {
                  const value = e.target.value;
                  if (parseDate(value)) setPlan(prev => ({ ...prev, startDate: value }));
                }} />
            </label>
            <label className="flex flex-col gap-1 text-meta text-muted-foreground">
              {t.hoursLabel}
              <Input type="number" min={1} max={80} className="w-24 tabular-nums" value={String(plan.hoursPerWeek ?? '')}
                onChange={e => {
                  const value = Math.round(Number(e.target.value));
                  if (value >= 1 && value <= 80) setPlan(prev => ({ ...prev, hoursPerWeek: value }));
                }} />
            </label>
          </div>
          <PlanCalendarView schedule={schedule} statuses={statuses} expanded={expanded} currentIndex={currentIndex} />
        </div>
      )}

      <div className="flex items-center gap-3 rounded-lg border border-border-soft bg-sidebar py-2.5 pr-2.5 pl-3">
        {current ? (
          <>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-meta text-muted-foreground tabular-nums">{`${t.now} · ${t.weeks(current.startWeek, current.endWeek)}`}</span>
              <span className="truncate text-ui font-semibold">{current.unit.title}</span>
              {!currentExpanded && <span className="truncate text-xs text-fg-2">{t.notExpanded}</span>}
            </div>
            {currentExpanded
              ? (
                <Button className="rounded-md" disabled={opening === current.unit.id} onClick={() => void study(current.unit)}>
                  {opening === current.unit.id ? <LoaderCircle data-icon="inline-start" className="size-3 animate-spin" /> : null}
                  {t.study}
                  <ArrowRight data-icon="inline-end" className="size-3" />
                </Button>
              )
              : <Button className="rounded-md" onClick={() => expand(expandLabel(current.unit))}>{t.expand}</Button>}
          </>
        ) : (
          <span className="flex items-center gap-1.5 text-ui"><Check className="size-3.5 text-success" />{t.allDone}</span>
        )}
      </div>

      {nextUnexpanded && (
        <div className="-mt-1.5 flex items-center justify-between gap-2 px-1">
          <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
            <Dot className="bg-fg-5" /><span className="truncate">{t.nextNotExpanded}</span>
          </span>
          <Button variant="ghost" size="xs" className="rounded-sm text-fg-2" onClick={() => expand(expandLabel(nextUnexpanded))}>{t.expand}</Button>
        </div>
      )}
    </div>
  );
}

// ── 「去学习」「展开」 ─────────────────────────────────────

/** 展开时发给助手的那句用哪个名字：阶段名，没有阶段用单元标题 */
const expandLabel = (unit: PlanUnit) => unit.stage?.trim() || unit.title;

/**
 * 单元的两个动作：
 * - 去学习：单元页建过就打开；没建过由 app 按计划数据建单元文件夹和单元页（确定性，不用模型），记进进度 page-<单元>，再打开。
 * - 展开：打开助手、新开一段对话发出「/学习计划 展开…」，由技能先给草案、确认后补上目标和材料。
 */
function useUnitActions() {
  const { plan, progress, patchProgress, folder } = usePlan();
  const [opening, setOpening] = React.useState<string | null>(null);

  const study = async (unit: PlanUnit) => {
    const existing = unitPagePath(unit, progress);
    if (existing) {
      openPage(pathInTopic(folder, existing));
      return;
    }
    if (opening) return;
    setOpening(unit.id);
    try {
      const index = Math.max(0, (plan.units ?? []).findIndex(u => u.id === unit.id));
      const name = unitPageName(index, unit.title);
      const dir = pathInTopic(folder, name);
      await app().call('files.createFolder', { path: dir, reuse: true });
      const created = await app().call('files.createPage', {
        path: `${dir}/${name}.md`,
        markdown: buildUnitPageMarkdown(unit, lang()),
        unique: true,
      }) as { path: string };
      const page = folder && created.path.startsWith(`${folder}/`) ? created.path.slice(folder.length + 1) : created.path;
      await patchProgress({ [`page-${unit.id}`]: { page, at: Date.now() } });
      openPage(created.path);
    } catch (error) {
      reportError(error);
    } finally {
      setOpening(null);
    }
  };

  const expand = (label: string) => {
    app().call('assistant.chat', { skill: 'learning-plan', text: texts().expandText(label) }).catch(reportError);
  };

  return { study, expand, opening };
}

// ── 单元列表 ─────────────────────────────────────────────

/** 点一行展开的预览：学习目标与学习材料 */
function UnitPreview({ unit }: { unit: PlanUnit }) {
  const t = texts();
  const goals = unit.goals ?? [];
  const materials = (unit.materials ?? []).filter(m => m && typeof m.url === 'string');
  return (
    <div className="module-rise flex flex-col gap-2.5 pt-1 pr-2 pb-2.5 pl-9.5">
      {goals.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta text-muted-foreground">{t.goalsTitle}</span>
          <ol className="flex flex-col gap-0.5">
            {goals.map((goal, i) => (
              <li key={goal.id} className="flex gap-1.5 text-ui text-fg-2">
                <span className="w-3.5 shrink-0 text-meta text-muted-foreground tabular-nums">{i + 1}</span>
                <span className="min-w-0">{goal.text}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {materials.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta text-muted-foreground">{t.materialsTitle}</span>
          <ul className="flex flex-col gap-0.5">
            {materials.map((m, i) => (
              <li key={i} className="flex min-w-0 items-baseline gap-1.5 text-ui">
                <a href={m.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-foreground underline decoration-border underline-offset-2 transition-colors duration-150 hover:decoration-foreground">
                  {m.title || m.url}
                </a>
                {(m.note || m.minutes) && (
                  <span className="min-w-0 truncate text-meta text-muted-foreground">
                    {[m.note, m.minutes ? t.minutes(m.minutes) : ''].filter(Boolean).join(' · ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function PlanUnits() {
  const t = texts();
  const { progress, schedule, loaded } = usePlan();
  const { study, expand, opening } = useUnitActions();
  const [previewId, setPreviewId] = React.useState<string | null>(null);
  if (!loaded) return <div className="h-16" />;
  if (!schedule.units.length) return <Empty />;
  const statuses = schedule.units.map(s => unitStatus(s.unit.id, progress));
  const expanded = schedule.units.map(s => isExpanded(s.unit, progress));
  const currentIndex = statuses.findIndex(s => !isDone(s));

  const groups: { stage: string; items: number[] }[] = [];
  schedule.units.forEach((s, i) => {
    const stage = s.unit.stage ?? '';
    const last = groups[groups.length - 1];
    if (last && last.stage === stage) last.items.push(i);
    else groups.push({ stage, items: [i] });
  });

  const hoverButton = 'rounded-sm text-fg-2 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100';
  const currentButton = 'rounded-sm bg-primary/10 text-primary hover:bg-primary/15';

  return (
    <div className="flex flex-col gap-2.5 py-2">
      {groups.map((group, gi) => {
        const stageUnexpanded = group.items.filter(i => !expanded[i]);
        return (
          <div key={gi} className="flex flex-col">
            {(group.stage || stageUnexpanded.length > 0) && (
              <div className="flex h-6 items-center justify-between gap-2 px-2">
                <span className="truncate text-meta text-muted-foreground">{group.stage}</span>
                {group.stage && stageUnexpanded.length > 0 && (
                  <Button variant="ghost" size="xs" className="rounded-sm text-fg-2" onClick={() => expand(group.stage)}>{t.expandStage}</Button>
                )}
              </div>
            )}
            {group.items.map(i => {
              const { unit, startWeek, endWeek } = schedule.units[i];
              const status = statuses[i];
              const current = i === currentIndex;
              const open = expanded[i];
              const previewing = open && previewId === unit.id;
              const busy = opening === unit.id;
              return (
                <div key={unit.id} className="flex flex-col">
                  <div
                    role={open ? 'button' : undefined}
                    tabIndex={open ? 0 : undefined}
                    aria-expanded={open ? previewing : undefined}
                    aria-label={open ? t.preview(unit.title) : undefined}
                    title={open ? undefined : t.notExpanded}
                    onClick={open ? () => setPreviewId(previewing ? null : unit.id) : undefined}
                    onKeyDown={open ? e => {
                      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                      e.preventDefault();
                      setPreviewId(previewing ? null : unit.id);
                    } : undefined}
                    className={cn(
                      'group grid h-8 grid-cols-[14px_minmax(0,2fr)_minmax(0,1fr)_64px] items-center gap-x-4 rounded-md px-2 outline-none transition-colors duration-150 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50',
                      open && 'cursor-pointer',
                      previewing && 'bg-muted',
                    )}
                  >
                    <StatusIcon status={status} current={current} expanded={open} />
                    <span className={cn(
                      'min-w-0 truncate text-ui',
                      current && 'font-semibold',
                      !open ? 'text-muted-foreground' : isDone(status) ? 'text-fg-2' : 'text-foreground',
                    )}>{unit.title}</span>
                    <span className="truncate text-meta text-muted-foreground tabular-nums">{t.weeks(startWeek, endWeek)}</span>
                    <span className="flex justify-end" onClick={e => e.stopPropagation()}>
                      {open ? (
                        <Button variant={current ? 'default' : 'ghost'} size="sm" disabled={busy}
                          className={current ? currentButton : hoverButton} onClick={() => void study(unit)}>
                          {busy ? <LoaderCircle className="size-3 animate-spin" /> : t.study}
                        </Button>
                      ) : (
                        <Button variant={current ? 'default' : 'ghost'} size="sm"
                          className={current ? currentButton : hoverButton} onClick={() => expand(expandLabel(unit))}>
                          {t.expand}
                        </Button>
                      )}
                    </span>
                  </div>
                  {previewing && <UnitPreview unit={unit} />}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

// ── 按周月历 ─────────────────────────────────────────────

export function PlanCalendar() {
  const { progress, schedule, loaded } = usePlan();
  if (!loaded) return <div className="h-16" />;
  if (!schedule.units.length || !schedule.monday) return <Empty />;
  const statuses = schedule.units.map(s => unitStatus(s.unit.id, progress));
  const expanded = schedule.units.map(s => isExpanded(s.unit, progress));
  return <div className="py-2"><PlanCalendarView schedule={schedule} statuses={statuses} expanded={expanded} currentIndex={statuses.findIndex(s => !isDone(s))} /></div>;
}

type BarKind = 'done' | 'current' | 'todo' | 'unexpanded';

const BAR_CLASS: Record<BarKind, string> = {
  done: 'border-transparent bg-muted text-muted-foreground',
  current: 'border-primary bg-primary text-primary-foreground',
  todo: 'border-border bg-background text-fg-2',
  unexpanded: 'border-dashed border-fg-5 bg-background text-muted-foreground',
};

function PlanCalendarView({ schedule, statuses, expanded, currentIndex }: {
  schedule: Schedule; statuses: UnitStatus[]; expanded: boolean[]; currentIndex: number;
}) {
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

  const weekOf = (monday: Date) =>
    schedule.monday ? Math.round((monday.getTime() - schedule.monday.getTime()) / DAY_MS / 7) + 1 : 0;
  const unitOfWeek = (week: number) => schedule.units.findIndex(s => week >= s.startWeek && week <= s.endWeek);
  const barKind = (index: number): BarKind => {
    if (isDone(statuses[index])) return 'done';
    if (index === currentIndex) return 'current';
    return expanded[index] ? 'todo' : 'unexpanded';
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-ui font-semibold tabular-nums">{t.monthTitle(month.y, month.m)}</span>
        <div className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" className="rounded-sm text-fg-2" aria-label={t.prevMonth} onClick={() => shift(-1)}><ChevronLeft className="size-3" /></Button>
          <Button variant="ghost" size="icon-sm" className="rounded-sm text-fg-2" aria-label={t.nextMonth} onClick={() => shift(1)}><ChevronRight className="size-3" /></Button>
        </div>
      </div>
      <div className="grid grid-cols-7 text-center text-meta text-muted-foreground">
        {t.weekdays.map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div className="flex flex-col gap-1.5">
        {rows.map(monday => {
          const week = weekOf(monday);
          const index = unitOfWeek(week);
          const kind = index >= 0 ? barKind(index) : null;
          return (
            <div key={isoOf(monday)} className="flex flex-col gap-1">
              <div className="grid grid-cols-7 justify-items-center">
                {Array.from({ length: 7 }, (_, i) => {
                  const day = addDays(monday, i);
                  const isToday = isoOf(day) === todayIso;
                  return (
                    <span key={i} className={cn(
                      'flex size-5.5 items-center justify-center rounded-full text-meta tabular-nums',
                      isToday ? 'bg-primary font-semibold text-primary-foreground' : day.getMonth() === month.m ? 'text-fg-2' : 'text-fg-5',
                    )}>{day.getDate()}</span>
                  );
                })}
              </div>
              {kind ? (
                <div className={cn('flex h-5.5 items-center gap-1.5 rounded-sm border px-2 text-meta', BAR_CLASS[kind])}>
                  {kind === 'done' && <Check className="size-2.5 shrink-0 text-success" />}
                  <span className="shrink-0 tabular-nums opacity-70">{t.thisWeek(week)}</span>
                  <span className="truncate">{schedule.units[index].unit.title}</span>
                </div>
              ) : <div className="h-5.5" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 单元页：学习目标 ─────────────────────────────────────

/** 单元页组件要画哪个单元：传了 unit 按 id 找，没传按当前页面找；没计划、找不到给出要显示的那句话 */
function usePageUnit(unitId: string | undefined) {
  const t = texts();
  const data = usePlan();
  const { page, topic } = useModuleLocation();
  if (!data.loaded) return { ...data, unit: null, notice: null };
  if (!data.plan.units?.length) return { ...data, unit: null, notice: <Empty /> };
  const unit = unitId ? data.plan.units.find(u => u.id === unitId) ?? null : unitOfPage(data.plan, page, topic, data.folder, data.progress);
  const notice = unit ? null : <p className="py-2 text-ui text-muted-foreground">{unitId ? t.noUnit(unitId) : t.notUnitPage}</p>;
  return { ...data, unit, notice };
}

export function UnitGoals({ unit: unitParam }: { unit?: string }) {
  const t = texts();
  const { progress, loaded, unit, notice } = usePageUnit(unitParam);
  if (!loaded) return <div className="h-10" />;
  if (!unit) return notice;
  const met = isDone(unitStatus(unit.id, progress));
  return (
    <ol className="flex flex-col py-1">
      {(unit.goals ?? []).map((goal, i) => (
        <li key={goal.id} className={cn('flex items-start gap-1.5 py-2', i > 0 && 'border-t border-border-soft')}>
          <span className="w-4.5 shrink-0 pt-0.5 text-meta text-muted-foreground tabular-nums">{i + 1}</span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ui">{goal.text}</span>
            {goal.check && <span className="text-meta text-muted-foreground">{t.checkLine(goal.check)}</span>}
          </span>
          {met && (
            <span className="module-stamp ml-auto flex shrink-0 items-center gap-1 pt-0.5 text-meta text-muted-foreground">
              <Dot className="bg-success" />{t.goalMet}
            </span>
          )}
        </li>
      ))}
    </ol>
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

/** 通过 / 手动完成的结果块：绿勾圆 + 标题 + 说明 */
function DoneBlock({ stamp, title, note, meta, action }: {
  stamp: boolean; title: string; note?: string; meta?: string; action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border-soft bg-sidebar px-3.5 py-3">
      <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full bg-success/12', stamp && 'module-stamp')}>
        <Check className="size-3.5 text-success" />
      </span>
      <div className="module-swap flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-ui font-semibold">{title}</span>
        {note && <span className="text-ui leading-prose text-fg-2">{note}</span>}
        {meta && <span className="text-meta text-muted-foreground">{meta}</span>}
      </div>
      {action}
    </div>
  );
}

export function UnitDeliverable({ unit: unitParam }: { unit?: string }) {
  const t = texts();
  const { progress, setProgress, progressName, folder, loaded, unit, notice } = usePageUnit(unitParam);
  const [answers, setAnswers] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  if (!loaded) return <div className="h-16" />;
  if (!unit) return notice;
  const unitId = unit.id;

  const kind = unit.deliverable?.kind ?? 'quiz';
  // 给助手的单元页路径一律相对主题目录（提示词里这么说）
  const unitPage = unitPagePath(unit, progress);
  const page = unitPage ? pathInTopic(folder, unitPage) : pageInTopic(app().getContext());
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
      await app().call('assistant.run', { task, input, writeTo: { data: progressName, key } });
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
  const finished = status === 'manual' || status === 'passed';
  const failure = grade?.status === 'failed' ? grade.error : quiz?.status === 'failed' ? quiz.error : '';
  // 自测出题前、作业 / 笔记还没交时，显示交付说明
  const showBrief = status === 'todo' && !grading && (kind !== 'quiz' || (!questions.length && !quizzing));
  const brief = unit.deliverable?.text ?? (kind !== 'quiz' ? t.homeworkHint : '');

  return (
    <div className="flex flex-col gap-3 py-2">
      <div className="flex items-center gap-2">
        <span className="text-ui font-semibold">{unit.deliverable ? t.kind[kind] ?? kind : t.deliverable}</span>
        <span className="ml-auto flex items-center gap-1.5 text-meta text-muted-foreground">
          <Dot className={STATUS_DOT[status]} />{t.status[status]}
        </span>
      </div>

      {showBrief && brief && <p className="text-ui leading-prose text-fg-2">{brief}</p>}

      {status === 'manual' && (
        <DoneBlock stamp={false} title={t.manualNote}
          action={<Button variant="ghost" size="sm" className="rounded-sm text-fg-2" onClick={undoManual}>{t.undoManual}</Button>} />
      )}

      {status === 'passed' && (
        <DoneBlock stamp title={t.passedTitle} note={result?.summary ?? t.passedNote}
          meta={grade?.finishedAt ? t.gradedOn(t.date(new Date(grade.finishedAt))) : undefined} />
      )}

      {status === 'revise' && result && (
        <div className="module-swap flex flex-col gap-2 rounded-lg border border-border-soft bg-sidebar px-3.5 py-3">
          {result.summary && <span className="text-ui leading-prose text-foreground">{result.summary}</span>}
          {!!result.comments?.length && (
            <ol className="flex flex-col gap-1.5">
              {result.comments.map((c, i) => (
                <li key={i} className="flex gap-2 text-ui leading-prose text-fg-2">
                  <span className="shrink-0 pt-0.5 text-meta text-muted-foreground tabular-nums">{i + 1}</span>
                  <span>{c}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {kind === 'quiz' && !finished && (
        quizzing ? (
          <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />{t.quizRunning}</p>
        ) : questions.length > 0 && (
          <ol className="flex flex-col gap-3.5">
            {questions.map((q, i) => (
              <li key={q.id} className="flex flex-col gap-1.5">
                <label htmlFor={`${unitId}-${q.id}`} className="text-ui">
                  <span className="text-muted-foreground tabular-nums">{i + 1}. </span>{q.q}
                </label>
                <textarea id={`${unitId}-${q.id}`} rows={2} placeholder={t.answerHint} value={answerOf(q.id)} disabled={grading}
                  onChange={e => setAnswers(prev => ({ ...prev, [q.id]: e.target.value }))}
                  className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-ui text-foreground outline-none transition-shadow duration-150 placeholder:text-fg-4 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50" />
              </li>
            ))}
          </ol>
        )
      )}

      {failure && <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><Dot className="bg-destructive" />{failure}</p>}
      {error && <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><Dot className="bg-destructive" />{error}</p>}

      {!finished && (
        <div className="flex flex-wrap items-center gap-2">
          {kind === 'quiz' && !questions.length && !grading && (
            <Button className="rounded-md" disabled={busy || quizzing} onClick={takeQuiz}>{t.takeQuiz}</Button>
          )}
          {grading ? (
            <Button className="rounded-md" disabled>
              <LoaderCircle data-icon="inline-start" className="size-3 animate-spin" />
              <span key="grading" className="module-swap">{t.status.grading}</span>
            </Button>
          ) : (kind !== 'quiz' || questions.length > 0) && (
            <Button className="rounded-md" disabled={!canSubmit} onClick={submit}>
              <span key={result ? 'resubmit' : 'submit'} className="module-swap">{result ? t.resubmit : t.submit}</span>
            </Button>
          )}
          {status === 'revise' && (
            <Button variant="ghost" className="rounded-md text-fg-2" title={t.appealHint} onClick={markDone}>{t.appeal}</Button>
          )}
        </div>
      )}
    </div>
  );
}
