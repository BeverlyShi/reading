/**
 * answer/answerService.ts — createAnswerService：装配 AnswerService 五方法（BEV-364）
 *
 * finalize 不调模型：渲染是机械转换（见 renderAnswer.ts 头注释），直接同步计算后包一层
 * Promise.resolve，不需要单独的 finalizeService。
 *
 * 各注入点透传给对应子服务，测试可分别桩掉 compose/review/direct 三路模型调用；
 * 不传则各自走默认的 chatComplete(taskName, ...)。
 */

import type { AnswerService, FinalizeAnswerInput } from '../services';
import { createComposerService, type ComposerCompletion } from './composerService';
import { createDirectAnswerService, type DirectCompletion } from './directService';
import { createReviewService, type ReviewCompletion } from './reviewService';
import { renderFinalAnswer } from './renderAnswer';

export interface CreateAnswerServiceOptions {
  apiKey?: string;
  compose?: ComposerCompletion;
  review?: ReviewCompletion;
  direct?: DirectCompletion;
}

export function createAnswerService(opts: CreateAnswerServiceOptions = {}): AnswerService {
  const composer = createComposerService({ complete: opts.compose, apiKey: opts.apiKey });
  const reviewer = createReviewService({ complete: opts.review, apiKey: opts.apiKey });
  const direct = createDirectAnswerService({ complete: opts.direct, apiKey: opts.apiKey });

  return {
    answerDirect: input => direct.answerDirect(input),
    compose: input => composer.compose(input),
    repair: input => composer.repair(input),
    review: input => reviewer.review(input),
    finalize: (input: FinalizeAnswerInput) =>
      Promise.resolve(renderFinalAnswer(input.researchOutput, input.draft)),
  };
}
