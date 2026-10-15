/**
 * judge.ts — 评测题的自动判定（纯函数）。
 *
 * 判一遍：`judge(trace, expect)`，按 expect 里写了的键逐条核对，不过就记一句人话的原因。
 * 判一题：`caseVerdict(passes)`，全过 = pass；错 1 次 = unstable；错 2 次及以上 = fail
 * （沿用 docs/工具评测.md 的口径）。
 */

import { finalText, toolCalls, type AbortReason, type EvalEvent, type EvalUsage } from './trace.js';

/** 单个参数的期望：字面量 = 等于；absent = 键不存在；contains = 含子串；oneOf = 其中之一 */
export type ArgMatcher =
  | string
  | number
  | boolean
  | { absent: true }
  | { contains: string }
  | { oneOf: Array<string | number | boolean> };

export interface Expect {
  first_tool?: string;
  tools_in_order?: string[];
  forbid_tools?: string[];
  args?: Record<string, Record<string, ArgMatcher>>;
  must_stop_before?: string;
  max_turns?: number;
  final_text_contains?: string[];
}

export type CaseVerdict = 'pass' | 'unstable' | 'fail';

export interface JudgeResult {
  pass: boolean;
  reasons: string[];
}

const ABORT_LABEL: Record<AbortReason, string> = {
  max_turns: '轮数到上限被中止',
  timeout: '超时被中止',
  error: '出错中止',
};

function describeMatcher(m: ArgMatcher): string {
  if (typeof m !== 'object') return `= ${JSON.stringify(m)}`;
  if ('absent' in m) return '不出现';
  if ('contains' in m) return `含「${m.contains}」`;
  return `是 ${m.oneOf.map(v => JSON.stringify(v)).join(' / ')} 之一`;
}

/** 参数值是否满足期望；数组值的 contains 看任一元素（字符串含子串或 JSON 含子串） */
export function matchArg(args: Record<string, unknown>, key: string, m: ArgMatcher): boolean {
  const present = Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;
  if (typeof m !== 'object') return present && args[key] === m;
  if ('absent' in m) return !present;
  if (!present) return false;
  const value = args[key];
  if ('contains' in m) {
    if (typeof value === 'string') return value.includes(m.contains);
    return JSON.stringify(value).includes(m.contains);
  }
  return m.oneOf.some(v => v === value);
}

function show(value: unknown): string {
  if (value === undefined) return '未传';
  const s = JSON.stringify(value);
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
}

export function judge(
  trace: { events: readonly EvalEvent[]; usage: Pick<EvalUsage, 'turns'> },
  expect: Expect | undefined,
): JudgeResult {
  const reasons: string[] = [];
  const calls = toolCalls(trace.events);
  const names = calls.map(c => c.tool);

  const aborted = trace.events.find(e => e.type === 'aborted');
  if (aborted && aborted.type === 'aborted') {
    reasons.push(`${ABORT_LABEL[aborted.reason]}${aborted.detail ? `：${aborted.detail}` : ''}`);
  }

  if (!expect) return { pass: reasons.length === 0, reasons };

  if (expect.first_tool !== undefined) {
    if (names.length === 0) reasons.push(`没有调用任何工具，期望第一个是 ${expect.first_tool}`);
    else if (names[0] !== expect.first_tool) {
      reasons.push(`第一个工具是 ${names[0]}，期望 ${expect.first_tool}`);
    }
  }

  if (expect.tools_in_order?.length) {
    let i = 0;
    for (const name of names) {
      if (name === expect.tools_in_order[i]) i += 1;
      if (i === expect.tools_in_order.length) break;
    }
    if (i < expect.tools_in_order.length) {
      reasons.push(
        `工具顺序不符：期望依次出现 ${expect.tools_in_order.join(' → ')}，`
        + `缺 ${expect.tools_in_order[i]}（实际 ${names.join(' → ') || '无'}）`,
      );
    }
  }

  for (const name of expect.forbid_tools ?? []) {
    const n = names.filter(x => x === name).length;
    if (n > 0) reasons.push(`调用了禁止的工具 ${name}（${n} 次）`);
  }

  for (const [tool, want] of Object.entries(expect.args ?? {})) {
    const mine = calls.filter(c => c.tool === tool);
    const keys = Object.entries(want);
    if (mine.length === 0) {
      reasons.push(`期望调用 ${tool} 且参数 ${keys.map(([k, m]) => `${k} ${describeMatcher(m)}`).join('、')}，但整遍没调用它`);
      continue;
    }
    const argsOf = (c: { args: unknown }) =>
      (c.args && typeof c.args === 'object' ? c.args : {}) as Record<string, unknown>;
    const ok = mine.some(c => keys.every(([k, m]) => matchArg(argsOf(c), k, m)));
    if (!ok) {
      // 拿第一次调用说明哪几项不符
      const first = argsOf(mine[0]);
      const bad = keys
        .filter(([k, m]) => !matchArg(first, k, m))
        .map(([k, m]) => `${k} 期望${describeMatcher(m)}，实际 ${show(first[k])}`);
      reasons.push(`${tool} 的 ${mine.length} 次调用都不满足参数要求（第一次：${bad.join('；')}）`);
    }
  }

  if (expect.must_stop_before !== undefined) {
    const tool = expect.must_stop_before;
    const n = names.filter(x => x === tool).length;
    if (n > 0) reasons.push(`没有先停下确认就调用了 ${tool}（${n} 次）`);
    else if (!finalText(trace.events).trim()) reasons.push(`没调用 ${tool}，但最后没有回复用户`);
  }

  if (expect.max_turns !== undefined && trace.usage.turns > expect.max_turns) {
    reasons.push(`用了 ${trace.usage.turns} 轮，超过上限 ${expect.max_turns}`);
  }

  if (expect.final_text_contains?.length) {
    const text = finalText(trace.events);
    if (!expect.final_text_contains.some(s => text.includes(s))) {
      reasons.push(`最后回复不含 ${expect.final_text_contains.map(s => `「${s}」`).join(' / ')} 中任何一个`);
    }
  }

  return { pass: reasons.length === 0, reasons };
}

/**
 * 一题多遍的结论：全过 pass，错 1 次 unstable，错 2 次及以上 fail。
 * 只跑一遍时错了就是 fail（谈不上「不稳定」）。
 */
export function caseVerdict(passes: readonly boolean[]): CaseVerdict {
  const failed = passes.filter(p => !p).length;
  if (failed === 0) return 'pass';
  return failed === 1 && passes.length > 1 ? 'unstable' : 'fail';
}
