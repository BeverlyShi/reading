/**
 * answer/reviewServiceV2.ts — Reviewer v2：终端答案语义审查（BEV-376）
 *
 * 同 v1 reviewService.ts 的注入桩模式（默认走 chatComplete('answerReviewer')，测试传桩），
 * 但没有 codeValidation 合并这一步——v2 的机械校验已经在 Gate 阶段做完（answer/answerGate.ts），
 * Reviewer v2 只负责代码判不了的语义六项。解析失败时同 v1 允许一次修复重试。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, type SemanticReviewResult } from '../protocol';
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
    maxTokens: 2000,
    apiKey,
    signal,
  }));
}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: [
      `上一次输出不符合审查结果约定：${detail}`,
      '只重新输出一个合法的 JSON 对象 `{ "checks": [ { "code", "verdict", "analysis", ... } ] }`，不要解释。',
    ].join('\n'),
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

      const attempt = async () => {
        const result = await complete(messages, signal);
        return parseSemanticReviewResultV2(parseJsonLoose<unknown>(result.content));
      };

      let checks: SemanticReviewResult['checks'];
      try {
        checks = await attempt();
      } catch (error) {
        rethrowIfAborted(error, signal);
        console.warn('[agentV2] 终端答案审查输出非法，触发一次修复重试:', error);
        messages.push(repairMessage(error));
        try {
          checks = await attempt();
        } catch (retryError) {
          rethrowIfAborted(retryError, signal);
          if (retryError instanceof ProtocolValidationError) throw retryError;
          throw new ProtocolValidationError(
            'SemanticReviewResult',
            retryError instanceof Error ? retryError.message : String(retryError),
          );
        }
      }

      return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks };
    },
  };
}
