/**
 * answer/answerService.ts — createAnswerService：装配 AnswerService（BEV-364；BEV-375 收窄）
 *
 * BEV-375：v1 固定阶段链下线，compose/review 两个模型调用步骤连同 composerService.ts/
 * reviewService.ts 一并删除。AnswerService 只剩 answerDirect——探测判定 direct 时的直答
 * 路径，走 directService.ts。
 *
 * 硬切阶段 4：finalize 一并移除——investigate 分支的终稿渲染搬进 agentAnswerActor.ts
 * （renderAnswerV2），v1 的 ResearchOutput → AnswerDraft 形状已无生产产出点。
 */

import type { AnswerService } from '../services';
import { createDirectAnswerService, type DirectCompletion } from './directService';

export interface CreateAnswerServiceOptions {
  apiKey?: string;
  direct?: DirectCompletion;
}

export function createAnswerService(opts: CreateAnswerServiceOptions = {}): AnswerService {
  const direct = createDirectAnswerService({ complete: opts.direct, apiKey: opts.apiKey });

  return {
    answerDirect: input => direct.answerDirect(input),
  };
}
