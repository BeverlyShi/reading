import { describe, expect, it } from 'vitest';
import { createComposeServiceV2, type ComposeV2Input } from '../composeServiceV2';
import { createReviewServiceV2 } from '../reviewServiceV2';
import type { ChatResult } from '../../../llm/types';

function chatResult(value: unknown): ChatResult {
  return { content: JSON.stringify(value), finishReason: 'stop' };
}

const BASE_INPUT: ComposeV2Input = {
  contract: {
    resolvedQuestion: '请根据给定材料回答目标问题。',
    resolvedScope: { status: 'none' },
    sourceConstraint: { mode: 'none' },
    answerRequirements: [],
  },
  notes: { answerDraft: '研究要点', coverage: 'complete' },
  evidence: [{
    alias: 'src_1',
    sourceType: 'book',
    summary: '已检查来源',
    quote: '这是用于测试的完整证据原文，长度足够支持逐字引文核对。',
  }],
  submissionOrigin: 'researcher',
};

async function runMockPipeline(output: {
  answerDraft: string;
  coverage: 'complete' | 'partial';
  limitations?: string[];
}) {
  const compose = createComposeServiceV2({
    complete: async () => chatResult({
      ...output,
      citationQuotes: [{ alias: 'src_1', quote: BASE_INPUT.evidence[0].quote }],
    }),
  });
  const draft = await compose.compose(BASE_INPUT, new AbortController().signal);
  const review = createReviewServiceV2({
    complete: async () => chatResult({ checks: [] }),
  });
  const result = await review.review({
    contract: BASE_INPUT.contract,
    answerDraft: draft.answerDraft,
    coverage: draft.coverage,
    limitations: draft.limitations,
    citations: [{
      alias: 'src_1',
      sourceType: 'book',
      quote: BASE_INPUT.evidence[0].quote,
      material: BASE_INPUT.evidence[0].quote,
      sourceFacts: {},
    }],
  }, new AbortController().signal);
  return { draft, review: result };
}

describe('答案语义边界 golden/mock pipeline', () => {
  it('完整证据：保持 complete 并通过语义审查', async () => {
    const result = await runMockPipeline({
      answerDraft: '材料明确支持目标结论 [[cite:src_1]]。',
      coverage: 'complete',
    });
    expect(result.draft.coverage).toBe('complete');
    expect(result.draft.limitations).toBeUndefined();
    expect(result.review.checks).toEqual([]);
  });

  it('部分证据：只回答已覆盖部分，并保留明确 limitations', async () => {
    const result = await runMockPipeline({
      answerDraft: '材料只支持当前已核实的部分 [[cite:src_1]]。',
      coverage: 'partial',
      limitations: ['其余部分没有证据支持'],
    });
    expect(result.draft.coverage).toBe('partial');
    expect(result.draft.limitations).toEqual(['其余部分没有证据支持']);
    expect(result.review.checks).toEqual([]);
  });

  it('缺席证据：只报告已检查范围与边界，不编造目标列表', async () => {
    const safeAbsence = '在已检查的来源范围内，材料未提供目标条目 [[cite:src_1]]。';
    const result = await runMockPipeline({
      answerDraft: safeAbsence,
      coverage: 'partial',
      limitations: ['只能确认已检查来源未提供，不能推断其它范围'],
    });
    expect(result.draft.answerDraft).toBe(safeAbsence);
    expect(result.draft.answerDraft).not.toMatch(/(?:^|\n)\s*(?:\d+[.)、]|[-*])\s+/);
    expect(result.draft.limitations).toEqual(['只能确认已检查来源未提供，不能推断其它范围']);
    expect(result.review.checks).toEqual([]);
  });
});
