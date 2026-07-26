/**
 * issueSeverity.test.ts — blocking / advisory 分级表（BEV-366）
 */
import { describe, expect, it } from 'vitest';
import type { AnswerValidation } from '../../protocol';
import { hasBlockingIssue } from '../issueSeverity';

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
