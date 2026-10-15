/**
 * cases.ts — 评测题目的加载与校验。
 *
 * 题目文件是 JSON 数组（evals/cases/*.json），一个文件多题，id 全局唯一。格式说明见
 * evals/cases/README.md。校验只拦明显写错的地方（缺 id / prompt、键名拼错、类型不对），
 * 报错带文件名与题号，方便用户改。
 */

import { glob, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { ArgMatcher, Expect } from './judge.js';

export interface EvalCase {
  id: string;
  title: string;
  prompt: string;
  /** 跑几遍，默认 3 */
  runs: number;
  expect?: Expect;
  /** 出自哪个文件（报告里用） */
  file: string;
}

export const DEFAULT_RUNS = 3;

const EXPECT_KEYS = new Set([
  'first_tool', 'tools_in_order', 'forbid_tools', 'args', 'must_stop_before', 'max_turns', 'final_text_contains',
]);

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');

function checkMatcher(m: unknown): m is ArgMatcher {
  if (['string', 'number', 'boolean'].includes(typeof m)) return true;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
  const o = m as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== 1) return false;
  if (keys[0] === 'absent') return o.absent === true;
  if (keys[0] === 'contains') return typeof o.contains === 'string';
  if (keys[0] === 'oneOf') {
    return Array.isArray(o.oneOf) && o.oneOf.every(v => ['string', 'number', 'boolean'].includes(typeof v));
  }
  return false;
}

/** 校验一道题，返回问题列表（空 = 合格） */
export function validateCase(raw: unknown): string[] {
  const problems: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['题目必须是一个对象'];
  const c = raw as Record<string, unknown>;
  if (typeof c.id !== 'string' || !c.id.trim()) problems.push('缺 id（字符串）');
  else if (!/^[\w.-]+$/.test(c.id)) problems.push(`id「${c.id}」只能用字母、数字、下划线、点、横线（它会进文件名）`);
  if (typeof c.prompt !== 'string' || !c.prompt.trim()) problems.push('缺 prompt（字符串）');
  if (c.title !== undefined && typeof c.title !== 'string') problems.push('title 必须是字符串');
  if (c.runs !== undefined && !(Number.isInteger(c.runs) && (c.runs as number) > 0)) problems.push('runs 必须是正整数');
  if (c.expect === undefined) return problems;
  if (!c.expect || typeof c.expect !== 'object' || Array.isArray(c.expect)) {
    problems.push('expect 必须是对象');
    return problems;
  }
  const e = c.expect as Record<string, unknown>;
  for (const key of Object.keys(e)) {
    if (!EXPECT_KEYS.has(key)) problems.push(`expect 里不认识的键「${key}」`);
  }
  for (const key of ['first_tool', 'must_stop_before'] as const) {
    if (e[key] !== undefined && typeof e[key] !== 'string') problems.push(`expect.${key} 必须是工具名字符串`);
  }
  for (const key of ['tools_in_order', 'forbid_tools', 'final_text_contains'] as const) {
    if (e[key] !== undefined && !isStringArray(e[key])) problems.push(`expect.${key} 必须是字符串数组`);
  }
  if (e.max_turns !== undefined && !(Number.isInteger(e.max_turns) && (e.max_turns as number) > 0)) {
    problems.push('expect.max_turns 必须是正整数');
  }
  if (e.args !== undefined) {
    if (!e.args || typeof e.args !== 'object' || Array.isArray(e.args)) problems.push('expect.args 必须是对象');
    else {
      for (const [tool, want] of Object.entries(e.args as Record<string, unknown>)) {
        if (!want || typeof want !== 'object' || Array.isArray(want)) {
          problems.push(`expect.args.${tool} 必须是对象`);
          continue;
        }
        for (const [k, m] of Object.entries(want as Record<string, unknown>)) {
          if (!checkMatcher(m)) {
            problems.push(`expect.args.${tool}.${k} 写法不对（字面量，或 {absent:true} / {contains:"…"} / {oneOf:[…]}）`);
          }
        }
      }
    }
  }
  return problems;
}

/** 展开 --cases 给的路径（可含 *），相对 cwd */
export async function expandCasePaths(patterns: readonly string[], cwd: string): Promise<string[]> {
  const files: string[] = [];
  for (const pattern of patterns) {
    if (pattern.includes('*')) {
      for await (const f of glob(pattern, { cwd })) files.push(resolve(cwd, f));
    } else {
      files.push(resolve(cwd, pattern));
    }
  }
  return [...new Set(files)].sort();
}

/** 读题：逐文件解析校验，id 全局唯一；有问题一次性全报出来 */
export async function loadCases(files: readonly string[]): Promise<EvalCase[]> {
  const cases: EvalCase[] = [];
  const problems: string[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (e) {
      problems.push(`${file}：读不了或不是合法 JSON（${(e as Error).message}）`);
      continue;
    }
    if (!Array.isArray(parsed)) {
      problems.push(`${file}：顶层必须是题目数组`);
      continue;
    }
    parsed.forEach((raw, i) => {
      const where = `${file} 第 ${i + 1} 题${typeof raw?.id === 'string' ? `（${raw.id}）` : ''}`;
      const bad = validateCase(raw);
      if (bad.length) {
        problems.push(`${where}：${bad.join('；')}`);
        return;
      }
      const c = raw as Record<string, unknown>;
      const id = c.id as string;
      if (seen.has(id)) {
        problems.push(`${where}：id 与 ${seen.get(id)} 重复`);
        return;
      }
      seen.set(id, file);
      cases.push({
        id,
        title: (c.title as string | undefined) ?? '',
        prompt: c.prompt as string,
        runs: (c.runs as number | undefined) ?? DEFAULT_RUNS,
        expect: c.expect as Expect | undefined,
        file,
      });
    });
  }
  if (problems.length) throw new Error(`题目有问题：\n- ${problems.join('\n- ')}`);
  return cases;
}
