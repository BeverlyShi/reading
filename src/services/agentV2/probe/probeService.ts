/**
 * probe/probeService.ts — 探测环模型调用（BEV-361）
 *
 * 职责边界（BEV-362 §3）：只做 ProbeContext → 调模型 → 校验/归一 → ProbeDecision。
 * 不查库、不读历史、不解析焦点——那些在调用层用纯 Builder 组好。
 *
 * 调用配置取需求末尾「建议调用配置」：flash、无工具、关 thinking、temperature 0.1、
 * maxTokens 700、严格 Schema 约束输出。
 */

import { chatComplete } from '../../llm/llmClient';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { withLlmTrace } from '../traceLlm';
import { traceV2ProbeIO } from '../traceAdapter';
import { ProtocolValidationError, type ProbeDecision } from '../protocol';
import type { ProbeInput, ProbeService } from '../services';
import { normalizeProbeDecision } from './normalize';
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
    thinking: false,
    responseFormat: 'json',
    temperature: 0.1,
    maxTokens: 700,
    apiKey,
    signal,
  }));
}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: [
      `上一次输出不符合 ProbeDecision 约定：${detail}`,
      '只重新输出一个合法的 JSON 对象，不要解释，不要输出答案。',
    ].join('\n'),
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
        // parseJsonLoose 而非裸 JSON.parse：围栏与尾逗号是纯格式瑕疵，
        // 不该让整轮探测失败（与仓库其余 LLM-JSON 调用点一致）。
        const raw = parseJsonLoose<unknown>(result.content);
        return normalizeProbeDecision({
          raw,
          context: input.context,
          onRefRejected: input.onRefRejected,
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
        console.warn('[agentV2] 探测输出非法，触发一次修复重试:', error);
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
