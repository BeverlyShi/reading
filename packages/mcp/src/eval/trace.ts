/**
 * trace.ts — 评测台一遍对话的 trace：Pi 的事件流 → EvalTrace。
 *
 * 这里只放纯函数与类型（不碰模型、不碰库），kernel.ts 订阅 agent 事件后逐条喂给收集器，
 * run.ts 跑完一遍再用 buildTrace 组装落盘。事件的形状只取用到的那几个字段，不直接依赖
 * pi-agent-core 的类型，单测可以手搓事件。
 */

import type { ToolDefLayout } from '@reading/core/tools';

/** 工具返回文字落进 trace 的上限，超出截掉并在尾部注明 */
export const TOOL_RESULT_MAX_CHARS = 20_000;

export type AbortReason = 'max_turns' | 'timeout' | 'error';

export type EvalEvent =
  | { t: number; type: 'assistant_text'; text: string }
  | { t: number; type: 'assistant_thinking'; text: string }
  | { t: number; type: 'tool_call'; toolCallId: string; tool: string; args: unknown }
  | { t: number; type: 'tool_result'; toolCallId: string; tool: string; ms: number; isError: boolean; text: string }
  | { t: number; type: 'turn_end'; turn: number }
  | { t: number; type: 'aborted'; reason: AbortReason; detail?: string };

export interface Verdict {
  pass: boolean;
  reasons: string[];
  aborted?: AbortReason;
}

export interface EvalUsage {
  input: number;
  output: number;
  turns: number;
  toolCalls: number;
}

export interface EvalTrace {
  runId: string;
  caseId: string;
  attempt: number;
  model: { provider: string; id: string; reasoning?: string };
  lang: 'zh' | 'en';
  writeMode: 'dry' | 'real';
  /** 工具说明拼法（--layout）；批 2b 之前的 trace 没有这个字段，等同 'mcp' */
  layout: ToolDefLayout;
  systemPrompt: string;
  /** rulesChars：批 2b 之前的 trace 没有 */
  tools: Array<{ name: string; descriptionChars: number; rulesChars?: number }>;
  /** 题目给用户说的话 */
  prompt: string;
  startedAt: number;
  endedAt: number;
  /** 按时间顺序 */
  events: EvalEvent[];
  /** agent.state.messages 全量，原样存，查看器只读 */
  messages: unknown[];
  usage: EvalUsage;
  verdict: Verdict;
}

/** 收集器吃的 agent 事件：只描述用到的字段 */
export type AgentEventLike =
  | { type: 'turn_start' }
  | { type: 'turn_end' }
  | { type: 'message_end'; message: { role: string; content?: unknown; stopReason?: string; errorMessage?: string } }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown }
  | { type: 'tool_execution_end'; toolCallId: string; toolName: string; result: unknown; isError: boolean; durationMs?: number }
  | { type: string };

/** 超长文字截断，尾部注明原长 */
export function truncateText(text: string, max = TOOL_RESULT_MAX_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断，原文 ${text.length} 字符，只保留前 ${max}）`;
}

/** 工具结果（{ content: [{ type: 'text', text }] }）里的文字拼起来；不认识的形状整个 JSON 化 */
export function toolResultText(result: unknown): string {
  const content = (result as { content?: unknown } | null | undefined)?.content;
  if (Array.isArray(content)) {
    return content
      .map(part => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        ? String((part as { text?: unknown }).text ?? '')
        : JSON.stringify(part)))
      .join('\n');
  }
  if (typeof result === 'string') return result;
  return result === undefined ? '' : JSON.stringify(result);
}

export interface TraceCollector {
  /** 喂一条 agent 事件 */
  onEvent(event: AgentEventLike): void;
  /** 由外部（轮数上限 / 超时 / 异常）记一笔中止；同一遍只记第一次 */
  markAborted(reason: AbortReason, detail?: string): void;
  readonly events: EvalEvent[];
  /** 已开始的轮数（turn_start 计数） */
  readonly turnsStarted: number;
  readonly aborted: AbortReason | undefined;
}

/**
 * 事件收集器：message_end 取 assistant 的文字与思考；tool_execution_start → tool_call；
 * tool_execution_end → tool_result（文字截断）；turn_end 计数。模型调用失败（assistant
 * stopReason=error）记一笔 aborted:error。时钟可注入，单测用。
 */
export function createTraceCollector(now: () => number = Date.now): TraceCollector {
  const events: EvalEvent[] = [];
  const callStarts = new Map<string, number>();
  let turnsStarted = 0;
  let turnsEnded = 0;
  let aborted: AbortReason | undefined;

  const markAborted = (reason: AbortReason, detail?: string) => {
    if (aborted) return;
    aborted = reason;
    events.push(detail === undefined
      ? { t: now(), type: 'aborted', reason }
      : { t: now(), type: 'aborted', reason, detail });
  };

  const onEvent = (event: AgentEventLike) => {
    switch (event.type) {
      case 'turn_start':
        turnsStarted += 1;
        return;
      case 'turn_end':
        turnsEnded += 1;
        events.push({ t: now(), type: 'turn_end', turn: turnsEnded });
        return;
      case 'message_end': {
        const { message } = event as Extract<AgentEventLike, { type: 'message_end' }>;
        if (message.role !== 'assistant') return;
        const blocks = Array.isArray(message.content) ? message.content as Array<Record<string, unknown>> : [];
        for (const block of blocks) {
          if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
            events.push({ t: now(), type: 'assistant_thinking', text: block.thinking });
          }
        }
        const text = blocks
          .filter(block => block?.type === 'text' && typeof block.text === 'string')
          .map(block => block.text as string)
          .join('');
        if (text.trim()) events.push({ t: now(), type: 'assistant_text', text });
        if (message.stopReason === 'error') markAborted('error', message.errorMessage ?? '模型调用失败');
        return;
      }
      case 'tool_execution_start': {
        const e = event as Extract<AgentEventLike, { type: 'tool_execution_start' }>;
        const t = now();
        callStarts.set(e.toolCallId, t);
        events.push({ t, type: 'tool_call', toolCallId: e.toolCallId, tool: e.toolName, args: e.args });
        return;
      }
      case 'tool_execution_end': {
        const e = event as Extract<AgentEventLike, { type: 'tool_execution_end' }>;
        const t = now();
        const started = callStarts.get(e.toolCallId);
        const ms = e.durationMs ?? (started === undefined ? 0 : t - started);
        events.push({
          t,
          type: 'tool_result',
          toolCallId: e.toolCallId,
          tool: e.toolName,
          ms: Math.round(ms),
          isError: e.isError,
          text: truncateText(toolResultText(e.result)),
        });
        return;
      }
      default:
        return;
    }
  };

  return {
    onEvent,
    markAborted,
    events,
    get turnsStarted() { return turnsStarted; },
    get aborted() { return aborted; },
  };
}

/** 从 agent.state.messages 里 assistant 消息的 usage 累加 token */
export function sumUsage(messages: readonly unknown[]): { input: number; output: number } {
  let input = 0;
  let output = 0;
  for (const message of messages) {
    const m = message as { role?: unknown; usage?: { input?: unknown; output?: unknown } };
    if (m?.role !== 'assistant' || !m.usage) continue;
    if (typeof m.usage.input === 'number') input += m.usage.input;
    if (typeof m.usage.output === 'number') output += m.usage.output;
  }
  return { input, output };
}

export interface BuildTraceInput extends Omit<EvalTrace, 'usage' | 'verdict'> {
  verdict?: Verdict;
}

/** 组装一遍的 trace：usage 由 events 与 messages 算出，verdict 先占位、判完再填 */
export function buildTrace(input: BuildTraceInput): EvalTrace {
  const tokens = sumUsage(input.messages);
  const usage: EvalUsage = {
    ...tokens,
    turns: input.events.filter(e => e.type === 'turn_end').length,
    toolCalls: input.events.filter(e => e.type === 'tool_call').length,
  };
  return { ...input, usage, verdict: input.verdict ?? { pass: true, reasons: [] } };
}

/** 一遍里按顺序的工具调用 */
export function toolCalls(events: readonly EvalEvent[]): Array<{ tool: string; args: unknown }> {
  return events.flatMap(e => (e.type === 'tool_call' ? [{ tool: e.tool, args: e.args }] : []));
}

/** 最后一条回复：最后一次工具调用之后的 assistant 文字（没有就是空串） */
export function finalText(events: readonly EvalEvent[]): string {
  let text = '';
  for (const e of events) {
    if (e.type === 'tool_call') text = '';
    else if (e.type === 'assistant_text') text = e.text;
  }
  return text;
}

/** 参数摘要里单个值的写法：短串原样、数组记个数、对象省略 */
function argSummary(value: unknown): string {
  if (Array.isArray(value)) return String(value.length);
  if (value !== null && typeof value === 'object') return '{…}';
  const s = String(value);
  return s.length > 24 ? `${s.slice(0, 24)}…` : s;
}

/**
 * 一次工具调用的一行写法，形如 `manage_topics(move, items=2)`、`browse_topics(list, topic=未归类)`：
 * action 只写值放最前，其余 key=值。
 */
export function formatToolCall(tool: string, args: unknown): string {
  const parts: string[] = [];
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const entries = Object.entries(args as Record<string, unknown>);
    const action = entries.find(([k]) => k === 'action');
    if (action) parts.push(argSummary(action[1]));
    for (const [k, v] of entries) {
      if (k !== 'action') parts.push(`${k}=${argSummary(v)}`);
    }
  }
  return `${tool}(${parts.join(', ')})`;
}

/** 一遍的工具序列一行：`browse_topics(list, topic=未归类) → manage_topics(move, items=2)` */
export function toolSeq(events: readonly EvalEvent[]): string {
  const calls = toolCalls(events);
  return calls.length ? calls.map(c => formatToolCall(c.tool, c.args)).join(' → ') : '（无工具调用）';
}
