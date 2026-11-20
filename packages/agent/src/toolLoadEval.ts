/**
 * toolLoadEval.ts — 中途加载应用工具两种接法（activate / inline）的实测：同一组题各跑若干遍，
 * 记缓存命中（Pi 的 usage.cacheRead 占输入的比例）和演示应用工具参数填对的比例。
 *
 * 每道题都要先 tool_search 加载演示应用的工具再调；每遍一个不落盘的新会话，不附位置行，不碰用户的库。
 * 命令行入口在 scripts/tool-load-eval.ts；faux = true 时换成脚本化的假模型，只验流程、不发请求。
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import type { McpToolDeps } from '@reading/core/tools';

import { createWenjiAgent, type ThinkingLevel, type WenjiAgent } from './agent.js';
import { demoApp } from './apps/demoApp.js';
import type { WenjiModelId } from './models.js';
import { TOOL_SEARCH_TOOL, type ToolLoadMode } from './tools/toolSearch.js';

export interface ToolLoadCase {
  id: string;
  prompt: string;
  /** 期望最后调到的工具与参数（列出的键要逐个相等） */
  expect: { tool: string; args: Record<string, unknown> };
}

export const TOOL_LOAD_CASES: readonly ToolLoadCase[] = [
  { id: 'status', prompt: '看一下演示应用现在是什么状态。', expect: { tool: 'demo_status', args: {} } },
  {
    id: 'card-basic',
    prompt: '在演示应用里做一张红色的卡片，标题叫「周报」。',
    expect: { tool: 'demo_make_card', args: { title: '周报', color: 'red' } },
  },
  {
    id: 'card-full',
    prompt: '用演示应用做一张蓝色的大卡片，标题「读书清单」，放到最上面。',
    expect: { tool: 'demo_make_card', args: { title: '读书清单', color: 'blue', size: 'large', pinned: true } },
  },
  {
    id: 'card-green',
    prompt: '演示应用：帮我建个绿色小卡片，题目是 Q4 计划。',
    expect: { tool: 'demo_make_card', args: { title: 'Q4 计划', color: 'green', size: 'small' } },
  },
];

export interface RequestUsage {
  /** 这次请求的全部输入 token（未命中 + 命中 + 写入） */
  prompt: number;
  cacheRead: number;
  /** 在 tool_search 加载之后发的请求 */
  afterLoad: boolean;
}

export interface ToolLoadRecord {
  mode: ToolLoadMode;
  caseId: string;
  repeat: number;
  /** 调期望工具之前先用 tool_search 加载过它 */
  loadedFirst: boolean;
  /** 期望工具有一次成功的调用 */
  called: boolean;
  /** 最后一次成功调用的参数与期望一致 */
  argsOk: boolean;
  /** 期望工具失败的调用次数（没加载就调、参数校验不过） */
  failedCalls: number;
  args?: Record<string, unknown>;
  requests: RequestUsage[];
  error?: string;
}

export interface ToolLoadSummary {
  mode: ToolLoadMode;
  runs: number;
  calledRate: number;
  argsOkRate: number;
  loadedFirstRate: number;
  /** 全部请求的缓存命中比例 */
  cacheHitRate: number;
  /** 加载之后那些请求的缓存命中比例（两种接法的差别主要在这里） */
  cacheHitRateAfterLoad: number;
}

type Msg = {
  role: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  details?: unknown;
  content?: unknown;
  usage?: { input: number; cacheRead: number; cacheWrite: number };
};

function argsMatch(actual: Record<string, unknown>, expected: Record<string, unknown>): boolean {
  return Object.entries(expected).every(([key, value]) => actual[key] === value);
}

/** 一遍跑完后的会话消息 → 一条记录 */
export function recordOf(messages: readonly unknown[], c: ToolLoadCase, mode: ToolLoadMode, repeat: number): ToolLoadRecord {
  const msgs = messages as Msg[];
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (const m of msgs) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue;
    for (const block of m.content as Array<{ type: string; id?: string; name?: string; arguments?: Record<string, unknown> }>) {
      if (block.type === 'toolCall' && block.id) calls.set(block.id, { name: block.name ?? '', args: block.arguments ?? {} });
    }
  }
  let loaded = false;
  let loadedFirst = false;
  let failedCalls = 0;
  let last: Record<string, unknown> | undefined;
  const requests: RequestUsage[] = [];
  for (const m of msgs) {
    if (m.role === 'assistant' && m.usage) {
      const u = m.usage;
      requests.push({ prompt: u.input + u.cacheRead + u.cacheWrite, cacheRead: u.cacheRead, afterLoad: loaded });
    }
    if (m.role !== 'toolResult') continue;
    if (m.toolName === TOOL_SEARCH_TOOL && !m.isError) {
      const names = (m.details as { loaded?: string[] } | undefined)?.loaded ?? [];
      if (names.includes(c.expect.tool)) loaded = true;
    }
    if (m.toolName === c.expect.tool) {
      if (m.isError) failedCalls++;
      else {
        if (last === undefined) loadedFirst = loaded && failedCalls === 0;
        last = calls.get(m.toolCallId ?? '')?.args ?? {};
      }
    }
  }
  return {
    mode, caseId: c.id, repeat, loadedFirst, called: last !== undefined,
    argsOk: last !== undefined && argsMatch(last, c.expect.args), failedCalls, args: last, requests,
  };
}

function rate(n: number, d: number): number {
  return d === 0 ? 0 : n / d;
}

export function summarize(records: readonly ToolLoadRecord[]): ToolLoadSummary[] {
  const modes = [...new Set(records.map(r => r.mode))];
  return modes.map(mode => {
    const rs = records.filter(r => r.mode === mode);
    const reqs = rs.flatMap(r => r.requests);
    const after = reqs.filter(q => q.afterLoad);
    const sum = (qs: RequestUsage[], key: 'prompt' | 'cacheRead') => qs.reduce((n, q) => n + q[key], 0);
    return {
      mode,
      runs: rs.length,
      calledRate: rate(rs.filter(r => r.called).length, rs.length),
      argsOkRate: rate(rs.filter(r => r.argsOk).length, rs.length),
      loadedFirstRate: rate(rs.filter(r => r.loadedFirst).length, rs.length),
      cacheHitRate: rate(sum(reqs, 'cacheRead'), sum(reqs, 'prompt')),
      cacheHitRateAfterLoad: rate(sum(after, 'cacheRead'), sum(after, 'prompt')),
    };
  });
}

/** 脚本化的假模型：先 select 加载期望工具，再照期望参数调它，最后一句话收尾 */
export function fauxStreamFor(c: ToolLoadCase) {
  const core = createFauxCore({ provider: 'deepseek' });
  core.setResponses([
    fauxAssistantMessage(fauxToolCall(TOOL_SEARCH_TOOL, { query: `select:${c.expect.tool}` }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxToolCall(c.expect.tool, c.expect.args as Parameters<typeof fauxToolCall>[1]), { stopReason: 'toolUse' }),
    fauxAssistantMessage('好了。'),
  ]);
  return core.streamSimple;
}

export interface ToolLoadEvalOptions {
  modes?: readonly ToolLoadMode[];
  repeats?: number;
  cases?: readonly ToolLoadCase[];
  model?: WenjiModelId;
  thinkingLevel?: ThinkingLevel;
  /** 默认环境变量 DEEPSEEK_API_KEY → 钥匙串（createWenjiAgent 的老逻辑） */
  apiKey?: string;
  /** 换成脚本化的假模型，不发请求 */
  faux?: boolean;
  onRecord?: (record: ToolLoadRecord) => void;
}

export async function runToolLoadEval(opts: ToolLoadEvalOptions = {}): Promise<{ records: ToolLoadRecord[]; summary: ToolLoadSummary[] }> {
  const base = mkdtempSync(join(tmpdir(), 'wenji-tool-load-'));
  const wikiRoot = join(base, 'wiki');
  const dataDir = join(base, 'data');
  mkdirSync(wikiRoot, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  // 演示题用不到深读工具：不开用户的库，app 一律当没开
  const ports = {
    deps: { uiLanguage: async () => 'zh' } as unknown as McpToolDeps,
    isAppRunning: async () => false,
    callApp: async () => {
      throw new Error('评测里 app 当作没开');
    },
  };
  const records: ToolLoadRecord[] = [];
  try {
    for (const mode of opts.modes ?? ['activate', 'inline']) {
      for (let repeat = 0; repeat < (opts.repeats ?? 3); repeat++) {
        for (const c of opts.cases ?? TOOL_LOAD_CASES) {
          let agent: WenjiAgent | null = null;
          let record: ToolLoadRecord;
          try {
            agent = await createWenjiAgent({
              dataDir, wikiRoot, lang: 'zh', model: opts.model, thinkingLevel: opts.thinkingLevel,
              apiKey: opts.apiKey ?? (opts.faux ? 'faux-key' : undefined),
              session: 'memory', ports, userContext: false, interactive: false,
              apps: [demoApp('zh')], toolLoadMode: mode,
            });
            if (opts.faux) agent.session.agent.streamFunction = fauxStreamFor(c);
            await agent.send(c.prompt);
            record = recordOf(agent.session.messages, c, mode, repeat);
          } catch (e) {
            record = {
              mode, caseId: c.id, repeat, loadedFirst: false, called: false, argsOk: false, failedCalls: 0, requests: [],
              error: e instanceof Error ? e.message : String(e),
            };
          } finally {
            agent?.dispose();
          }
          records.push(record);
          opts.onRecord?.(record);
        }
      }
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  return { records, summary: summarize(records) };
}
