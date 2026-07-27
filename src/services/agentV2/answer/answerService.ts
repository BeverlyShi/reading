/**
 * answer/answerService.ts — createAnswerService：装配 AnswerService（BEV-364；BEV-375 收窄）
 *
 * BEV-375：v1 固定阶段链下线，compose/review 两个模型调用步骤连同 composerService.ts/
 * reviewService.ts 一并删除。AnswerService 只剩两方法：
 *  - answerDirect：探测判定 direct 时的直答路径，走 directService.ts；
 *  - finalize：不调模型，渲染是机械转换（见 renderAnswer.ts 头注释），直接同步计算后
 *    包一层 Promise.resolve，不需要单独的 finalizeService。
 */

import type { AnswerService, FinalizeAnswerInput } from '../services';
import { createDirectAnswerService, type DirectCompletion } from './directService';
import { renderFinalAnswer } from './renderAnswer';

export interface CreateAnswerServiceOptions {
  apiKey?: string;
  direct?: DirectCompletion;
}

export function createAnswerService(opts: CreateAnswerServiceOptions = {}): AnswerService {
  const direct = createDirectAnswerService({ complete: opts.direct, apiKey: opts.apiKey });

  return {
    answerDirect: input => direct.answerDirect(input),
    finalize: (input: FinalizeAnswerInput) =>
      Promise.resolve(renderFinalAnswer(input.researchOutput, input.draft)),
  };
}
