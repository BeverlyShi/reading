/**
 * AgentLabPage/agentLoop.ts — Agent Lab 循环驱动（纯模块，不依赖 React）
 *
 * 与 agent-v2 的 workflow 形态相反：这里模型自己掌握控制流——同一段 messages 里持续
 * 累积 system/user/assistant(tool_calls)/tool，assistant 回复不含 tool_calls 即终止。
 * 本模块只当"拦截者"（去重、预算耗尽兜底），不替模型做决策。
 *
 * IO（模型调用、工具执行）由调用方经 AgentLoopDeps 注入，本文件零副作用，可独立单测。
 */

import type { ChatResult, LlmMessage, LlmToolCall, LlmUsage } from '@/services/llm/types';
import { parseCitations, type CitationParseResult } from './citations';

export const DEFAULT_MAX_ROUNDS = 8;
export const DEFAULT_MAX_SEARCH_CALLS = 12;

/** 一条登记进证据表的检索/抓取结果（src_N 全局递增编号，由 tools.ts 的执行器分配） */
export interface EvidenceEntry {
  id: string; // src_N
  tool: 'search_book' | 'search_web' | 'fetch_url';
  /** 定位信息：书内为章节标题/chunkId，联网为 URL */
  locator: string;
  /** 原文文本/快照（可能已截断） */
  text: string;
  meta?: Record<string, unknown>;
}

/** 单次工具执行的结果：回灌给模型的 tool 消息内容 + 新登记的证据条目 */
export interface ToolExecResult {
  toolMessageContent: string;
  evidence: EvidenceEntry[];
}

export interface AgentLoopDeps {
  callModel: (
    messages: LlmMessage[],
    opts: { toolChoice: 'auto' | 'none'; thinking: boolean },
  ) => Promise<ChatResult>;
  executeTool: (name: string, argsJson: string) => Promise<ToolExecResult>;
  /** 每产生一条时间线事件就回调一次（供 UI 在运行中实时追加渲染，不需要等整次运行结束） */
  onEvent?: (event: TimelineEvent) => void;
}

export type ModelDecision =
  | { kind: 'tool_calls'; calls: { name: string; args: string }[] }
  | { kind: 'final_answer' };

export type TimelineEvent =
  | {
      type: 'model_call';
      round: number;
      durationMs: number;
      usage?: LlmUsage;
      reasoningContent?: string;
      decision: ModelDecision;
      /** 本轮发送给模型的完整 messages（发送前快照，供时间线展开查看） */
      requestMessages: LlmMessage[];
    }
  | {
      type: 'tool_result';
      tool: string;
      args: string;
      resultCount: number;
      evidenceIds: string[];
    }
  | {
      type: 'guard';
      kind: 'dedup' | 'budget_exhausted' | 'round_exhausted';
      detail: string;
    }
  | {
      type: 'verdict';
      citationCount: number;
      zeroCitation: boolean;
      invalidCitation: boolean;
      invalidIds: string[];
    };

export interface AgentLoopInput {
  systemPrompt: string;
  userQuestion: string;
  maxRounds?: number;
  maxSearchCalls?: number;
  thinking?: boolean;
}

export interface AgentLoopResult {
  messages: LlmMessage[];
  timeline: TimelineEvent[];
  evidence: EvidenceEntry[];
  finalAnswer: string;
  citations: CitationParseResult;
}

/** 工具调用去重键：工具名 + 规范化参数（JSON 解析后按 key 排序再 stringify；解析失败退化为原始字符串） */
function dedupKeyOf(name: string, argsJson: string): string {
  try {
    const parsed = JSON.parse(argsJson);
    const sortedKeys = Object.keys(parsed).sort();
    const canonical: Record<string, unknown> = {};
    for (const k of sortedKeys) canonical[k] = parsed[k];
    return `${name}:${JSON.stringify(canonical)}`;
  } catch {
    return `${name}:${argsJson}`;
  }
}

/**
 * 跑一次完整的 agent 循环。
 *
 * 护栏（拦截者，不驱动）：
 * - 同一工具同参数重复调用 → 不真调 API，直接回一条"已执行过"的 tool 消息
 * - 达到 maxSearchCalls 或 maxRounds（先到者）→ 注入一条 user 提示 + 本轮 toolChoice 强制 'none'，
 *   作为最后一轮；该轮之后无论结果如何都终止
 * - 每次护栏触发都产生一条 guard 时间线事件
 *
 * 终止：assistant 回复不含 tool_calls（自然终止）或触发护栏的强制轮结束。
 */
export async function runAgentLoop(input: AgentLoopInput, deps: AgentLoopDeps): Promise<AgentLoopResult> {
  const maxRounds = input.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const maxSearchCalls = input.maxSearchCalls ?? DEFAULT_MAX_SEARCH_CALLS;
  const thinking = input.thinking ?? false;

  const messages: LlmMessage[] = [
    { role: 'system', content: input.systemPrompt },
    { role: 'user', content: input.userQuestion },
  ];
  const timeline: TimelineEvent[] = [];
  const pushEvent = (event: TimelineEvent) => {
    timeline.push(event);
    deps.onEvent?.(event);
  };
  const evidence: EvidenceEntry[] = [];
  // dedupKey → 上一次该调用产生的证据 id 列表（重复调用时直接引用，不重新登记）
  const dedupSeen = new Map<string, string[]>();
  let searchCallsUsed = 0;
  let guardFired = false;
  let finalAnswer = '';

  for (let round = 1; round <= maxRounds; round++) {
    let forceFinal = false;

    if (!guardFired && searchCallsUsed >= maxSearchCalls) {
      const detail = `搜索预算已用尽（${searchCallsUsed}/${maxSearchCalls}），请基于现有证据作答，允许如实回答找不到。`;
      messages.push({ role: 'user', content: detail });
      pushEvent({ type: 'guard', kind: 'budget_exhausted', detail });
      guardFired = true;
      forceFinal = true;
    } else if (!guardFired && round === maxRounds) {
      const detail = `已达最大轮次（${maxRounds}），请基于现有证据作答，允许如实回答找不到。`;
      messages.push({ role: 'user', content: detail });
      pushEvent({ type: 'guard', kind: 'round_exhausted', detail });
      guardFired = true;
      forceFinal = true;
    }

    const toolChoice: 'auto' | 'none' = forceFinal ? 'none' : 'auto';
    const requestMessages = [...messages];
    const startedAt = Date.now();
    const result = await deps.callModel(requestMessages, { toolChoice, thinking });
    const durationMs = Date.now() - startedAt;

    const hasToolCalls = !!result.toolCalls && result.toolCalls.length > 0;
    const assistantMsg: LlmMessage = {
      role: 'assistant',
      content: hasToolCalls ? null : (result.content ?? ''),
      tool_calls: hasToolCalls ? result.toolCalls : undefined,
      reasoning_content: result.reasoningContent,
    };
    messages.push(assistantMsg);

    pushEvent({
      type: 'model_call',
      round,
      durationMs,
      usage: result.usage,
      reasoningContent: result.reasoningContent,
      decision: hasToolCalls
        ? {
            kind: 'tool_calls',
            calls: (result.toolCalls as LlmToolCall[]).map(tc => ({ name: tc.function.name, args: tc.function.arguments })),
          }
        : { kind: 'final_answer' },
      requestMessages,
    });

    if (!hasToolCalls || forceFinal) {
      finalAnswer = result.content ?? '';
      break;
    }

    for (const tc of result.toolCalls as LlmToolCall[]) {
      const key = dedupKeyOf(tc.function.name, tc.function.arguments);
      const seenIds = dedupSeen.get(key);
      if (seenIds) {
        const detail = seenIds.length > 0
          ? `该查询已执行过，结果同 ${seenIds.join('~')}，请换措辞或换工具。`
          : '该查询已执行过（无结果），请换措辞或换工具。';
        messages.push({ role: 'tool', tool_call_id: tc.id, content: detail });
        pushEvent({
          type: 'guard',
          kind: 'dedup',
          detail: `${tc.function.name}(${tc.function.arguments}) → ${detail}`,
        });
        continue;
      }

      searchCallsUsed += 1;
      const execResult = await deps.executeTool(tc.function.name, tc.function.arguments);
      evidence.push(...execResult.evidence);
      dedupSeen.set(key, execResult.evidence.map(e => e.id));
      messages.push({ role: 'tool', tool_call_id: tc.id, content: execResult.toolMessageContent });
      pushEvent({
        type: 'tool_result',
        tool: tc.function.name,
        args: tc.function.arguments,
        resultCount: execResult.evidence.length,
        evidenceIds: execResult.evidence.map(e => e.id),
      });
    }
  }

  const citations = parseCitations(finalAnswer, evidence);
  pushEvent({
    type: 'verdict',
    citationCount: citations.citedIds.length,
    zeroCitation: citations.zeroCitation,
    invalidCitation: citations.invalidCitation,
    invalidIds: citations.invalidIds,
  });

  return { messages, timeline, evidence, finalAnswer, citations };
}
