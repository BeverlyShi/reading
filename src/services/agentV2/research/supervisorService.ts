/**
 * research/supervisorService.ts — 研究督导模型调用（BEV-363）
 *
 * 与 plannerService 同构：只做 SupervisorContext → 调模型 → 校验/归一 → 决策。
 * 一次修复重试，再失败上抛 ProtocolValidationError。
 */

import { chatComplete } from '../../llm/llmClient';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { ProtocolValidationError } from '../protocol';
import type { SupervisorInput, SupervisorService } from '../services';
import { buildSupervisorPayload } from './supervisorPayload';
import { SUPERVISOR_SYSTEM_PROMPT } from './supervisorSystemPrompt';
import {
  validateSupervisorDecision,
  type SupervisorValidationContext,
  type ValidatedSupervisorDecision,
} from './decisionValidation';

/** 注入点：默认走 chatComplete('researchSupervisor')，测试传桩不打网络 */
export type SupervisorCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

export interface CreateSupervisorServiceOptions {
  complete?: SupervisorCompletion;
  apiKey?: string;
}

/** 决策的取用方还需要「应用 planPatch 后的问题列表」，故服务返回校验后的完整结果 */
export interface ResearchSupervisorService extends SupervisorService {
  superviseDecision(input: SupervisorInput): Promise<ValidatedSupervisorDecision>;
}

function defaultCompletion(apiKey?: string): SupervisorCompletion {
  return (messages, signal) => chatComplete('researchSupervisor', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0.1,
    maxTokens: 1500,
    apiKey,
    signal,
  });
}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: [
      `上一次输出不符合 ResearchSupervisorDecision 约定：${detail}`,
      '只重新输出一个合法的 JSON 对象，不要解释，不要输出答案。',
    ].join('\n'),
  };
}

export function createSupervisorService(
  opts: CreateSupervisorServiceOptions = {},
): ResearchSupervisorService {
  const complete = opts.complete ?? defaultCompletion(opts.apiKey);

  const run = async (
    input: SupervisorInput,
    ctx: SupervisorValidationContext,
  ): Promise<ValidatedSupervisorDecision> => {
    const messages: LlmMessage[] = [
      { role: 'system', content: SUPERVISOR_SYSTEM_PROMPT },
      { role: 'user', content: buildSupervisorPayload(input.context) },
    ];

    const attempt = async (): Promise<ValidatedSupervisorDecision> => {
      const result = await complete(messages, input.signal);
      return validateSupervisorDecision(parseJsonLoose<unknown>(result.content), ctx);
    };

    try {
      return await attempt();
    } catch (error) {
      rethrowIfAborted(error, input.signal);
      console.warn('[agentV2] 督导决策非法，触发一次修复重试:', error);
      messages.push(repairMessage(error));
      try {
        return await attempt();
      } catch (retryError) {
        rethrowIfAborted(retryError, input.signal);
        if (retryError instanceof ProtocolValidationError) throw retryError;
        throw new ProtocolValidationError(
          'ResearchSupervisorDecision',
          retryError instanceof Error ? retryError.message : String(retryError),
        );
      }
    }
  };

  return {
    async supervise(input: SupervisorInput) {
      return (await run(input, input.validation)).decision;
    },
    async superviseDecision(input: SupervisorInput) {
      return run(input, input.validation);
    },
  };
}
