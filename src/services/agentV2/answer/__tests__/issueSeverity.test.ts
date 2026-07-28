/**
 * issueSeverity.test.ts — blocking / advisory 分级表（BEV-366 v1 + BEV-368 R1 v2 severity 门控）
 */
import { describe, expect, it } from 'vitest';
import type { AnswerValidation, SemanticReviewCheck } from '../../protocol';
import { advisoryChecksV2, blockingChecksV2, hasBlockingIssue } from '../issueSeverity';

const issue = (code: AnswerValidation['issues'][number]['code']) => ({ code, message: 'x' });

describe('hasBlockingIssue', () => {
  it('无 issue → 无 blocking', () => {
    expect(hasBlockingIssue([])).toBe(false);
  });

  it('忠实性问题（unsupported_claim/missing_citation/scope_expansion/misused_evidence）→ blocking', () => {
    for (const code of ['unsupported_claim', 'missing_citation', 'scope_expansion', 'misused_evidence'] as const) {
      expect(hasBlockingIssue([issue(code)])).toBe(true);
    }
  });

  it('质量组问题（missing_finding/overstated_coverage/requirement_violation）→ 非 blocking', () => {
    for (const code of ['missing_finding', 'overstated_coverage', 'requirement_violation'] as const) {
      expect(hasBlockingIssue([issue(code)])).toBe(false);
    }
  });

  it('blocking 与 advisory 混合 → 命中 blocking', () => {
    expect(hasBlockingIssue([issue('overstated_coverage'), issue('unsupported_claim')])).toBe(true);
  });
});

const checkV2 = (code: SemanticReviewCheck['code'], severity: SemanticReviewCheck['severity']): SemanticReviewCheck => ({
  code, severity, analysis: 'x',
});

describe('blockingChecksV2（BEV-368 R1：severity 门控）', () => {
  it('无 checks → 无 blocking', () => {
    expect(blockingChecksV2([])).toEqual([]);
  });

  it('severity=material → 触发 repair（blocking）', () => {
    const checks = [checkV2('citation_mismatch', 'material')];
    expect(blockingChecksV2(checks)).toEqual(checks);
  });

  it('severity=minor → 不触发 repair，只进 advisory 记录', () => {
    const checks = [checkV2('citation_mismatch', 'minor')];
    expect(blockingChecksV2(checks)).toEqual([]);
    expect(advisoryChecksV2(checks)).toEqual(checks);
  });

  it('material 与 minor 混合 → 只有 material 部分 blocking', () => {
    const material = checkV2('fabricated_fact', 'material');
    const minor = checkV2('misleading_completeness', 'minor');
    expect(blockingChecksV2([material, minor])).toEqual([material]);
    expect(advisoryChecksV2([material, minor])).toEqual([minor]);
  });
});
