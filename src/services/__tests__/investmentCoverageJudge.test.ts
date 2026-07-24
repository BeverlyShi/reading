import { describe, expect, it } from 'vitest';
import {
  auditInvestmentCitations,
  finalizeInvestmentJudge,
  type InvestmentJudgeDraft,
} from '../__evals__/investmentCoverageJudge';
import { INVESTMENT_COVERAGE_SET } from '../__evals__/investmentCoverageEvalSet';

const fullDraft: InvestmentJudgeDraft = {
  scores: {
    correctness: 25,
    completeness: 15,
    citationFaithfulness: 15,
    citationCoverage: 10,
    citationValidity: 5,
    citationPrecision: 5,
    answerability: 10,
    boundary: 5,
    sourceCompliance: 5,
    operationCompletion: 5,
  },
  trapPass: true,
  hardFailures: [],
  rationale: 'ok',
  improvement: '',
};

describe('investment coverage judge', () => {
  it('audits E/W/paragraph markers against captured evidence', () => {
    const audit = auditInvestmentCitations(
      '书内[E1] 网页[W2] 原段[段落 3] 假的[E9]',
      [
        {
          id: 1, source: 'book', quote: 'a', sourceIndex: 1, chunkId: 'c1',
          cfiStart: '', cfiEnd: '', supports: ['Q1'],
        },
        {
          id: 2, source: 'web', quote: 'b', sourceIndex: 0, chunkId: '',
          cfiStart: '', cfiEnd: '', supports: ['Q1'], web: { url: 'https://example.com' },
        },
      ],
      [{ index: 3, chunkId: 'c3', text: 'c', cfiStart: '', cfiEnd: '' }],
    );
    expect(audit).toEqual({ total: 4, valid: 3, invalid: ['E9'] });
  });

  it('turns an invalid citation into a hard failure', () => {
    const result = finalizeInvestmentJudge(
      INVESTMENT_COVERAGE_SET[0],
      fullDraft,
      { total: 2, valid: 1, invalid: ['E9'] },
    );
    expect(result.scores.citationValidity).toBe(2.5);
    expect(result.hardFailures).toContain('fabricated_citation');
    expect(result.passed).toBe(false);
  });

  it('requires the dedicated trap check on trap questions', () => {
    const result = finalizeInvestmentJudge(
      INVESTMENT_COVERAGE_SET.find(q => q.id === 'Q05')!,
      { ...fullDraft, trapPass: false },
      { total: 1, valid: 1, invalid: [] },
    );
    expect(result.qualityScore).toBe(100);
    expect(result.passed).toBe(false);
  });
});
