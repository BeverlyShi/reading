/**
 * answer/composerService.ts — Compose/Repair 模型调用（BEV-364）
 *
 * 职责边界与 probe/probeService.ts、research/plannerService.ts 一致：只做
 * ResearchOutput(+草稿+issues) → 调模型 → 包装 AnswerDraft。不查库、不解析证据。
 *
 * 服务内保留「一次修复重试」，但只管输出形态是否合法——composer 输出空文本视为非法
 * （AnswerDraft.body 是必填非空字符串）。引用语义是否站得住不在这里重试，那是
 * Review→Repair 编排层的事，两层不重叠（决策六）。
 *
 * Repair 复用同一份 System Prompt 与调用配置：只是多收一份「上一稿 + 待修问题」。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { AGENT_V2_SCHEMA_VERSION, ProtocolValidationError, type AnswerDraft } from '../protocol';
import type { ComposeAnswerInput, RepairAnswerInput } from '../services';
import { buildComposerPayload } from './composerPayload';
import { COMPOSER_SYSTEM_PROMPT } from './composerSystemPrompt';

export interface ComposerService {
  compose(input: ComposeAnswerInput): Promise<AnswerDraft>;
  repair(input: RepairAnswerInput): Promise<AnswerDraft>;
}

/** 注入点：默认走 chatComplete('answerComposer')，测试传桩不打网络 */
export type ComposerCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

export interface CreateComposerServiceOptions {
  complete?: ComposerCompletion;
  apiKey?: string;
}

function defaultCompletion(apiKey?: string): ComposerCompletion {
  return (messages, signal) => withLlmTrace('作答生成', messages, () => chatComplete('answerComposer', messages, {
    thinking: false,
    temperature: 0.3,
    maxTokens: 2000,
    apiKey,
    signal,
  }));
}

function emptyOutputRepairMessage(): LlmMessage {
  return {
    role: 'user',
    content: '上一次输出为空文本。请直接输出回答正文（Markdown），不要输出空内容，也不要输出正文之外的任何说明。',
  };
}

function repairContextBlock(input: RepairAnswerInput): string {
  return [
    '以下是你上一次输出的正文，以及审查发现的问题。请针对这些问题修正正文，其余部分尽量保持不变。',
    `<previous_draft>\n${input.draft.body}\n</previous_draft>`,
    `<issues>\n${JSON.stringify(input.validation.issues)}\n</issues>`,
  ].join('\n\n');
}

export function createComposerService(opts: CreateComposerServiceOptions = {}): ComposerService {
  const complete = opts.complete ?? defaultCompletion(opts.apiKey);

  async function attempt(messages: LlmMessage[], signal: AbortSignal): Promise<AnswerDraft> {
    const result = await complete(messages, signal);
    const body = result.content.trim();
    if (!body) throw new ProtocolValidationError('AnswerDraft', 'compose 输出为空文本');
    return { schemaVersion: AGENT_V2_SCHEMA_VERSION, body };
  }

  async function runWithRetry(messages: LlmMessage[], signal: AbortSignal): Promise<AnswerDraft> {
    try {
      return await attempt(messages, signal);
    } catch (error) {
      rethrowIfAborted(error, signal);
      console.warn('[agentV2] Compose 输出非法，触发一次修复重试:', error);
      messages.push(emptyOutputRepairMessage());
      try {
        return await attempt(messages, signal);
      } catch (retryError) {
        rethrowIfAborted(retryError, signal);
        if (retryError instanceof ProtocolValidationError) throw retryError;
        throw new ProtocolValidationError(
          'AnswerDraft',
          retryError instanceof Error ? retryError.message : String(retryError),
        );
      }
    }
  }

  return {
    compose(input: ComposeAnswerInput): Promise<AnswerDraft> {
      const messages: LlmMessage[] = [
        { role: 'system', content: COMPOSER_SYSTEM_PROMPT },
        { role: 'user', content: buildComposerPayload(input.researchOutput) },
      ];
      return runWithRetry(messages, input.signal);
    },

    repair(input: RepairAnswerInput): Promise<AnswerDraft> {
      const messages: LlmMessage[] = [
        { role: 'system', content: COMPOSER_SYSTEM_PROMPT },
        { role: 'user', content: buildComposerPayload(input.researchOutput) },
        { role: 'user', content: repairContextBlock(input) },
      ];
      return runWithRetry(messages, input.signal);
    },
  };
}
