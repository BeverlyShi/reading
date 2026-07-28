/**
 * answer/reviewServiceV2.ts — Reviewer v2：终端答案语义审查（BEV-368 R2/R4 重设计）
 *
 * 同 v1 reviewService.ts 的注入桩模式（默认走 chatComplete('answerReviewer')，测试传桩），
 * 但没有 codeValidation 合并这一步——v2 的机械校验已经在 Gate 阶段做完（answer/answerGate.ts），
 * Reviewer v2 只负责代码判不了的语义五项（answer.ts SemanticReviewCheckCode）。
 *
 * BEV-368 事故复盘：旧版遇到输出被截断（finishReason='length'）或解析失败时，走的是同一条
 * "重试一次仍失败就 throw ProtocolValidationError"路径，最终把整个任务判 task_failed——
 * 即便手里已经有一份过闸的答案。本版把"审查器本身不可用"与"答案有问题"彻底分开：
 *  - finishReason='length' 视为截断，重试一次（换用更简短的提示）；
 *  - 重试后仍截断、或任意一次输出 JSON 解析/协议校验失败：不再向上抛错，而是返回
 *    `{ checks: [], degraded: true }`——一个结构合法的"降级"结果，调用方
 *    （workflowMachine.ts reviewing_answer.onDone）据此路由到既有 fallback 证据摘要编排，
 *    不再触发 invalid_phase_output → task_failed。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import {
  AGENT_V2_SCHEMA_VERSION,
  type SemanticReviewCheck,
  type SemanticReviewCheckCode,
  type SemanticReviewResult,
} from '../protocol';
import { parseSemanticReviewResultV2 } from './reviewParse';
import { buildReviewPayloadV2, type ReviewV2Input } from './reviewPayloadV2';
import { REVIEW_SYSTEM_PROMPT_V2 } from './reviewSystemPromptV2';

/** 注入点：默认走 chatComplete('answerReviewer')，测试传桩不打网络 */
export type ReviewCompletionV2 = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

export interface CreateReviewServiceV2Options {
  complete?: ReviewCompletionV2;
  apiKey?: string;
}

function defaultCompletionV2(apiKey?: string): ReviewCompletionV2 {
  return (messages, signal) => withLlmTrace('终端作答审查', messages, () => chatComplete('answerReviewer', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0.1,
    // BEV-368 R2：2000 曾在正常审查场景下就被输出顶爆导致截断，提到 4000 与研究环
    // submit_answer（researcherCall.ts）对齐，留足余量。
    maxTokens: 4000,
    apiKey,
    signal,
  }));
}

/** 输出被截断（finishReason='length'）的内部控制流标记，不对外抛出 */
class ReviewTruncatedError extends Error {}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: [
      `上一次输出不符合审查结果约定：${detail}`,
      '只重新输出一个合法的 JSON 对象 `{ "checks": [ { "code", "severity", "analysis", ... } ] }`，不要解释。',
    ].join('\n'),
  };
}

function truncationRetryMessage(): LlmMessage {
  return {
    role: 'user',
    content: '上一次输出过长被截断，请只输出 violation 数组、每条 analysis 更简短（不超过 80 字），不要输出多余内容。',
  };
}

export interface ReviewServiceV2 {
  review(input: ReviewV2Input, signal: AbortSignal): Promise<SemanticReviewResult>;
}

export function createReviewServiceV2(opts: CreateReviewServiceV2Options = {}): ReviewServiceV2 {
  const complete = opts.complete ?? defaultCompletionV2(opts.apiKey);

  return {
    async review(input, signal) {
      const messages: LlmMessage[] = [
        { role: 'system', content: REVIEW_SYSTEM_PROMPT_V2 },
        { role: 'user', content: buildReviewPayloadV2(input) },
      ];
      const allowedCodes = input.priorViolations && input.priorViolations.length > 0
        ? new Set<SemanticReviewCheckCode>(input.priorViolations.map(v => v.code))
        : undefined;

      const attempt = async () => {
        const result = await complete(messages, signal);
        if (result.finishReason === 'length') {
          throw new ReviewTruncatedError('审查输出被截断（finishReason=length）');
        }
        return parseSemanticReviewResultV2(parseJsonLoose<unknown>(result.content), { allowedCodes });
      };

      let checks: SemanticReviewCheck[];
      try {
        checks = await attempt();
      } catch (error) {
        rethrowIfAborted(error, signal);
        if (error instanceof ReviewTruncatedError) {
          console.warn('[agentV2] 终端答案审查输出被截断，触发一次简化重试:', error.message);
          messages.push(truncationRetryMessage());
        } else {
          console.warn('[agentV2] 终端答案审查输出非法，触发一次修复重试:', error);
          messages.push(repairMessage(error));
        }
        try {
          checks = await attempt();
        } catch (retryError) {
          rethrowIfAborted(retryError, signal);
          // BEV-368 R4：二次仍失败（截断或解析/协议校验失败）→ 审查不可用，降级而非 task_failed。
          console.warn('[agentV2] 终端答案审查二次尝试仍失败，降级为审查不可用:', retryError);
          return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [], degraded: true };
        }
      }

      return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks };
    },
  };
}
