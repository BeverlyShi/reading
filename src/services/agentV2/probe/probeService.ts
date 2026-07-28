/**
 * probe/probeService.ts — 首轮模型调用（BEV-361 起，BEV-369 改路由工具协议）
 *
 * 职责边界（BEV-362 §3）：只做 ProbeContext → 调模型 → 校验/归一 → ProbeDecision。
 * 不查库、不读历史、不解析焦点——那些在调用层用纯 Builder 组好。
 *
 * BEV-369：首轮改为原生 function-calling——注册 research/toolDefinitions.ts 的
 * FIRST_TURN_TOOLS，toolChoice 强制必须调用工具，不再要求 JSON 正文。
 */

import { chatComplete } from '../../llm/llmClient';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage, type LlmToolCall } from '../../llm/types';
import { withLlmTrace } from '../traceLlm';
import { traceV2ProbeIO } from '../traceAdapter';
import { FIRST_TURN_TOOLS } from '../research/toolDefinitions';
import { ProtocolValidationError, type ProbeDecision } from '../protocol';
import type { ProbeInput, ProbeService } from '../services';
import { normalizeFirstTurn, type ParsedToolCall } from './normalize';
import { buildProbePayload } from './payload';
import { PROBE_SYSTEM_PROMPT } from './systemPrompt';

/** 注入点：默认走 chatComplete('probe')，测试传桩不打网络 */
export type ProbeCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

export interface CreateProbeServiceOptions {
  complete?: ProbeCompletion;
  /** 调用方已取好的 Key；缺省时 llmClient 自行读 Keychain */
  apiKey?: string;
}

function defaultCompletion(apiKey?: string): ProbeCompletion {
  // 「探测轮」label：console/落盘沿用 V1 口径（含探测轮上下文体积打点）
  return (messages, signal) => withLlmTrace('探测轮', messages, () => chatComplete('probe', messages, {
    tools: FIRST_TURN_TOOLS,
    toolChoice: 'required',
    thinking: false,
    temperature: 0.1,
    // 1600：JSON 协议时代的 700 只够输出决策外形；answerDraft 是完整答案草稿，须留够余量。
    maxTokens: 1600,
    apiKey,
    signal,
  }));
}

/** function.arguments 是 JSON 字符串；parseJsonLoose 容错围栏/尾逗号等纯格式瑕疵 */
function parseToolCalls(calls: LlmToolCall[]): ParsedToolCall[] {
  return calls.map(call => {
    let input: Record<string, unknown>;
    try {
      input = parseJsonLoose<Record<string, unknown>>(call.function.arguments || '{}');
    } catch {
      throw new ProtocolValidationError(
        'ProbeDecision',
        `工具 ${call.function.name} 的参数不是合法 JSON：${call.function.arguments}`,
      );
    }
    return { toolUseId: call.id, name: call.function.name, input };
  });
}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: `上一次调用违反首轮路由约定：${detail}。请重新调用：恰好一个路由工具，`
      + 'begin_research 可附带 ≤3 个检索调用。',
  };
}

export function createProbeService(opts: CreateProbeServiceOptions = {}): ProbeService {
  const complete = opts.complete ?? defaultCompletion(opts.apiKey);
  // 输入/输出打点只跟默认（真实网络）路径走，与 withLlmTrace 同一约定：测试桩不吃 console 噪音
  const traceIO = opts.complete ? undefined : traceV2ProbeIO;

  return {
    async probe(input: ProbeInput): Promise<ProbeDecision> {
      const messages: LlmMessage[] = [
        { role: 'system', content: PROBE_SYSTEM_PROMPT },
        { role: 'user', content: buildProbePayload(input.context) },
      ];

      const attempt = async (): Promise<ProbeDecision> => {
        const result = await complete(messages, input.signal);
        const toolCalls = parseToolCalls(result.toolCalls ?? []);
        return normalizeFirstTurn({
          toolCalls,
          context: input.context,
          onRefRejected: input.onRefRejected,
          onViolation: input.onViolation,
        });
      };

      try {
        const decision = await attempt();
        traceIO?.(input.context, decision);
        return decision;
      } catch (error) {
        rethrowIfAborted(error, input.signal);
        // 一次修复重试。再失败就上抛：ProtocolValidationError 会被 failureFrom 判为
        // invalid_phase_output（不可重试），任务进 failing——绝不静默兜底成 direct，
        // 那等于让模型凭记忆回答一个我们根本没读懂的问题。
        console.warn('[agentV2] 首轮工具调用违规，触发一次修复重试:', error);
        messages.push(repairMessage(error));
        try {
          const decision = await attempt();
          traceIO?.(input.context, decision);
          return decision;
        } catch (retryError) {
          rethrowIfAborted(retryError, input.signal);
          if (retryError instanceof ProtocolValidationError) throw retryError;
          throw new ProtocolValidationError(
            'ProbeDecision',
            retryError instanceof Error ? retryError.message : String(retryError),
          );
        }
      }
    },
  };
}
