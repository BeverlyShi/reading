/**
 * answer/reviewService.ts — Review 阶段：代码校验 + 语义审查合并（BEV-364 决策二）
 *
 * 状态机只有一个 reviewing 状态、一个 review operation，Review 阶段内部先跑确定性
 * 代码校验（codeValidation.ts），再跑一次整篇语义审查模型调用，两边 issues 合并成一份
 * AnswerValidation 返回。代码校验发现问题时语义审查照跑不省——省掉这次调用，Repair
 * 就只能修语法问题，语义问题要等第二次复核才第一次暴露，等于把仅有的一次 Repair
 * 机会浪费在半份问题清单上。
 *
 * 服务内的「一次修复重试」只管语义审查输出的 JSON 形态是否合法，不代表引用语义
 * 已经复核完整——那本来就是 Review→Repair 编排层要做的事。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, type AnswerValidation } from '../protocol';
import type { ReviewAnswerInput } from '../services';
import { buildCitationAliasMap } from './citations';
import { validateAnswerDraftAgainstCode } from './codeValidation';
import { buildReviewPayload } from './reviewPayload';
import { parseSemanticReviewIssues } from './reviewParse';
import { REVIEW_SYSTEM_PROMPT } from './reviewSystemPrompt';

export interface ReviewService {
  review(input: ReviewAnswerInput): Promise<AnswerValidation>;
}

/** 注入点：默认走 chatComplete('answerReviewer')，测试传桩不打网络 */
export type ReviewCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

export interface CreateReviewServiceOptions {
  complete?: ReviewCompletion;
  apiKey?: string;
}

function defaultCompletion(apiKey?: string): ReviewCompletion {
  return (messages, signal) => withLlmTrace('作答校验', messages, () => chatComplete('answerReviewer', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0.1,
    maxTokens: 1200,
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
      '只重新输出一个合法的 JSON 对象，不要解释。',
    ].join('\n'),
  };
}

export function createReviewService(opts: CreateReviewServiceOptions = {}): ReviewService {
  const complete = opts.complete ?? defaultCompletion(opts.apiKey);

  return {
    async review(input: ReviewAnswerInput): Promise<AnswerValidation> {
      const codeIssues = validateAnswerDraftAgainstCode(input.draft, input.researchOutput);
      const aliasMap = buildCitationAliasMap(input.researchOutput);
      const messages: LlmMessage[] = [
        { role: 'system', content: REVIEW_SYSTEM_PROMPT },
        { role: 'user', content: buildReviewPayload(input.researchOutput, input.draft) },
      ];

      const attempt = async (): Promise<AnswerValidation['issues']> => {
        const result = await complete(messages, input.signal);
        return parseSemanticReviewIssues(parseJsonLoose<unknown>(result.content), { aliasMap });
      };

      let semanticIssues: AnswerValidation['issues'];
      try {
        semanticIssues = await attempt();
      } catch (error) {
        rethrowIfAborted(error, input.signal);
        console.warn('[agentV2] 语义审查输出非法，触发一次修复重试:', error);
        messages.push(repairMessage(error));
        try {
          semanticIssues = await attempt();
        } catch (retryError) {
          rethrowIfAborted(retryError, input.signal);
          if (retryError instanceof ProtocolValidationError) throw retryError;
          throw new ProtocolValidationError(
            'AnswerValidation',
            retryError instanceof Error ? retryError.message : String(retryError),
          );
        }
      }

      const issues = [...codeIssues, ...semanticIssues];
      return { schemaVersion: AGENT_V2_SCHEMA_VERSION, passed: issues.length === 0, issues };
    },
  };
}
