/**
 * research/researcherCall.ts — Researcher Loop 模型调用服务（BEV-372）
 *
 * 职责边界同 probe/probeService.ts、research/plannerService.ts 的 defaultCompletion：只做
 * 「messages/tools/toolChoice → chatComplete('researcher')」，不做归一/校验——那些在
 * research/loopTurn.ts 里，调用点不关心服务商细节。
 *
 * maxTokens 4000：submit_answer 的 answerDraft 是完整答案草稿，需要比普通工具决策大得多的余量
 * （对照 probeService 的 1600、plannerService 的 1200）。thinking 恒关：见 llm/types.ts 头注释，
 * 强制 toolChoice（正常轮 required / force_closure 轮 named）与 thinking 模式互斥，
 * 关闭是唯一合法组合。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import type { ResearcherCallInput, ResearcherCallService } from '../services';

export interface CreateResearcherCallServiceOptions {
  /** 注入点：测试传桩不打网络，同 probeService/plannerService 的 CreateXxxServiceOptions 惯例 */
  call?: (input: ResearcherCallInput) => ReturnType<ResearcherCallService['call']>;
  apiKey?: string;
}

function defaultCall(apiKey?: string): ResearcherCallService['call'] {
  return input => withLlmTrace('研究循环', input.messages, () => chatComplete('researcher', input.messages, {
    tools: input.tools,
    toolChoice: input.toolChoice,
    thinking: false,
    temperature: 0.2,
    maxTokens: 4000,
    apiKey,
    signal: input.signal,
  }), input.researchSessionId);
}

export function createResearcherCallService(
  opts: CreateResearcherCallServiceOptions = {},
): ResearcherCallService {
  const call = opts.call ?? defaultCall(opts.apiKey);
  return { call };
}
