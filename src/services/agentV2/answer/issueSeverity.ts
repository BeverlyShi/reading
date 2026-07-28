/**
 * answer/issueSeverity.ts — Review issue 的 blocking / advisory 分级（BEV-366 → BEV-368 R1 v2）
 *
 * v1 compose/review 链（`reviewService` 的六项 issue code 门禁）已随 BEV-368 语义审查
 * 重设计下线并清理；本文件仅保留 v2 severity 门控，见下。
 */

import type { SemanticReviewCheck } from '../protocol';

/**
 * BEV-368 R1：Reviewer v2 收窄为四类实质性错误 + coverage 连锁项后，每条 violation 自带
 * severity（'material' | 'minor'）——只有 material 才撑得起"挡下这份答案、触发 repair"，
 * minor（如轻微措辞瑕疵）只进 trace 记录，不阻断放行、不消耗唯一一次 repair 额度。
 */
export function blockingChecksV2(checks: SemanticReviewCheck[]): SemanticReviewCheck[] {
  return checks.filter(check => check.severity === 'material');
}

/** minor violation：不阻断，仅供 trace 记录观测（answerActorsV2.ts/traceAdapter.ts 使用） */
export function advisoryChecksV2(checks: SemanticReviewCheck[]): SemanticReviewCheck[] {
  return checks.filter(check => check.severity === 'minor');
}
