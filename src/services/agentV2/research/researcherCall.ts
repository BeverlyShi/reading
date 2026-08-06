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
 *
 * 延迟优化第三轮：强制收口轮实测模型顶满轮数后无视"≤400字"要点上限，写 1800+ tokens
 * （~26s）——收口本就只需要短语化要点，不需要 4000 的余量。FORCED_CLOSURE_MAX_TOKENS 只
 * 覆盖强制收口那一次调用（loopDriver.ts mainLoop 按 forced 传入 ResearcherCallInput.maxTokens），
 * 正常研究轮不动。截断（finishReason='length'）走既有失败处理路径：submit_answer 参数解析
 * 失败触发 loopTurn.ts 的一次修复重试，再失败则 loopDriver.ts mainLoop 的 ProtocolValidationError
 * 分支在有 citable 候选时降级为 systemForcedSubmit（P0-1 既有兜底），不需要为此新增处理。
 *
 * 延迟优化第五轮：1500 仍不够紧——实测模型顶格写满 1500（~20s 解码），但收口产物只是给净室
 * 成文的要点大纲，不是最终答案本身，800 足够容纳要点列表。截断兜底路径同上，未变。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import type { ResearcherCallInput, ResearcherCallService } from '../services';

/** 正常研究轮的默认 maxTokens——见文件头注释。 */
export const RESEARCHER_CALL_MAX_TOKENS = 4000;

/** 强制收口轮专用 maxTokens 硬帽——见文件头注释「延迟优化第五轮」。 */
export const FORCED_CLOSURE_MAX_TOKENS = 800;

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
    maxTokens: input.maxTokens ?? RESEARCHER_CALL_MAX_TOKENS,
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
