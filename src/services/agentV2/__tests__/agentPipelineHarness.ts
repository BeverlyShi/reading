/**
 * agentPipelineHarness.ts — agent 端到端回归的共用基建（硬切 §2.9-1）
 *
 * 只 mock 两层，其余全是生产代码：
 *  1. `callModelStream` 换成脚本化模型——按轮返回预设的 tool_calls 或最终文本，模拟真实决策序列；
 *  2. 外部 IO（searchBooks / webSearch / readWebpage）与登记簿写入换成内存桩，登记簿桩复刻
 *     真实语义（candidateRef 幂等短路 + alias_ordinal 自增），别名分配口径与库里一致。
 *
 * 驱动器（agentDriver）、工具执行器（toolRuntime）、护栏（guards）、出口校验（exitCheck）
 * 与 system prompt 组装都走真实实现，所以这套 harness 覆盖的是它们四者的真实协作，
 * 而不是「各自的单测再抄一遍」。
 */

import {
  runAgentLoop,
  type AgentDriverDeps,
  type AgentRunEvent,
  type AgentRunResult,
} from '../agent/agentDriver';
import { assembleTaskPacket, type AssembleTaskPacketInput } from '../agent/contextAssembly';
import { DEFAULT_AGENT_LIMITS, type AgentLimits } from '../agent/limits';
import { createToolRuntime, type ToolRuntimeDeps } from '../agent/toolRuntime';
import type { CandidateSnapshotUpgrade } from '../persistence/registryAttemptStore';
import type { NormalizedSearchResult, SearchAttemptRecord, SearchCandidateRecord } from '../protocol';
import type { ChatResult, LlmMessage, LlmUsage } from '../../llm/types';
import type { BookSearchInput } from '../research/tools/searchBooks';
import type { WebSearchResult } from '../../webSearchService';
import type { ReadWebpageResult } from '../../webReadService';

/** 日期固定：真实 system prompt 里会写当天日期，断言不该随跑测时间漂 */
export const FIXED_DATE_LINE = '2026-08-11（星期二）';

// ── 脚本化模型 ────────────────────────────────────────────────────────────

export interface ScriptedRound {
  /** 本轮发出的工具调用；省略即本轮为终局文本轮 */
  toolCalls?: { name: string; args: Record<string, unknown> | string; id?: string }[];
  /** 终局轮的答案文本；工具轮给了也照样回传（模拟「先说一句再调工具」） */
  content?: string;
  usage?: LlmUsage;
  reasoningContent?: string;
}

/** 一轮脚本：正常返回，或直接抛（模拟 provider 故障 / 用户中止） */
export type ScriptStep = ScriptedRound | Error;

export interface ModelCallRecord {
  messages: LlmMessage[];
  toolChoice: 'auto' | 'none';
  /** 本轮传给模型的工具列表（政策裁剪后的结果） */
  toolNames: string[];
}

export interface ScriptedModel {
  callModelStream: AgentDriverDeps['callModelStream'];
  /** 每轮实际发出的请求快照，按轮次排列 */
  calls: ModelCallRecord[];
}

function argsJsonOf(args: Record<string, unknown> | string): string {
  return typeof args === 'string' ? args : JSON.stringify(args);
}

/** 按轮回放脚本；脚本用尽仍被调用即抛错，避免「多跑一轮」被静默吞掉 */
export function scriptedModel(script: ScriptStep[]): ScriptedModel {
  const calls: ModelCallRecord[] = [];
  let round = 0;

  const callModelStream: AgentDriverDeps['callModelStream'] = async (messages, opts) => {
    calls.push({
      messages,
      toolChoice: opts.toolChoice,
      toolNames: (opts.tools as { function: { name: string } }[]).map(tool => tool.function.name),
    });
    const step = script[round];
    round += 1;
    if (step === undefined) throw new Error(`脚本用尽：驱动器跑到了第 ${round} 轮`);
    if (step instanceof Error) throw step;

    const toolCalls = (step.toolCalls ?? []).map((call, index) => ({
      id: call.id ?? `call_${round}_${index + 1}`,
      type: 'function',
      function: { name: call.name, arguments: argsJsonOf(call.args) },
    }));
    if (toolCalls.length > 0) opts.onToolCallStart?.();
    else opts.onAnswerDelta(step.content ?? '');

    const result: ChatResult = {
      content: step.content ?? '',
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(step.usage ? { usage: step.usage } : {}),
      ...(step.reasoningContent ? { reasoningContent: step.reasoningContent } : {}),
    };
    return result;
  };

  return { calls, callModelStream };
}

// ── 外部结果夹具 ──────────────────────────────────────────────────────────

export function bookHit(over: Partial<NormalizedSearchResult> = {}): NormalizedSearchResult {
  return {
    resultRef: 'book:b1#c1',
    actionId: 'a1',
    questionId: 'agent',
    source: 'book',
    title: '《活着》 · 第十一章',
    snippet: '福贵最后剩下的只有那头叫福贵的老牛。',
    citable: true,
    book: {
      bookRef: 'book:b1',
      bookTitle: '活着',
      chapterTitle: '第十一章',
      chunkId: 'c1',
      text: '到了最后，福贵最后剩下的只有那头叫福贵的老牛，一人一牛在田埂上慢慢走着。',
      cfiStart: '/6/4!/4/2',
      cfiEnd: '/6/4!/4/8',
      origin: 'search_anchor',
    },
    ...over,
  };
}

export function webHit(over: Partial<WebSearchResult> = {}): WebSearchResult {
  return {
    title: '量子计算商业化观察',
    url: 'https://example.com/quantum',
    snippet: '多家厂商宣布量子计算进入商业试点阶段。',
    siteName: 'Example News',
    publishedAt: '2026-08-08',
    provider: 'tavily',
    ...over,
  };
}

// ── 管线 harness ─────────────────────────────────────────────────────────

export interface WebSearchStubOpts {
  freshness?: string;
  topic?: string;
}

export interface PipelineOptions {
  script: ScriptStep[];
  /** 冻结任务包的覆盖项（默认单书《活着》、允许联网） */
  packet?: Partial<AssembleTaskPacketInput>;
  limits?: Partial<AgentLimits>;
  searchBooks?: (input: BookSearchInput) => NormalizedSearchResult[];
  webSearch?: (
    query: string,
    opts?: WebSearchStubOpts,
  ) => { results: WebSearchResult[]; isWeakHit?: boolean; unavailable?: boolean };
  readWebpage?: (url: string) => ReadWebpageResult | null;
}

export interface Pipeline {
  run: () => Promise<AgentRunResult>;
  model: ScriptedModel;
  /** 真打到外部 IO 桩的调用；被去重拦下的调用不会出现在这里 */
  searchBookCalls: BookSearchInput[];
  webSearchCalls: { query: string; opts?: WebSearchStubOpts }[];
  readWebpageCalls: string[];
  attempts: SearchAttemptRecord[];
  registered: Omit<SearchCandidateRecord, 'aliasOrdinal'>[];
  /** 读页对已登记候选做的快照升级（fetch_url 展开搜索摘要） */
  upgrades: { candidateRef: string; snapshot: CandidateSnapshotUpgrade }[];
  events: AgentRunEvent[];
  answerDeltas: string[];
}

/** 组装「脚本模型 + 真驱动器 + 真工具层 + 内存登记簿」的一整条管线 */
export function createPipeline(options: PipelineOptions): Pipeline {
  const searchBookCalls: BookSearchInput[] = [];
  const webSearchCalls: { query: string; opts?: WebSearchStubOpts }[] = [];
  const readWebpageCalls: string[] = [];
  const attempts: SearchAttemptRecord[] = [];
  const registered: Omit<SearchCandidateRecord, 'aliasOrdinal'>[] = [];
  const upgrades: { candidateRef: string; snapshot: CandidateSnapshotUpgrade }[] = [];
  const events: AgentRunEvent[] = [];
  const answerDeltas: string[] = [];
  // 登记簿语义：会话内 MAX(alias_ordinal)+1，同 candidateRef 重放回原记录
  const byRef = new Map<string, SearchCandidateRecord>();

  const packet = assembleTaskPacket({
    resolvedQuestion: '福贵最后剩下了什么？',
    books: [{ bookId: 'b1', title: '活着', author: '余华' }],
    researchSessionId: 'rs_e2e',
    conversationId: 'conv_e2e',
    ...options.packet,
  });

  const deps: ToolRuntimeDeps = {
    searchBooks: async input => {
      searchBookCalls.push(input);
      return options.searchBooks?.(input) ?? [];
    },
    webSearch: async (query, opts) => {
      webSearchCalls.push({ query, ...(opts ? { opts } : {}) });
      const stub = options.webSearch?.(query, opts) ?? { results: [] };
      return {
        results: stub.results,
        isWeakHit: stub.isWeakHit ?? false,
        unavailable: stub.unavailable ?? false,
      };
    },
    readWebpage: async url => {
      readWebpageCalls.push(url);
      return options.readWebpage?.(url) ?? null;
    },
    insertAttempt: async record => {
      attempts.push(record);
      return true;
    },
    registerCandidate: async record => {
      registered.push(record);
      const existing = byRef.get(record.candidateRef);
      if (existing) return existing;
      const created: SearchCandidateRecord = { ...record, aliasOrdinal: byRef.size + 1 };
      byRef.set(record.candidateRef, created);
      return created;
    },
    // 快照升级语义：只换 snippet/sourceFacts/origin，alias 与 actionId 原样保留；无此候选返回 null
    upgradeCandidateSnapshot: async (_sessionId, candidateRef, snapshot) => {
      const existing = byRef.get(candidateRef);
      if (!existing) return null;
      const upgraded: SearchCandidateRecord = { ...existing, ...snapshot };
      byRef.set(candidateRef, upgraded);
      upgrades.push({ candidateRef, snapshot });
      return upgraded;
    },
  };

  // 轮次由驱动器推进、执行器现取，同生产装配（appEntryV2Assembly.ts）
  let round = 1;
  const runtime = createToolRuntime(
    {
      researchSessionId: packet.researchSessionId,
      currentTurnIndex: () => round - 1,
      searchableBookIds: packet.searchableBookIds,
      bookTitles: packet.bookTitles,
      policy: packet.policy,
    },
    deps,
  );

  const model = scriptedModel(options.script);

  return {
    model,
    searchBookCalls,
    webSearchCalls,
    readWebpageCalls,
    attempts,
    registered,
    upgrades,
    events,
    answerDeltas,
    run: () => runAgentLoop(packet, {
      callModelStream: model.callModelStream,
      executeTool: runtime.executeTool,
      evidenceList: runtime.evidenceList,
      limits: { ...DEFAULT_AGENT_LIMITS, ...options.limits },
      currentDateLine: FIXED_DATE_LINE,
      onEvent: event => {
        if (event.type === 'round_started') round = event.round;
        events.push(event);
      },
      onAnswerDelta: text => answerDeltas.push(text),
    }),
  };
}

/** 回灌给模型的 tool 消息内容，按出现顺序 */
export function toolMessagesOf(result: AgentRunResult): string[] {
  return result.messages
    .filter(message => message.role === 'tool')
    .map(message => message.content ?? '');
}

/** 循环中注入的 user 消息（首条是本轮问题，其后是护栏收口指令） */
export function userMessagesOf(result: AgentRunResult): string[] {
  return result.messages
    .filter(message => message.role === 'user')
    .map(message => message.content ?? '');
}
