/**
 * answer/issueSeverity.ts — Review issue 的 blocking / advisory 分级（BEV-366）
 *
 * `reviewService` 的 `passed = issues.length === 0` 把六种 issue code 一视同仁地当门禁，
 * 但它们性质不同：
 *  - blocking（忠实性）：放走等于交付引用造假/编造事实的回答，必须挡；
 *  - advisory（质量/完整性）：放走最多是回答不够好，不该在 repair 用尽后把整个 run 判死。
 *
 * 状态机据此分流（workflowMachine.ts 的 reviewing.onDone）：只有 blocking issue 撑过唯一
 * 一次 repair 才进 summarizing_evidence 兜底；只剩 advisory 时照常 finalize 交付，advisory
 * 随 review operation 落库供观测。misused_evidence 来自 codeValidation（标记/别名越界），
 * 同属忠实性，归 blocking。
 */

import type { AnswerValidation, AnswerValidationIssueCode, SemanticReviewCheck } from '../protocol';

const BLOCKING_ISSUE_CODES = new Set<AnswerValidationIssueCode>([
  'unsupported_claim',
  'missing_citation',
  'scope_expansion',
  'misused_evidence',
]);

/** 是否命中忠实性问题——命中即该挡（有 repair 额度先修，用尽则进兜底） */
export function hasBlockingIssue(issues: AnswerValidation['issues']): boolean {
  return issues.some(issue => BLOCKING_ISSUE_CODES.has(issue.code));
}

/**
 * BEV-376：Reviewer v2 的六项检查（SemanticReviewCheckCode）本身就是"即将发布的答案是否
 * 站得住"的忠实性判定，不像 v1 那样还混了 missing_finding/overstated_coverage 之类的
 * 质量组——v2 没有 advisory 概念，任一 verdict=violation 都算 blocking。
 */
export function blockingChecksV2(checks: SemanticReviewCheck[]): SemanticReviewCheck[] {
  return checks.filter(check => check.verdict === 'violation');
}
