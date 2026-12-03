/**
 * assessment.ts — 助手交回结果的格式（学习计划改版批 1）：结果种类、JSON Schema、校验。
 *
 * 模型和 app 之间只认这一份：
 *   · 助手端 submit_result 工具的参数就是这里的 schema（packages/agent/src/tools/submitResult.ts），
 *     执行时再用 validateResult 做 schema 表达不了的检查（题号不重复、答案在选项范围内），不合格把错误交回模型改；
 *   · 渲染端写进主题数据之前用同一个 validateResult 再查一遍（数据只由 app 写，不信任跨进程来的值）。
 * 纯函数，不带运行时依赖。
 */

/**
 * 结果种类：
 *   quiz           自测题（单选 + 简答）
 *   notes-prompts  笔记题（每题带写作提示）
 *   grade          批改结论
 *   json           任意 JSON（模块自己写的 assistant.run 任务，没有约定格式）
 */
export const RESULT_KINDS = ['quiz', 'notes-prompts', 'grade', 'json'] as const;
export type ResultKind = (typeof RESULT_KINDS)[number];

export function isResultKind(value: unknown): value is ResultKind {
  return typeof value === 'string' && (RESULT_KINDS as readonly string[]).includes(value);
}

export type Question =
  | { id: string; type: 'choice'; q: string; options: string[]; answer: number; explain: string; source?: string }
  | { id: string; type: 'short'; q: string; source?: string };

export interface Prompt {
  id: string;
  q: string;
  hint?: string;
  source?: string;
}

export interface GradeComment {
  /** 对应哪一题（题号）；整体意见不写 */
  ref?: string;
  text: string;
}

export interface Grade {
  verdict: 'pass' | 'revise';
  summary: string;
  comments: GradeComment[];
}

export interface ResultValues {
  quiz: { questions: Question[] };
  'notes-prompts': { prompts: Prompt[] };
  grade: Grade;
  json: unknown;
}

/**
 * 结果去处：交回的结果写进主题 `topic` 的共享数据 `data` 的 `key` 键，格式按 `kind`。
 * 后台任务和对话都可以带一个；会话带了它才有 submit_result。
 */
export interface ResultBinding {
  /** 主题目录（相对 wiki 根） */
  topic: string;
  /** 共享数据名（<主题>/.data/<data>.json） */
  data: string;
  key: string;
  kind: ResultKind;
}

export function isResultBinding(value: unknown): value is ResultBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const b = value as Record<string, unknown>;
  return typeof b.topic === 'string' && typeof b.data === 'string' && typeof b.key === 'string' && isResultKind(b.kind);
}

// ── 上限 ────────────────────────────────────────────────────────────────

export const QUIZ_MAX_QUESTIONS = 10;
export const NOTES_MAX_PROMPTS = 5;
export const CHOICE_MIN_OPTIONS = 2;
export const CHOICE_MAX_OPTIONS = 6;
export const GRADE_MAX_COMMENTS = 20;
/** 结果序列化后最多这么多字节（和 assistant.run 的 input 同一个口径） */
export const RESULT_MAX_BYTES = 64 * 1024;

// ── JSON Schema（submit_result 的参数）──────────────────────────────────────
//
// 描述写给模型看：字段是什么、怎么写。json 种类的参数包一层 { result }，其余种类参数就是结果本身。

type Schema = Record<string, unknown>;

const str = (description: string): Schema => ({ type: 'string', description });

const questionSchema: Schema = {
  type: 'object',
  properties: {
    id: str('题号，本次结果里唯一，如 "q1"'),
    type: { type: 'string', enum: ['choice', 'short'], description: 'choice = 单选；short = 简答' },
    q: str('题目'),
    options: { type: 'array', items: { type: 'string' }, description: `单选题的选项（${CHOICE_MIN_OPTIONS}–${CHOICE_MAX_OPTIONS} 个，不带 A/B 前缀）；简答题不写` },
    answer: { type: 'integer', description: '单选题正确选项的下标，从 0 开始；简答题不写' },
    explain: str('单选题的解析：为什么对、其他为什么错；简答题不写'),
    source: str('出处：依据的材料标题或链接，可带章节'),
  },
  required: ['id', 'type', 'q'],
};

const promptSchema: Schema = {
  type: 'object',
  properties: {
    id: str('题号，本次结果里唯一，如 "p1"'),
    q: str('题目'),
    hint: str('写作提示：可以从哪几方面写'),
    source: str('出处：依据的材料标题或链接，可带章节'),
  },
  required: ['id', 'q'],
};

export const RESULT_SCHEMAS: Record<ResultKind, Schema> = {
  quiz: {
    type: 'object',
    properties: {
      questions: { type: 'array', items: questionSchema, minItems: 1, maxItems: QUIZ_MAX_QUESTIONS, description: '自测题，按顺序' },
    },
    required: ['questions'],
  },
  'notes-prompts': {
    type: 'object',
    properties: {
      prompts: { type: 'array', items: promptSchema, minItems: 1, maxItems: NOTES_MAX_PROMPTS, description: '笔记题，按顺序' },
    },
    required: ['prompts'],
  },
  grade: {
    type: 'object',
    properties: {
      verdict: { type: 'string', enum: ['pass', 'revise'], description: 'pass = 通过；revise = 需要修改' },
      summary: str('一句话结论'),
      comments: {
        type: 'array',
        maxItems: GRADE_MAX_COMMENTS,
        description: '每题一句意见',
        items: {
          type: 'object',
          properties: { ref: str('对应的题号；整体意见不写'), text: str('意见') },
          required: ['text'],
        },
      },
    },
    required: ['verdict', 'summary', 'comments'],
  },
  json: {
    type: 'object',
    properties: { result: { description: '交回的结果，任意 JSON 值' } },
    required: ['result'],
  },
};

/** submit_result 的参数 → 结果值（json 种类拆掉外面那层 { result }） */
export function resultFromParams(kind: ResultKind, params: unknown): unknown {
  if (kind !== 'json') return params;
  return params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>).result : undefined;
}

// ── 校验 ────────────────────────────────────────────────────────────────

export type ResultCheck<K extends ResultKind = ResultKind> =
  | { ok: true; value: ResultValues[K] }
  | { ok: false; errors: string[] };

type Lang = 'zh' | 'en';

const MSG = {
  zh: {
    notObject: (at: string) => `${at} 应该是对象`,
    notArray: (at: string) => `${at} 应该是数组`,
    count: (at: string, min: number, max: number) => `${at} 应该有 ${min}–${max} 项`,
    text: (at: string) => `${at} 应该是不为空的文字`,
    optText: (at: string) => `${at} 写了就应该是文字`,
    dupId: (at: string, id: string) => `${at} 的题号「${id}」重复了`,
    type: (at: string) => `${at} 只能是 "choice" 或 "short"`,
    answer: (at: string, n: number) => `${at} 应该是 0–${n - 1} 的整数（选项下标）`,
    verdict: (at: string) => `${at} 只能是 "pass" 或 "revise"`,
    notJson: '结果不是 JSON 值',
    tooLarge: (max: number) => `结果太大，超过了 ${Math.round(max / 1024)} KB`,
  },
  en: {
    notObject: (at: string) => `${at} should be an object`,
    notArray: (at: string) => `${at} should be an array`,
    count: (at: string, min: number, max: number) => `${at} should have ${min}–${max} items`,
    text: (at: string) => `${at} should be non-empty text`,
    optText: (at: string) => `${at} should be text when present`,
    dupId: (at: string, id: string) => `${at}: id "${id}" is used twice`,
    type: (at: string) => `${at} must be "choice" or "short"`,
    answer: (at: string, n: number) => `${at} should be an integer 0–${n - 1} (option index)`,
    verdict: (at: string) => `${at} must be "pass" or "revise"`,
    notJson: 'The result is not a JSON value',
    tooLarge: (max: number) => `The result is too large (over ${Math.round(max / 1024)} KB)`,
  },
} as const;

type Messages = (typeof MSG)[Lang];

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

class Checker {
  readonly errors: string[] = [];
  constructor(readonly m: Messages) {}

  text(v: unknown, at: string): string {
    if (typeof v === 'string' && v.trim()) return v.trim();
    this.errors.push(this.m.text(at));
    return '';
  }

  /** 可选文字：没写、写了空串都当没写 */
  optText(v: unknown, at: string): string | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string') {
      this.errors.push(this.m.optText(at));
      return undefined;
    }
    return v.trim() || undefined;
  }

  list(v: unknown, at: string, min: number, max: number): unknown[] {
    if (!Array.isArray(v)) {
      this.errors.push(this.m.notArray(at));
      return [];
    }
    if (v.length < min || v.length > max) this.errors.push(this.m.count(at, min, max));
    return v;
  }

  /** 题号不重复 */
  ids(items: Array<{ id: string }>, at: string): void {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      if (!item.id) return;
      if (seen.has(item.id)) this.errors.push(this.m.dupId(`${at}[${i}].id`, item.id));
      seen.add(item.id);
    });
  }
}

function checkQuestion(c: Checker, v: unknown, at: string): Question {
  if (!isObject(v)) {
    c.errors.push(c.m.notObject(at));
    return { id: '', type: 'short', q: '' };
  }
  const id = c.text(v.id, `${at}.id`);
  const q = c.text(v.q, `${at}.q`);
  const source = c.optText(v.source, `${at}.source`);
  const extra = source ? { source } : {};
  if (v.type === 'short') return { id, type: 'short', q, ...extra };
  if (v.type !== 'choice') {
    c.errors.push(c.m.type(`${at}.type`));
    return { id, type: 'short', q, ...extra };
  }
  const options = c.list(v.options, `${at}.options`, CHOICE_MIN_OPTIONS, CHOICE_MAX_OPTIONS)
    .map((o, i) => c.text(o, `${at}.options[${i}]`));
  const answer = v.answer;
  if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < 0 || answer >= Math.max(options.length, 1)) {
    c.errors.push(c.m.answer(`${at}.answer`, Math.max(options.length, 1)));
  }
  const explain = c.text(v.explain, `${at}.explain`);
  return { id, type: 'choice', q, options, answer: typeof answer === 'number' ? answer : 0, explain, ...extra };
}

function checkPrompt(c: Checker, v: unknown, at: string): Prompt {
  if (!isObject(v)) {
    c.errors.push(c.m.notObject(at));
    return { id: '', q: '' };
  }
  const id = c.text(v.id, `${at}.id`);
  const q = c.text(v.q, `${at}.q`);
  const hint = c.optText(v.hint, `${at}.hint`);
  const source = c.optText(v.source, `${at}.source`);
  return { id, q, ...(hint ? { hint } : {}), ...(source ? { source } : {}) };
}

function checkGrade(c: Checker, v: unknown): Grade {
  if (!isObject(v)) {
    c.errors.push(c.m.notObject('result'));
    return { verdict: 'revise', summary: '', comments: [] };
  }
  const verdict = v.verdict === 'pass' || v.verdict === 'revise' ? v.verdict : null;
  if (!verdict) c.errors.push(c.m.verdict('verdict'));
  const summary = c.text(v.summary, 'summary');
  const comments = c.list(v.comments, 'comments', 0, GRADE_MAX_COMMENTS).map((item, i): GradeComment => {
    const at = `comments[${i}]`;
    if (!isObject(item)) {
      c.errors.push(c.m.notObject(at));
      return { text: '' };
    }
    const text = c.text(item.text, `${at}.text`);
    const ref = c.optText(item.ref, `${at}.ref`);
    return ref ? { ref, text } : { text };
  });
  return { verdict: verdict ?? 'revise', summary, comments };
}

function jsonSize(value: unknown): number | null {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? null : new TextEncoder().encode(json).length;
  } catch {
    return null;
  }
}

/**
 * 校验并整理一份结果：去掉多余字段、修剪文字。通过时 value 是整理后的值；不通过时 errors 是给模型看的逐条说明。
 */
export function validateResult<K extends ResultKind>(kind: K, value: unknown, lang: Lang = 'zh'): ResultCheck<K> {
  const m = MSG[lang];
  const size = jsonSize(value);
  if (size === null) return { ok: false, errors: [m.notJson] };
  if (size > RESULT_MAX_BYTES) return { ok: false, errors: [m.tooLarge(RESULT_MAX_BYTES)] };
  if (kind === 'json') return { ok: true, value: value as ResultValues[K] };

  const c = new Checker(m);
  let out: unknown;
  if (kind === 'grade') {
    out = checkGrade(c, value);
  } else if (!isObject(value)) {
    c.errors.push(m.notObject('result'));
  } else if (kind === 'quiz') {
    const questions = c.list(value.questions, 'questions', 1, QUIZ_MAX_QUESTIONS).map((q, i) => checkQuestion(c, q, `questions[${i}]`));
    c.ids(questions, 'questions');
    out = { questions };
  } else {
    const prompts = c.list(value.prompts, 'prompts', 1, NOTES_MAX_PROMPTS).map((p, i) => checkPrompt(c, p, `prompts[${i}]`));
    c.ids(prompts, 'prompts');
    out = { prompts };
  }
  return c.errors.length > 0 ? { ok: false, errors: c.errors } : { ok: true, value: out as ResultValues[K] };
}
