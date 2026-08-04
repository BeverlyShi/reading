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
 *  - finishReason='length' 视为截断，重试一次（换用更简短的提示，仍走完整审查、原模型档位）；
 *  - 输出 JSON 解析/协议校验失败（但有原始文本）：不再重跑一次完整审查（pro、~11k prompt、
 *    ~8s）——阅读 agent 延迟优化专项发现这条路径在 trace 里高频出现，且多数失败是纯 JSON
 *    语法问题，无需重新审查一遍原始材料。改为一次轻量"只修 JSON"调用（`answerReviewFix`
 *    任务名，flash 档、更小 maxTokens）：输入是上次的原始输出 + 解析错误信息，指令是只输出
 *    修正后的合法 JSON、不得改变审查结论；
 *  - complete() 调用本身失败（没有可修的原始文本）、或轻量修正调用仍失败：不再向上抛错，
 *    返回 `{ checks: [], degraded: true }`——一个结构合法的"降级"结果，调用方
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
  /** 解析/协议校验失败时的轻量"只修 JSON"调用，默认走 chatComplete('answerReviewFix')（flash） */
  fix?: ReviewCompletionV2;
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

/**
 * 轻量"只修 JSON"调用的默认实现（阅读 agent 延迟优化专项）：不重跑完整审查，只把上次的
 * 非法输出修成合法 JSON，档位降 flash——但 maxTokens 不能跟着降：fix() 要求模型完整重新
 * 吐出整份 checks 数组（只修 JSON 语法、内容不变），与 defaultCompletionV2 面对的是同一份
 * 内容形状，2000 在那里已被证明会顶爆截断（见上方注释），这里同样提到 4000 保持一致，
 * 否则 fix 调用本身高频再被截断，反而系统性地把 checks 较多的场景都判成 degraded。
 */
function defaultFixCompletionV2(apiKey?: string): ReviewCompletionV2 {
  return (messages, signal) => withLlmTrace('终端作答审查·JSON修正', messages, () => chatComplete('answerReviewFix', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0,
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

/**
 * 轻量 JSON 修正调用的消息：只给"上次原始输出 + 解析失败原因"，不重复审查材料，
 * 明确要求不得改变审查结论的实质内容——这是修 JSON 语法，不是重新审查。
 */
function buildFixMessages(rawContent: string, error: unknown): LlmMessage[] {
  const detail = error instanceof Error ? error.message : String(error);
  return [
    {
      role: 'system',
      content: [
        '你是一个 JSON 修正工具。下面是一段本应是合法 JSON、但解析失败的原始输出，以及解析失败的原因。',
        '只输出修正后的合法 JSON 对象 `{ "checks": [ { "code", "severity", "analysis", ... } ] }`；',
        '只修正 JSON 语法/结构问题（如缺失引号、多余逗号、未闭合括号、混入的解释性文字等），',
        '不得增删 violation 条目、不得改写任何 analysis 的判断结论。',
        '不要输出任何解释或 markdown 代码块标记，只输出 JSON 本身。',
      ].join(''),
    },
    {
      role: 'user',
      content: [`原始输出：\n${rawContent}`, `解析失败原因：${detail}`].join('\n\n'),
    },
  ];
}

export interface ReviewServiceV2 {
  review(input: ReviewV2Input, signal: AbortSignal): Promise<SemanticReviewResult>;
}

export function createReviewServiceV2(opts: CreateReviewServiceV2Options = {}): ReviewServiceV2 {
  const complete = opts.complete ?? defaultCompletionV2(opts.apiKey);
  const fix = opts.fix ?? defaultFixCompletionV2(opts.apiKey);

  return {
    async review(input, signal) {
      const messages: LlmMessage[] = [
        { role: 'system', content: REVIEW_SYSTEM_PROMPT_V2 },
        { role: 'user', content: buildReviewPayloadV2(input) },
      ];
      const allowedCodes = input.priorViolations && input.priorViolations.length > 0
        ? new Set<SemanticReviewCheckCode>(input.priorViolations.map(v => v.code))
        : undefined;

      const callOnce = async (msgs: LlmMessage[]): Promise<string> => {
        const result = await complete(msgs, signal);
        if (result.finishReason === 'length') {
          throw new ReviewTruncatedError('审查输出被截断（finishReason=length）');
        }
        return result.content;
      };
      const parse = (content: string) =>
        parseSemanticReviewResultV2(parseJsonLoose<unknown>(content), { allowedCodes });

      let checks: SemanticReviewCheck[];
      // 有原始文本但解析/协议校验失败时才走轻量修正；complete() 本身抛错（无输出可修）时
      // firstContent 仍是 undefined，退回旧的完整重试。
      let firstContent: string | undefined;
      try {
        firstContent = await callOnce(messages);
        checks = parse(firstContent);
      } catch (error) {
        rethrowIfAborted(error, signal);
        if (error instanceof ReviewTruncatedError) {
          console.warn('[agentV2] 终端答案审查输出被截断，触发一次简化重试:', error.message);
          messages.push(truncationRetryMessage());
          try {
            checks = parse(await callOnce(messages));
          } catch (retryError) {
            rethrowIfAborted(retryError, signal);
            // BEV-368 R4：二次仍失败（截断或解析/协议校验失败）→ 审查不可用，降级而非 task_failed。
            console.warn('[agentV2] 终端答案审查二次尝试仍失败，降级为审查不可用:', retryError);
            return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [], degraded: true };
          }
        } else if (firstContent !== undefined) {
          // 阅读 agent 延迟优化专项：不重跑一次完整审查（pro、~11k prompt），改一次轻量
          // "只修 JSON"调用（flash）——输入是上次的原始输出 + 解析错误信息。
          console.warn('[agentV2] 终端答案审查输出非法，触发一次轻量 JSON 修正:', error);
          try {
            const fixed = await fix(buildFixMessages(firstContent, error), signal);
            checks = parse(fixed.content);
          } catch (fixError) {
            rethrowIfAborted(fixError, signal);
            console.warn('[agentV2] 轻量 JSON 修正仍失败，降级为审查不可用:', fixError);
            return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [], degraded: true };
          }
        } else {
          // complete() 调用本身失败（网络/模型错误），没有原始输出可修，退回完整重试。
          console.warn('[agentV2] 终端答案审查调用失败，触发一次完整重试:', error);
          messages.push(repairMessage(error));
          try {
            checks = parse(await callOnce(messages));
          } catch (retryError) {
            rethrowIfAborted(retryError, signal);
            console.warn('[agentV2] 终端答案审查二次尝试仍失败，降级为审查不可用:', retryError);
            return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks: [], degraded: true };
          }
        }
      }

      return { schemaVersion: AGENT_V2_SCHEMA_VERSION, checks };
    },
  };
}
