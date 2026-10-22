/**
 * events.ts — 给界面的事件约定。
 *
 * 核心不把 Pi 的事件直接丢给界面，而是翻成下面这几种；界面（C1–C3）只认这张表，Pi 升级改了事件也只动这里。
 * 「确认请求」「提问」不是 Pi 的事件，由 agent.ts 在需要用户回答时发出，界面用 answer(id, …) 回。
 */

import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent';

import type { WenjiErrorKind, WenjiEvent } from '@reading/core/agent';

import type { WenjiToolDetails } from './tools/tools.js';

export type { WenjiErrorKind, WenjiEvent };

/** 模型请求失败的原因归类（看错误文字，DeepSeek 与网络层的常见说法） */
export function classifyError(message: string): WenjiErrorKind {
  const m = message.toLowerCase();
  if (/no api key|missing api key|api key is required|没有填/.test(m)) return 'missing_key';
  if (/\b401\b|unauthori[sz]ed|invalid api key|authentication|incorrect api key|invalid_api_key/.test(m)) return 'invalid_key';
  if (/\b402\b|insufficient balance|insufficient_quota|余额|payment required/.test(m)) return 'quota';
  if (/fetch failed|econn|enotfound|etimedout|network|socket hang up|timed? ?out|eai_again/.test(m)) return 'network';
  return 'other';
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> } | undefined)?.content ?? [];
  return content.filter(c => c.type === 'text').map(c => c.text ?? '').join('\n');
}

interface AssistantLike {
  role?: string;
  stopReason?: string;
  errorMessage?: string;
}

/** 一个 Pi 事件 → 零到几个界面事件（「结束」要带用量，由 agent.ts 补） */
export function translateEvent(e: AgentSessionEvent): WenjiEvent[] {
  switch (e.type) {
    case 'message_update': {
      const a = e.assistantMessageEvent;
      if (a.type === 'text_delta') return [{ type: 'text', delta: a.delta }];
      if (a.type === 'thinking_delta') return [{ type: 'thinking', delta: a.delta }];
      return [];
    }
    case 'tool_execution_start':
      return [{ type: 'tool_start', id: e.toolCallId, tool: e.toolName, args: (e.args ?? {}) as Record<string, unknown> }];
    case 'tool_execution_end': {
      if (e.isError) return [{ type: 'tool_end', id: e.toolCallId, tool: e.toolName, ok: false, error: textOf(e.result) }];
      const details = (e.result as { details?: Partial<WenjiToolDetails> } | undefined)?.details;
      const pages = (details?.pageChanges ?? [])
        .filter(change => change.action !== 'delete')
        .map(change => ({ type: 'page_change' as const, change }));
      return [{ type: 'tool_end', id: e.toolCallId, tool: e.toolName, ok: true }, ...pages];
    }
    case 'compaction_start':
      return [{ type: 'compaction_start' }];
    case 'compaction_end':
      return [{ type: 'compaction_end', ok: !e.aborted && !e.errorMessage, ...(e.errorMessage ? { error: e.errorMessage } : {}) }];
    case 'auto_retry_start':
      return [{ type: 'retry', attempt: e.attempt, maxAttempts: e.maxAttempts, error: e.errorMessage }];
    case 'agent_end': {
      // 重试之后还会再跑，这时不报错；真放弃了才报
      if (e.willRetry) return [];
      const last = [...e.messages].reverse().find(m => (m as AssistantLike).role === 'assistant') as AssistantLike | undefined;
      if (last?.stopReason === 'error') {
        const message = last.errorMessage ?? '模型请求失败';
        return [{ type: 'error', kind: classifyError(message), message }];
      }
      return [];
    }
    default:
      return [];
  }
}
