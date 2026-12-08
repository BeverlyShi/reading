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
 *   choice-<单元> 选的交付方式（quiz / notes）、quiz-<单元> 出的题、answers-<单元> 作答、locked-<单元> 重做时锁住的题、
 *   sheet-<单元> 笔记作答页、grade-<单元> 批改（{ status: 'running' | 'done' | 'failed', result?, error?, session?, by? }）、
 *   manual-<单元> 自己标完成。
 *
 * 单元按周对齐：每个单元从新的一周开始，占 ceil(预计小时 / 每周小时) 周。
 */
import * as React from 'react';
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, LoaderCircle, X } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AiCompanionIcon } from '@/components/agent/AiCompanionIcon';
import { cn } from '@/lib/utils';
import {
  buildSheetMarkdown, buildUnitPageMarkdown, pathInTopic, progressPage, sheetPageName, unitOfPagePath, unitPageName,
  unitPagePath as corePagePath, type PlanMaterial,
} from '@reading/core/planUnitPage';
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
  /** 对话里批改的那段会话（assistant.chat 写）：「和助手讨论」回到它 */
  session?: string;
  /** 批改由谁做：local = 交卷时 app 本地判的选择题；不写 = 助手 */
  by?: 'local' | 'assistant';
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
    kind: { quiz: '自测', notes: '笔记' }, // i18n-exception: 沙箱读不到 app 的 i18n，自带中英对照表
    checkLine: (check: string) => `怎么算做到：${check}`, // i18n-exception: 同上
    goalMet: '做到了', // i18n-exception: 同上
    deliverable: '交付', // i18n-exception: 同上
    chooseHint: '学完这一单元，选一种方式检验：', // i18n-exception: 同上
    chooseQuiz: '做自测', // i18n-exception: 同上
    chooseQuizNote: '4–5 道题，选择题交卷就判', // i18n-exception: 同上
    chooseNotes: '写笔记', // i18n-exception: 同上
    chooseNotesNote: '2–3 道问答，在单独的作答页里写', // i18n-exception: 同上
    generating: (kind: 'quiz' | 'notes') => (kind === 'quiz' ? '助手在出题，题目好了会显示在这里，可以先离开这一页。' : '助手在想笔记题，好了会显示在这里，可以先离开这一页。'), // i18n-exception: 同上
    generate: (kind: 'quiz' | 'notes') => (kind === 'quiz' ? '出自测题' : '出笔记题'), // i18n-exception: 同上
    regenerate: '重新出题', // i18n-exception: 同上
    switchKind: (kind: 'quiz' | 'notes') => (kind === 'quiz' ? '改成写笔记' : '改成做自测'), // i18n-exception: 同上
    submitQuiz: '交卷', // i18n-exception: 同上
    unanswered: (n: number) => `还有 ${n} 题没答`, // i18n-exception: 同上
    answerHint: '写下你的回答', // i18n-exception: 同上
    rightAnswerTag: '正确答案', // i18n-exception: 同上
    yourChoiceTag: '你的选择', // i18n-exception: 同上
    verdictRight: (mine: string) => `答对 · 你选 ${mine}`, // i18n-exception: 同上
    verdictWrong: (mine: string | null, right: string) => (mine ? `答错 · 你选 ${mine}，正确答案 ${right}` : `答错 · 没选，正确答案 ${right}`), // i18n-exception: 同上
    notAnswered: '没作答', // i18n-exception: 同上
    notAnsweredHint: '还没作答，重做时在这里写', // i18n-exception: 同上
    countRight: (n: number) => `答对 ${n}`, // i18n-exception: 同上
    countWrong: (n: number) => `答错 ${n}`, // i18n-exception: 同上
    countBlank: (n: number) => `未作答 ${n}`, // i18n-exception: 同上
    onlyFix: '只看要改的', // i18n-exception: 同上
    seeExplain: '看解析', // i18n-exception: 同上
    collapse: '收起', // i18n-exception: 同上
    explainLabel: '解析', // i18n-exception: 同上
    aiComment: '助手点评', // i18n-exception: 同上
    aiConclusion: '助手结论', // i18n-exception: 同上
    conclusion: '结论', // i18n-exception: 同上
    source: (s: string) => `出处：${s}`, // i18n-exception: 同上
    lockedVerdict: (mine: string) => `上次答对了 · 你选 ${mine}`, // i18n-exception: 同上
    localSummary: (right: number, total: number) => (right === total ? `${total} 道选择题全对。` : `选择题答对 ${right} / ${total} 道，看看下面的解析再重做答错的。`), // i18n-exception: 同上
    wrongChoice: (label: string) => `应选 ${label}`, // i18n-exception: 同上
    redo: (n: number) => `重做 ${n} 题`, // i18n-exception: 同上
    startNotes: '开始写笔记', // i18n-exception: 同上
    openSheet: '打开作答页', // i18n-exception: 同上
    sheetHint: '每题在标题下面写，写完回来交给助手批改。', // i18n-exception: 同上
    sheetHere: '每题在下面的标题下写。写完交给助手批改，助手会在对话里逐题讲。', // i18n-exception: 同上
    sheetTitle: (n: number) => `第 ${n} 单元 · 笔记作答`, // i18n-exception: 同上
    backToUnit: '回到单元页', // i18n-exception: 同上
    notSheetPage: '这一页不是学习计划里某个单元的作答页', // i18n-exception: 同上
    submit: '交给助手批改', // i18n-exception: 同上
    resubmit: '改完再交', // i18n-exception: 同上
    gradingNote: '助手在对话里批改，结论会回到这里。', // i18n-exception: 同上
    openChat: '打开对话', // i18n-exception: 同上
    regrade: '重新交', // i18n-exception: 同上
    discuss: '和助手讨论', // i18n-exception: 同上
    confirmMastered: '我确认已经掌握', // i18n-exception: 同上
    undoManual: '撤销', // i18n-exception: 同上
    stale: '任务没有完成，可能中途关了 app。', // i18n-exception: 同上
    doneStatus: '已完成', // i18n-exception: 同上
    passedRow: '通过了', // i18n-exception: 同上
    seeGrade: '看批改', // i18n-exception: 同上
    gradedOn: (date: string, local: boolean) => `${date} · ${local ? '交卷自动判' : '助手批改'}`, // i18n-exception: 同上
    manualRow: '你标了已经掌握', // i18n-exception: 同上
    questionRef: (n: number) => `第 ${n} 题`, // i18n-exception: 同上
    noUnit: (id: string) => `计划里没有单元「${id}」`, // i18n-exception: 同上
    genTask: (kind: 'quiz' | 'notes', n: number, title: string) => // i18n-exception: 同上
      `为第 ${n} 单元「${title}」${kind === 'quiz' ? '出自测题' : '出笔记题'}，照「单元测评」技能的出题标准。单元、学习目标、材料和单元页在 input 里。`, // i18n-exception: 同上
    gradeText: (n: number) => `批改第 ${n} 单元`, // i18n-exception: 同上
    gradeLabel: (n: number, kind: 'quiz' | 'notes') => `第 ${n} 单元的${kind === 'quiz' ? '题目和回答' : '笔记题和作答页'}`, // i18n-exception: 同上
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
    kind: { quiz: 'Self-test', notes: 'Notes' },
    checkLine: (check: string) => `Counts as done when: ${check}`,
    goalMet: 'Done',
    deliverable: 'Deliverable',
    chooseHint: 'When you\'ve studied this unit, pick a way to check yourself:',
    chooseQuiz: 'Take a self-test',
    chooseQuizNote: '4–5 questions; multiple choice is marked on submit',
    chooseNotes: 'Write notes',
    chooseNotesNote: '2–3 questions, answered on their own page',
    generating: (kind: 'quiz' | 'notes') => (kind === 'quiz' ? 'The assistant is writing questions. They\'ll show up here; you can leave this page.' : 'The assistant is writing note prompts. They\'ll show up here; you can leave this page.'),
    generate: (kind: 'quiz' | 'notes') => (kind === 'quiz' ? 'Write the self-test' : 'Write note prompts'),
    regenerate: 'Write new questions',
    switchKind: (kind: 'quiz' | 'notes') => (kind === 'quiz' ? 'Write notes instead' : 'Take a self-test instead'),
    submitQuiz: 'Submit',
    unanswered: (n: number) => `${n} left to answer`,
    answerHint: 'Your answer',
    rightAnswerTag: 'Correct answer',
    yourChoiceTag: 'Your choice',
    verdictRight: (mine: string) => `Right · you chose ${mine}`,
    verdictWrong: (mine: string | null, right: string) => (mine ? `Wrong · you chose ${mine}, the answer is ${right}` : `Wrong · no choice, the answer is ${right}`),
    notAnswered: 'Not answered',
    notAnsweredHint: 'Not answered yet. Write it here when you redo',
    countRight: (n: number) => `${n} right`,
    countWrong: (n: number) => `${n} wrong`,
    countBlank: (n: number) => `${n} blank`,
    onlyFix: 'Only what needs work',
    seeExplain: 'Explanation',
    collapse: 'Hide',
    explainLabel: 'Explanation',
    aiComment: 'Assistant\'s note',
    aiConclusion: 'Assistant\'s verdict',
    conclusion: 'Verdict',
    source: (s: string) => `Source: ${s}`,
    lockedVerdict: (mine: string) => `Right last time · you chose ${mine}`,
    localSummary: (right: number, total: number) => (right === total ? `All ${total} multiple-choice questions right.` : `${right} of ${total} multiple-choice questions right. Read the explanations, then redo the ones you missed.`),
    wrongChoice: (label: string) => `The answer is ${label}`,
    redo: (n: number) => (n === 1 ? 'Redo 1 question' : `Redo ${n} questions`),
    startNotes: 'Start writing',
    openSheet: 'Open answer sheet',
    sheetHint: 'Answer under each heading, then come back and send it for grading.',
    sheetHere: 'Answer under each heading below. Then send it for grading; the assistant goes through each one in the chat.',
    sheetTitle: (n: number) => `Unit ${n} · Notes`,
    backToUnit: 'Back to unit page',
    notSheetPage: 'This page isn\'t an answer sheet in the study plan',
    submit: 'Send for grading',
    resubmit: 'Revise and resubmit',
    gradingNote: 'The assistant is grading in the chat. The verdict will show up here.',
    openChat: 'Open chat',
    regrade: 'Send again',
    discuss: 'Discuss with the assistant',
    confirmMastered: 'I\'ve got this',
    undoManual: 'Undo',
    stale: 'The task didn\'t finish. The app may have been closed.',
    doneStatus: 'Done',
    passedRow: 'Passed',
    seeGrade: 'See grading',
    gradedOn: (date: string, local: boolean) => `${date} · ${local ? 'Marked on submit' : 'Graded by the assistant'}`,
    manualRow: 'You marked it as mastered',
    questionRef: (n: number) => `Question ${n}`,
    noUnit: (id: string) => `No unit "${id}" in the plan`,
    genTask: (kind: 'quiz' | 'notes', n: number, title: string) =>
      `Write ${kind === 'quiz' ? 'self-test questions' : 'note prompts'} for unit ${n}, "${title}", following the unit-assessment skill. The unit, goals, materials and unit page are in input.`,
    gradeText: (n: number) => `Grade unit ${n}`,
    gradeLabel: (n: number, kind: 'quiz' | 'notes') => `Unit ${n}: ${kind === 'quiz' ? 'questions and answers' : 'note prompts and answer sheet'}`,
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

export { pathInTopic };

/** 单元页建在哪（相对计划文件夹）：进度里的 page-<单元>（app 建的），老数据看 unit.page；还没建为 null */
export function unitPagePath(unit: PlanUnit, progress: Progress): string | null {
  return corePagePath(unit, progress);
}

/** 单元展开了没有：写了目标和材料（老数据建过单元页的也算） */
export function isExpanded(unit: PlanUnit, progress: Progress): boolean {
  if (unitPagePath(unit, progress)) return true;
  return !!unit.goals?.length && !!unit.materials?.length;
}

/**
 * 当前页面是计划里哪个单元的单元页。上下文里的 page 相对 wiki 根（「主题/计划/01 基础/01 基础.md」），
 * 单元页路径相对计划文件夹（「01 基础/01 基础.md」；老结构 folder 为空、相对主题目录）。
 * 作答页不算（交付模块只放在单元页上）。
 */
export function unitOfPage(plan: Plan, page: string, topic: string | null, folder = '', progress: Progress = {}): PlanUnit | null {
  const found = unitOfPagePath(plan.units, page, topic, folder, progress);
  return found?.role === 'unit' ? found.unit : null;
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
  // 后台任务卡在「进行中」当失败；对话里批改（带会话）不算，用户可能还在和助手说
  if (s.status === 'running' && !s.session && s.startedAt && Date.now() - s.startedAt > STALE_TASK_MS) {
    return { ...s, status: 'failed', error: texts().stale };
  }
  return s;
}

interface GradeComment { ref?: string; text: string }
interface Grade { verdict: 'pass' | 'revise'; summary?: string; comments: GradeComment[] }

/** 批改结论；老数据的 comments 是字符串数组，照读（没有题号） */
function gradeOf(s: TaskSlot | null): Grade | null {
  if (s?.status !== 'done' || !s.result || typeof s.result !== 'object') return null;
  const r = s.result as { verdict?: unknown; summary?: unknown; comments?: unknown };
  if (r.verdict !== 'pass' && r.verdict !== 'revise') return null;
  const comments = Array.isArray(r.comments) ? r.comments.flatMap((c): GradeComment[] => {
    if (typeof c === 'string') return c.trim() ? [{ text: c }] : [];
    if (!c || typeof c !== 'object') return [];
    const { ref, text } = c as { ref?: unknown; text?: unknown };
    return typeof text === 'string' && text.trim() ? [{ ...(typeof ref === 'string' && ref ? { ref } : {}), text }] : [];
  }) : [];
  return { verdict: r.verdict, summary: typeof r.summary === 'string' && r.summary.trim() ? r.summary : undefined, comments };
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
        {/* design-token-exception: 自绘状态圈（进行中），线宽 1.25 与 14px lucide 一致 */}
        <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.25" />
        <circle className="module-breathe" cx="7" cy="7" r="2.5" fill="currentColor" />
      </svg>
    );
  }
  if (!expanded) {
    return (
      <svg aria-hidden="true" viewBox="0 0 14 14" className="size-3.5 shrink-0 text-fg-5">
        {/* design-token-exception: 自绘状态圈（还没展开的单元画虚线圈），线宽 1.25 与 14px lucide 一致 */}
        <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.25" strokeDasharray="2 2.2" />
      </svg>
    );
  }
  return <span aria-hidden="true" className="flex size-3.5 shrink-0 items-center justify-center"><Dot className="bg-fg-5" /></span>;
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
function usePageUnit(unitId: string | undefined, role: 'unit' | 'sheet' = 'unit') {
  const t = texts();
  const data = usePlan();
  const { page, topic } = useModuleLocation();
  if (!data.loaded) return { ...data, unit: null, index: -1, notice: null };
  if (!data.plan.units?.length) return { ...data, unit: null, index: -1, notice: <Empty /> };
  let unit: PlanUnit | null;
  if (unitId) unit = data.plan.units.find(u => u.id === unitId) ?? null;
  else {
    const found = unitOfPagePath(data.plan.units, page, topic, data.folder, data.progress);
    unit = found?.role === role ? found.unit : null;
  }
  const index = unit ? data.plan.units.indexOf(unit) : -1;
  const missing = unitId ? t.noUnit(unitId) : role === 'sheet' ? t.notSheetPage : t.notUnitPage;
  const notice = unit ? null : <p className="py-2 text-ui text-muted-foreground">{missing}</p>;
  return { ...data, unit, index, notice };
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
//
// 进单元后选「做自测 / 写笔记」，选了助手才在后台出题（单元测评技能，结果写进 quiz-<单元>）。
// 自测：单选交卷由 app 本地判，有简答就打开助手对话批改（结论交回 grade-<单元>）；重做只清答错的，答对的锁进 locked-<单元>。
// 笔记：「开始写笔记」在单元文件夹建作答页（页顶 DeliverableSheet，每题一个二级标题），右边分栏打开；写完交给助手在对话里批改。
// 单元页的交付模块和作答页的 DeliverableSheet 读同一份进度，跟着同步。

type DeliverKind = 'quiz' | 'notes';

interface ChoiceQuestion { id: string; type: 'choice'; q: string; options: string[]; answer: number; explain?: string; source?: string }
interface ShortQuestion { id: string; type: 'short'; q: string; source?: string }
type Question = ChoiceQuestion | ShortQuestion;
interface NotePrompt { id: string; q: string; hint?: string; source?: string }
type Answers = Record<string, number | string>;

const strOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);

/** 结果里某个列表；题号缺了按位置补、重复了加后缀 */
function itemsOf(s: TaskSlot | null, field: 'questions' | 'prompts', prefix: string): Array<Record<string, unknown> & { id: string; q: string }> {
  if (s?.status !== 'done' || !s.result || typeof s.result !== 'object') return [];
  const list = (s.result as Record<string, unknown>)[field];
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  return list.flatMap((item, i) => {
    if (!item || typeof item !== 'object') return [];
    const r = item as Record<string, unknown>;
    const q = strOf(r.q);
    if (!q) return [];
    let id = strOf(r.id) ?? `${prefix}${i + 1}`;
    if (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    return [{ ...r, id, q }];
  });
}

/** 出的自测题；老数据只有 {id, q}，当简答题 */
export function questionsOf(s: TaskSlot | null): Question[] {
  return itemsOf(s, 'questions', 'q').map(r => {
    const options = Array.isArray(r.options) ? r.options.filter((o): o is string => typeof o === 'string') : [];
    const answer = r.answer;
    const source = strOf(r.source);
    if (r.type === 'choice' && options.length >= 2 && typeof answer === 'number' && Number.isInteger(answer) && answer >= 0 && answer < options.length) {
      return { id: r.id, type: 'choice', q: r.q, options, answer, explain: strOf(r.explain), source };
    }
    return { id: r.id, type: 'short', q: r.q, source };
  });
}

/** 出的笔记题 */
export function promptsOf(s: TaskSlot | null): NotePrompt[] {
  return itemsOf(s, 'prompts', 'p').map(r => ({ id: r.id, q: r.q, hint: strOf(r.hint), source: strOf(r.source) }));
}

/** 选项字母 A、B、C… */
const optionLabel = (i: number) => String.fromCharCode(65 + i);

/** 交付方式：进度里选的；老数据按计划里的 deliverable（作业当笔记）；都没有为 null */
export function choiceOf(unit: PlanUnit, progress: Progress): DeliverKind | null {
  const c = progress[`choice-${unit.id}`];
  const kind = c && typeof c === 'object' ? (c as { kind?: unknown }).kind : null;
  if (kind === 'quiz' || kind === 'notes') return kind;
  if (unit.deliverable?.kind) return unit.deliverable.kind === 'quiz' ? 'quiz' : 'notes';
  return null;
}

function answersOf(progress: Progress, unitId: string): Answers {
  const raw = progress[`answers-${unitId}`];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'number' || typeof v === 'string')) as Answers;
}

function lockedOf(progress: Progress, unitId: string): string[] {
  const raw = progress[`locked-${unitId}`];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
}

function manualAtOf(progress: Progress, unitId: string): number | null {
  const raw = progress[`manual-${unitId}`];
  const at = raw && typeof raw === 'object' ? (raw as { at?: unknown }).at : null;
  return typeof at === 'number' && at > 0 ? at : null;
}

const answered = (q: Question, a: number | string | undefined) => (q.type === 'choice' ? typeof a === 'number' : typeof a === 'string' && !!a.trim());

/**
 * 交付走到哪一步：
 * manual / passed 完成；grading 助手批改中；choose 还没选方式；generating 出题中；generate 没出成（失败、没起来）；
 * answering 自测作答；ready 笔记题出好、作答页还没建；writing 在作答页上写；revise 需要修改
 */
type Phase = 'manual' | 'passed' | 'grading' | 'choose' | 'generating' | 'generate' | 'answering' | 'ready' | 'writing' | 'revise';

interface DeliverableModel {
  kind: DeliverKind | null;
  status: UnitStatus;
  phase: Phase;
  quiz: TaskSlot | null;
  grade: TaskSlot | null;
  result: Grade | null;
  questions: Question[];
  prompts: NotePrompt[];
  answers: Answers;
  locked: string[];
  /** 作答页，相对计划文件夹 */
  sheet: string | null;
  /** 自己标完成的时间 */
  manualAt: number | null;
}

export function deliverableModel(unit: PlanUnit, progress: Progress): DeliverableModel {
  const kind = choiceOf(unit, progress);
  const status = unitStatus(unit.id, progress);
  const quiz = slot(progress, `quiz-${unit.id}`);
  const grade = slot(progress, `grade-${unit.id}`);
  const questions = questionsOf(quiz);
  const prompts = promptsOf(quiz);
  const sheet = progressPage(progress, `sheet-${unit.id}`);
  const ready = kind === 'quiz' ? questions.length > 0 : prompts.length > 0;
  let phase: Phase;
  if (status === 'manual') phase = 'manual';
  else if (status === 'passed') phase = 'passed';
  else if (status === 'grading') phase = 'grading';
  else if (!kind) phase = 'choose';
  else if (quiz?.status === 'running') phase = 'generating';
  else if (!ready) phase = 'generate';
  else if (status === 'revise') phase = 'revise';
  else if (kind === 'quiz') phase = 'answering';
  else phase = sheet ? 'writing' : 'ready';
  return {
    kind, status, phase, quiz, grade, result: gradeOf(grade), questions, prompts,
    answers: answersOf(progress, unit.id), locked: lockedOf(progress, unit.id), sheet,
    manualAt: manualAtOf(progress, unit.id),
  };
}

/** 本地判选择题：全是选择题时直接出结论（by: local）；答错的每题一条意见 */
export function localGrade(questions: readonly Question[], answers: Answers, t: Texts = texts()): Grade | null {
  if (!questions.length || questions.some(q => q.type !== 'choice')) return null;
  const choices = questions as ChoiceQuestion[];
  const wrong = choices.filter(q => answers[q.id] !== q.answer);
  return {
    verdict: wrong.length ? 'revise' : 'pass',
    summary: t.localSummary(choices.length - wrong.length, choices.length),
    comments: wrong.map(q => ({ ref: q.id, text: t.wrongChoice(optionLabel(q.answer)) })),
  };
}

type PlanData = ReturnType<typeof usePlan>;

/** 交付的几个动作：都走模块动作，进度只写自己这一单元的几个键（data.patch 合并） */
function deliverableActions(data: PlanData, unit: PlanUnit, index: number, m: DeliverableModel, onUnitPage: boolean) {
  const t = texts();
  const id = unit.id;
  const n = index + 1;
  const { folder, progress, progressName, patchProgress } = data;
  const { topic: ctxTopic, page: here } = app().getContext();
  const topic = ctxTopic ?? '';
  // 给助手的页面路径一律相对 wiki 根（助手的读文件工具这么认）
  const wikiPath = (path: string | null) => (path ? `${topic}/${pathInTopic(folder, path)}` : null);
  // 单元页：进度里记的；老数据没记、模块就放在单元页上时用所在页面
  const prefix = `${topic}/${folder ? `${folder}/` : ''}`;
  const hereInPlan = onUnitPage && here.startsWith(prefix) ? here.slice(prefix.length) : null;
  const unitPage = unitPagePath(unit, progress) ?? hereInPlan;
  const unitInfo = { number: n, id, title: unit.title, goals: unit.goals ?? [], materials: unit.materials ?? [] };

  const generate = async (kind: DeliverKind) => {
    await patchProgress({
      [`choice-${id}`]: { kind, at: Date.now() },
      [`answers-${id}`]: null, [`locked-${id}`]: null, [`grade-${id}`]: null, [`sheet-${id}`]: null,
    });
    await app().call('assistant.run', {
      skill: 'unit-assessment',
      result: kind === 'quiz' ? 'quiz' : 'notes-prompts',
      task: t.genTask(kind, n, unit.title),
      input: { unit: unitInfo, unitPage: wikiPath(unitPage), deliverable: kind },
      writeTo: { data: progressName, key: `quiz-${id}` },
    });
  };

  const gradeInChat = async (kind: DeliverKind, answers: Answers = m.answers) => {
    const context = kind === 'quiz'
      ? {
        unit: unitInfo,
        unitPage: wikiPath(unitPage),
        questions: m.questions.map(q => ({
          ...q,
          yourAnswer: answers[q.id] ?? null,
          ...(q.type === 'choice' ? { correct: answers[q.id] === q.answer } : {}),
        })),
      }
      : { unit: unitInfo, unitPage: wikiPath(unitPage), sheetPage: wikiPath(m.sheet), prompts: m.prompts };
    await app().call('assistant.chat', {
      skill: 'unit-assessment',
      text: t.gradeText(n),
      context: { label: t.gradeLabel(n, kind), data: context },
      bind: { data: progressName, key: `grade-${id}`, kind: 'grade' },
    });
  };

  const submitQuiz = async (answers: Answers) => {
    const local = localGrade(m.questions, answers, t);
    await patchProgress({
      [`answers-${id}`]: answers,
      ...(local ? { [`grade-${id}`]: { status: 'done', by: 'local', result: local, finishedAt: Date.now() } } : {}),
    });
    if (!local) await gradeInChat('quiz', answers);
  };

  /** 重做：答对的选择题锁住，答错的清掉，简答留着改 */
  const redo = async () => {
    const keep: Answers = {};
    const locked = new Set(m.locked);
    for (const q of m.questions) {
      const a = m.answers[q.id];
      if (q.type === 'choice' && a === q.answer) {
        keep[q.id] = a;
        locked.add(q.id);
      } else if (q.type === 'short' && typeof a === 'string') keep[q.id] = a;
    }
    await patchProgress({ [`answers-${id}`]: keep, [`locked-${id}`]: [...locked], [`grade-${id}`]: null });
  };

  const startNotes = async () => {
    const dir = unitPage && unitPage.includes('/') ? unitPage.slice(0, unitPage.lastIndexOf('/')) : '';
    // 作答页跟单元页同名加「笔记」：「02 NumPy 笔记」
    const base = unitPage ? unitPage.slice(unitPage.lastIndexOf('/') + 1) : unitPageName(index, unit.title);
    const name = `${sheetPageName(base, lang())}.md`;
    const created = await app().call('files.createPage', {
      path: pathInTopic(folder, dir ? `${dir}/${name}` : name),
      markdown: buildSheetMarkdown(id, m.prompts, lang()),
      unique: true,
    }) as { path: string };
    const page = folder && created.path.startsWith(`${folder}/`) ? created.path.slice(folder.length + 1) : created.path;
    await patchProgress({ [`sheet-${id}`]: { page, at: Date.now() } });
    await app().call('page.open', { path: created.path, beside: true });
  };

  return {
    generate,
    gradeInChat,
    submitQuiz,
    redo,
    startNotes,
    openSheet: () => app().call('page.open', { path: pathInTopic(folder, m.sheet ?? ''), beside: true }),
    openUnit: () => app().call('page.open', { path: pathInTopic(folder, unitPage ?? '') }),
    discuss: () => app().call('assistant.open', { session: m.grade?.session }),
    markDone: () => patchProgress({ [`manual-${id}`]: { at: Date.now() } }),
    undoManual: () => patchProgress({ [`manual-${id}`]: null }),
  };
}

/** 按钮点下去：转圈、出错显示在模块里 */
function useRunner() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const run = React.useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

/** 完成态一行：绿勾 + 一句话 + 灰色日期 / 来源，右边一个小号按钮，同一条中线 */
function DoneRow({ text, meta, action }: { text: string; meta?: string; action?: React.ReactNode }) {
  return (
    <div className="module-swap flex min-h-7 items-center gap-2">
      <Check className="size-3.5 shrink-0 text-success" />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="text-ui text-foreground">{text}</span>
        {meta && <span className="text-meta text-fg-4">{meta}</span>}
      </span>
      {action}
    </div>
  );
}

/** 头部一行：左边交付方式，右边状态（通过、手动完成都叫「已完成」，怎么完成的写在下面那一行） */
function DeliverableHead({ title, status }: { title: string; status: UnitStatus }) {
  const t = texts();
  return (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 text-sm font-semibold">{title}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Dot className={STATUS_DOT[status]} />{isDone(status) ? t.doneStatus : t.status[status]}
      </span>
    </div>
  );
}

function Problem({ text }: { text?: string }) {
  if (!text) return null;
  return <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><Dot className="bg-destructive" />{text}</p>;
}

/** 说明框：浅灰底，上下几段用细线隔开（上面解析、下面助手点评） */
function FeedbackBox({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col divide-y divide-border-soft rounded-lg border border-border-soft bg-sidebar px-3">{children}</div>;
}

/** 说明框里的一段：灰色小标题；助手说的带助手头像、正文深色，题目自带的解析正文灰色 */
function FeedbackPart({ label, assistant, text, meta, children }: {
  label: string; assistant?: boolean; text?: string; meta?: string; children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5 py-2">
      <span className="flex items-center gap-1.5 text-meta text-muted-foreground">{assistant && <AiCompanionIcon size={12} />}{label}</span>
      {text && <p className={cn('text-ui leading-prose', assistant ? 'text-foreground' : 'text-fg-2')}>{text}</p>}
      {children}
      {meta && <span className="text-meta text-fg-4">{meta}</span>}
    </div>
  );
}

/** 批改结论：一句话 + 整体意见；带题号的意见前面标「第 n 题」，给了 onRef 就能点（打开作答页） */
function Conclusion({ result, local, numberOf, onRef }: {
  result: Grade; local?: boolean; numberOf: (ref: string) => number; onRef?: () => void;
}) {
  const t = texts();
  if (!result.summary && !result.comments.length) return null;
  return (
    <FeedbackBox>
      <FeedbackPart label={local ? t.conclusion : t.aiConclusion} assistant={!local} text={result.summary}>
        {!!result.comments.length && (
          <ul className="flex flex-col gap-1 pt-0.5">
            {result.comments.map((c, i) => {
              const num = c.ref ? numberOf(c.ref) : 0;
              return (
                <li key={i} className="flex gap-2 text-ui leading-prose text-foreground">
                  {num > 0 && (onRef
                    ? <button type="button" className="shrink-0 text-meta text-link hover:underline" onClick={onRef}>{t.questionRef(num)}</button>
                    : <span className="shrink-0 pt-0.5 text-meta text-muted-foreground">{t.questionRef(num)}</span>)}
                  <span>{c.text}</span>
                </li>
              );
            })}
          </ul>
        )}
      </FeedbackPart>
    </FeedbackBox>
  );
}

/** 对错统计：彩点 + 灰字，只列不为零的 */
function ScoreLine({ right, wrong, blank, onlyFix, setOnlyFix }: {
  right: number; wrong: number; blank: number; onlyFix: boolean; setOnlyFix: (v: boolean) => void;
}) {
  const t = texts();
  const items = [
    { n: right, dot: 'bg-success', text: t.countRight(right) },
    { n: wrong, dot: 'bg-destructive', text: t.countWrong(wrong) },
    { n: blank, dot: 'bg-warning', text: t.countBlank(blank) },
  ].filter(item => item.n > 0);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map(item => <span key={item.dot} className="flex items-center gap-1.5 whitespace-nowrap"><Dot className={item.dot} />{item.text}</span>)}
      {right > 0 && (wrong > 0 || blank > 0) && (
        <label className="ml-auto flex cursor-pointer select-none items-center gap-1.5">
          <input type="checkbox" checked={onlyFix} onChange={e => setOnlyFix(e.target.checked)} className="size-3.5 accent-primary" />
          {t.onlyFix}
        </label>
      )}
    </div>
  );
}

/** 一道自测题：作答（可选）、锁住（上次答对）、判完（对错 + 解析和助手点评） */
function QuizItem({ q, n, value, onChange, mode, comment }: {
  q: Question;
  n: number;
  value: number | string | undefined;
  onChange?: (value: number | string) => void;
  mode: 'answer' | 'locked' | 'review';
  comment?: string;
}) {
  const t = texts();
  const [open, setOpen] = React.useState(false);
  const inputId = `deliverable-${q.id}`;
  const right = q.type === 'choice' && value === q.answer;
  const blank = q.type === 'short' ? !(typeof value === 'string' && value.trim()) : typeof value !== 'number';
  const judged = mode !== 'answer';
  // 判完的题：题号那一列换成对错；答对的默认收起，只留一行结论
  const mark = !judged ? null
    : q.type === 'choice' ? (right ? <Check className="size-3.5 text-success" /> : <X className="size-3.5 text-destructive" />)
    : blank ? <Dot className="bg-warning" /> : null;
  const collapsible = mode === 'review' && right;
  const showBody = mode === 'answer' || (mode === 'review' && (!collapsible || open));
  const chosen = typeof value === 'number' ? optionLabel(value) : null;
  const verdict = mode === 'locked' && q.type === 'choice' ? t.lockedVerdict(optionLabel(q.answer))
    : mode !== 'review' ? null
    : q.type === 'choice' ? (right ? t.verdictRight(optionLabel(q.answer)) : t.verdictWrong(chosen, optionLabel(q.answer)))
    : blank ? t.notAnswered : null;
  const explain = q.type === 'choice' ? q.explain : undefined;

  return (
    <li className="grid grid-cols-[16px_1fr] gap-x-2">
      <span className="flex h-5 items-center justify-center text-meta text-muted-foreground tabular-nums">{mark ?? n}</span>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-col gap-0.5">
          {q.type === 'short' && mode === 'answer'
            ? <label htmlFor={inputId} className="text-ui">{q.q}</label>
            : <span className="text-ui">{mark && <span className="mr-1.5 text-muted-foreground tabular-nums">{n}</span>}{q.q}</span>}
          {verdict && (
            <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {verdict}
              {collapsible && (
                <button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}
                  className="flex h-5 items-center gap-1 text-muted-foreground transition-colors hover:text-foreground">
                  <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} />{open ? t.collapse : t.seeExplain}
                </button>
              )}
            </span>
          )}
        </div>
        {showBody && q.type === 'choice' && (
          <div role="radiogroup" aria-label={q.q} className="flex flex-col gap-0.5">
            {q.options.map((option, i) => {
              const isChosen = value === i;
              const isRight = i === q.answer;
              const tone = !judged ? (isChosen ? 'bg-muted text-foreground' : '')
                : isRight ? 'bg-success/10 text-foreground' : isChosen ? 'bg-destructive/10 text-foreground' : 'text-muted-foreground';
              return (
                <button key={i} type="button" role="radio" aria-checked={isChosen} disabled={judged}
                  onClick={() => onChange?.(i)}
                  className={cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui transition-colors duration-150', !judged && 'hover:bg-muted', tone)}>
                  <span className="w-3.5 shrink-0 text-xs text-fg-4">{optionLabel(i)}</span>
                  <span className="min-w-0 flex-1">{option}</span>
                  {judged && (isRight || isChosen) && (
                    <span className="flex shrink-0 items-center gap-1 text-meta text-muted-foreground">
                      {isRight ? <Check className="size-3 text-success" /> : <X className="size-3 text-destructive" />}
                      {isChosen ? t.yourChoiceTag : t.rightAnswerTag}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {showBody && q.type === 'short' && (mode === 'answer' ? (
          <textarea id={inputId} rows={3} placeholder={t.answerHint} value={typeof value === 'string' ? value : ''}
            onChange={e => onChange?.(e.target.value)}
            className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-1.5 text-ui text-foreground outline-none transition-shadow duration-150 placeholder:text-fg-4 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" />
        ) : blank ? (
          <p className="rounded-md border border-dashed border-border px-2.5 py-1.5 text-ui text-fg-4">{t.notAnsweredHint}</p>
        ) : (
          <p className="whitespace-pre-wrap rounded-md bg-muted px-2.5 py-1.5 text-ui text-fg-2">{value}</p>
        ))}
        {showBody && mode === 'review' && (explain || comment || q.source) && (
          <FeedbackBox>
            {(explain || q.source) && (
              <FeedbackPart label={t.explainLabel} text={explain} meta={q.source ? t.source(q.source) : undefined} />
            )}
            {comment && <FeedbackPart label={t.aiComment} assistant text={comment} />}
          </FeedbackBox>
        )}
      </div>
    </li>
  );
}

/** 笔记题列表：题目 + 灰色写作提示 */
function PromptList({ prompts }: { prompts: readonly NotePrompt[] }) {
  return (
    <ol className="flex flex-col gap-2">
      {prompts.map((p, i) => (
        <li key={p.id} className="grid grid-cols-[16px_1fr] gap-x-2">
          <span className="flex h-5 items-center justify-center text-meta text-muted-foreground tabular-nums">{i + 1}</span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ui">{p.q}</span>
            {p.hint && <span className="text-meta text-muted-foreground">{p.hint}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

const refNumber = (items: ReadonlyArray<{ id: string }>) => (ref: string) => items.findIndex(item => item.id === ref) + 1;

/** 完成、批改中这几种两个组件长得一样 */
function SharedPhase({ m, act, run, busy, kind, numberOf }: {
  m: DeliverableModel; act: ReturnType<typeof deliverableActions>; run: (fn: () => Promise<unknown>) => void; busy: boolean; kind: DeliverKind;
  numberOf: (ref: string) => number;
}) {
  const t = texts();
  const [open, setOpen] = React.useState(false);
  if (m.phase === 'manual') {
    return (
      <DoneRow text={t.manualRow} meta={m.manualAt ? t.date(new Date(m.manualAt)) : undefined}
        action={<Button variant="ghost" size="sm" className="rounded-sm text-muted-foreground" disabled={busy} onClick={() => run(act.undoManual)}>{t.undoManual}</Button>} />
    );
  }
  if (m.phase === 'passed') {
    const local = m.grade?.by === 'local';
    const hasDetail = !!m.result && (!!m.result.summary || m.result.comments.length > 0);
    return (
      <div className="flex flex-col gap-1.5">
        <DoneRow text={t.passedRow}
          meta={m.grade?.finishedAt ? t.gradedOn(t.date(new Date(m.grade.finishedAt)), local) : undefined}
          action={hasDetail ? (
            <Button variant="ghost" size="sm" className="rounded-sm text-muted-foreground" aria-expanded={open} onClick={() => setOpen(v => !v)}>
              {open ? t.collapse : t.seeGrade}
            </Button>
          ) : undefined} />
        {open && m.result && <div className="pl-5.5"><Conclusion result={m.result} local={local} numberOf={numberOf} /></div>}
      </div>
    );
  }
  // grading
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />{t.gradingNote}</p>
      <div className="flex flex-wrap items-center gap-2">
        {m.grade?.session && <Button className="rounded-md" disabled={busy} onClick={() => run(act.discuss)}>{t.openChat}</Button>}
        <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(() => act.gradeInChat(kind))}>{t.regrade}</Button>
      </div>
    </div>
  );
}

/** 需要修改时的两个出口：回到批改那段对话、自己确认已经掌握 */
function ReviseButtons({ m, act, run, busy }: {
  m: DeliverableModel; act: ReturnType<typeof deliverableActions>; run: (fn: () => Promise<unknown>) => void; busy: boolean;
}) {
  const t = texts();
  return (
    <>
      {m.grade?.session && <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(act.discuss)}>{t.discuss}</Button>}
      <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(act.markDone)}>{t.confirmMastered}</Button>
    </>
  );
}

export function UnitDeliverable({ unit: unitParam }: { unit?: string }) {
  const t = texts();
  const data = usePageUnit(unitParam);
  const { busy, error, run } = useRunner();
  const [draft, setDraft] = React.useState<Answers>({});
  const [onlyFix, setOnlyFix] = React.useState(false);
  if (!data.loaded) return <div className="h-16" />;
  const { unit, index } = data;
  if (!unit) return data.notice;
  const m = deliverableModel(unit, data.progress);
  const act = deliverableActions(data, unit, index, m, true);
  const kind = m.kind ?? 'quiz';
  const failure = m.quiz?.status === 'failed' ? m.quiz.error : m.grade?.status === 'failed' ? m.grade.error : '';

  let body: React.ReactNode;
  switch (m.phase) {
    case 'manual':
    case 'passed':
    case 'grading':
      body = <SharedPhase m={m} act={act} run={run} busy={busy} kind={kind} numberOf={refNumber(kind === 'quiz' ? m.questions : m.prompts)} />;
      break;
    case 'choose':
      body = (
        <div className="flex flex-col gap-2">
          <p className="text-ui text-fg-2">{t.chooseHint}</p>
          <div className="grid grid-cols-2 gap-2">
            {(['quiz', 'notes'] as const).map(k => (
              <button key={k} type="button" disabled={busy} onClick={() => run(() => act.generate(k))}
                className="flex flex-col items-start gap-0.5 rounded-lg border border-border-soft px-3.5 py-3 text-left transition-colors duration-150 hover:bg-muted disabled:opacity-50">
                <span className="text-ui font-semibold">{k === 'quiz' ? t.chooseQuiz : t.chooseNotes}</span>
                <span className="text-meta text-muted-foreground">{k === 'quiz' ? t.chooseQuizNote : t.chooseNotesNote}</span>
              </button>
            ))}
          </div>
        </div>
      );
      break;
    case 'generating':
      body = <p className="flex items-center gap-1.5 text-ui text-muted-foreground"><LoaderCircle className="size-3.5 animate-spin" />{t.generating(kind)}</p>;
      break;
    case 'generate':
      body = (
        <div className="flex flex-wrap items-center gap-2">
          <Button className="rounded-md" disabled={busy} onClick={() => run(() => act.generate(kind))}>{m.quiz ? t.regenerate : t.generate(kind)}</Button>
          <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(() => act.generate(kind === 'quiz' ? 'notes' : 'quiz'))}>{t.switchKind(kind)}</Button>
        </div>
      );
      break;
    case 'answering': {
      const value = (id: string) => draft[id] ?? m.answers[id];
      const open = m.questions.filter(q => !m.locked.includes(q.id));
      const left = open.filter(q => !answered(q, value(q.id))).length;
      body = (
        <div className="flex flex-col gap-3.5">
          <ol className="flex flex-col gap-4">
            {m.questions.map((q, i) => (
              <QuizItem key={q.id} q={q} n={i + 1} value={value(q.id)} mode={m.locked.includes(q.id) ? 'locked' : 'answer'}
                onChange={v => setDraft(prev => ({ ...prev, [q.id]: v }))} />
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            <Button className="rounded-md" disabled={busy || left > 0}
              onClick={() => run(async () => {
                await act.submitQuiz({ ...m.answers, ...draft });
                setDraft({});
              })}>
              {busy && <LoaderCircle data-icon="inline-start" className="size-3 animate-spin" />}{t.submitQuiz}
            </Button>
            {left > 0 && <span className="text-meta text-muted-foreground">{t.unanswered(left)}</span>}
          </div>
        </div>
      );
      break;
    }
    case 'ready':
      body = (
        <div className="flex flex-col gap-3">
          <PromptList prompts={m.prompts} />
          <div><Button className="rounded-md" disabled={busy} onClick={() => run(act.startNotes)}>{t.startNotes}</Button></div>
        </div>
      );
      break;
    case 'writing':
      body = (
        <div className="flex flex-col gap-3">
          <p className="text-ui text-fg-2">{t.sheetHint}</p>
          <PromptList prompts={m.prompts} />
          <div className="flex flex-wrap items-center gap-2">
            <Button className="rounded-md" disabled={busy} onClick={() => run(act.openSheet)}>{t.openSheet}</Button>
            <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(() => act.gradeInChat('notes'))}>{t.submit}</Button>
          </div>
        </div>
      );
      break;
    case 'revise':
      if (kind === 'quiz') {
        const local = m.grade?.by === 'local';
        const general = m.result ? { ...m.result, comments: m.result.comments.filter(c => !c.ref || !m.questions.some(q => q.id === c.ref)) } : null;
        const isRight = (q: Question) => q.type === 'choice' && m.answers[q.id] === q.answer;
        const isBlank = (q: Question) => !answered(q, m.answers[q.id]);
        const rightCount = m.questions.filter(isRight).length;
        const blankCount = m.questions.filter(q => q.type === 'short' && isBlank(q)).length;
        const redoCount = m.questions.length - rightCount;
        body = (
          <div className="flex flex-col gap-3">
            <ScoreLine right={rightCount} wrong={m.questions.length - rightCount - blankCount} blank={blankCount} onlyFix={onlyFix} setOnlyFix={setOnlyFix} />
            {general && <Conclusion result={general} local={local} numberOf={refNumber(m.questions)} />}
            <ol className="flex flex-col divide-y divide-border-soft">
              {m.questions.filter(q => !onlyFix || !isRight(q)).map(q => (
                <div key={q.id} className="py-3 first:pt-1">
                  <QuizItem q={q} n={m.questions.indexOf(q) + 1} value={m.answers[q.id]} mode="review"
                    comment={m.result?.comments.filter(c => c.ref === q.id && !(q.type === 'choice' && local)).map(c => c.text).join(' ')} />
                </div>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-2 border-t border-border-soft pt-3">
              <Button className="rounded-md" disabled={busy} onClick={() => run(act.redo)}>{t.redo(redoCount)}</Button>
              <ReviseButtons m={m} act={act} run={run} busy={busy} />
            </div>
          </div>
        );
      } else {
        body = (
          <div className="flex flex-col gap-3">
            {m.result && <Conclusion result={m.result} numberOf={refNumber(m.prompts)} onRef={m.sheet ? () => run(act.openSheet) : undefined} />}
            <div className="flex flex-wrap items-center gap-2">
              {m.sheet
                ? <Button className="rounded-md" disabled={busy} onClick={() => run(act.openSheet)}>{t.openSheet}</Button>
                : <Button className="rounded-md" disabled={busy} onClick={() => run(act.startNotes)}>{t.startNotes}</Button>}
              {m.sheet && <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(() => act.gradeInChat('notes'))}>{t.resubmit}</Button>}
              <ReviseButtons m={m} act={act} run={run} busy={busy} />
            </div>
          </div>
        );
      }
      break;
  }

  return (
    <div className="flex flex-col gap-3 py-2">
      <DeliverableHead title={m.kind ? t.kind[m.kind] : t.deliverable} status={m.status} />
      {body}
      <Problem text={failure || undefined} />
      <Problem text={error || undefined} />
    </div>
  );
}

// ── 作答页：页顶的交付组件 ─────────────────────────────────

/** 笔记作答页页顶：说明、状态、交给助手批改；批改意见和单元页的交付模块同步 */
export function DeliverableSheet({ unit: unitParam }: { unit?: string }) {
  const t = texts();
  const data = usePageUnit(unitParam, 'sheet');
  const { busy, error, run } = useRunner();
  if (!data.loaded) return <div className="h-12" />;
  const { unit, index } = data;
  if (!unit) return data.notice;
  const m = deliverableModel(unit, data.progress);
  const act = deliverableActions(data, unit, index, m, false);
  const failure = m.grade?.status === 'failed' ? m.grade.error : '';
  const done = m.phase === 'manual' || m.phase === 'passed' || m.phase === 'grading';

  return (
    <div className="flex flex-col gap-3 py-2">
      <DeliverableHead title={t.sheetTitle(index + 1)} status={m.status} />
      {done ? <SharedPhase m={m} act={act} run={run} busy={busy} kind="notes" numberOf={refNumber(m.prompts)} /> : (
        <>
          {m.phase === 'revise' && m.result
            ? <Conclusion result={m.result} numberOf={refNumber(m.prompts)} />
            : <p className="text-ui text-fg-2">{t.sheetHere}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button className="rounded-md" disabled={busy} onClick={() => run(() => act.gradeInChat('notes'))}>
              {m.phase === 'revise' ? t.resubmit : t.submit}
            </Button>
            {m.phase === 'revise' && <ReviseButtons m={m} act={act} run={run} busy={busy} />}
            {unitPagePath(unit, data.progress) && (
              <Button variant="ghost" className="rounded-md text-fg-2" disabled={busy} onClick={() => run(act.openUnit)}>{t.backToUnit}</Button>
            )}
          </div>
        </>
      )}
      <Problem text={failure || undefined} />
      <Problem text={error || undefined} />
    </div>
  );
}
