/**
 * answer/__tests__/fallbackSummaryV2.test.ts — buildFallbackSummaryV2FromCandidates（BEV-368 E3）
 *
 * Evidence 表为空（如答案零合法引用、从未晋升过）时的降级摘要证据源解耦：退查登记簿
 * citable 候选直接渲染，不依赖「答案曾通过引用晋升」这个前提。
 */
import { describe, expect, it } from 'vitest';
import { buildFallbackSummaryV2FromCandidates } from '../fallbackSummaryV2';
import type { SearchCandidateRecord } from '../../protocol';

function candidate(ordinal: number, overrides: Partial<SearchCandidateRecord> = {}): SearchCandidateRecord {
  return {
    candidateRef: `cand-${ordinal}`,
    actionId: 'action-1',
    researchSessionId: 'sess-1',
    sourceType: 'book',
    citable: true,
    // 长度须过 isQuotableCandidate 的验真下限（MIN_VERIFIABLE_QUOTE_CHARS=16 归一化字符），
    // 否则会被 P0-2 的过滤剔掉——短于此值的候选本就凑不出可展示引文
    snippet: `候选正文-${ordinal}：这是一段够长的书内摘录正文内容`,
    sourceFacts: { bookRef: 'book:b1', bookTitle: '活着' },
    aliasOrdinal: ordinal,
    ...overrides,
  };
}

describe('buildFallbackSummaryV2FromCandidates', () => {
  it('候选为空 → 返回 null（维持 no_evidence_blocked 现状）', () => {
    expect(buildFallbackSummaryV2FromCandidates({ candidates: [] })).toBeNull();
  });

  it('候选非空 → 生成 coverage=partial 的降级摘要，正文引用候选别名、说明未通过作答校验', () => {
    const summary = buildFallbackSummaryV2FromCandidates({ candidates: [candidate(2), candidate(1)] });
    expect(summary).not.toBeNull();
    expect(summary?.coverage).toBe('partial');
    // aliasOrdinal 升序排列，不依赖传入顺序
    expect(summary?.body).toContain('候选正文-1');
    expect(summary?.body.indexOf('候选正文-1')).toBeLessThan(summary!.body.indexOf('候选正文-2'));
    expect(summary?.body).toContain('答案未通过作答校验，以下为已检索证据要点');
    expect(summary?.evidence).toHaveLength(2);
    expect(summary?.evidenceIds).toEqual(['cand-1', 'cand-2']);
  });

  it('snippet 截断到 200 字', () => {
    const longSnippet = '字'.repeat(300);
    const summary = buildFallbackSummaryV2FromCandidates({
      candidates: [candidate(1, { snippet: longSnippet })],
    });
    expect(summary?.evidence?.[0]).toMatchObject({ quote: '字'.repeat(200) });
  });

  it('截断点落在代理对中间时按码点截断，quote 尾部不留孤立高位代理（C1-a）', () => {
    const snippet = `${'a'.repeat(199)}\u{1F600}尾巴`;
    expect(/[\uD800-\uDBFF]$/.test(snippet.slice(0, 200))).toBe(true); // 前提确认
    const summary = buildFallbackSummaryV2FromCandidates({
      candidates: [candidate(1, { snippet })],
    });
    const quote = (summary?.evidence?.[0] as { quote: string }).quote;
    expect(quote).toBe(`${'a'.repeat(199)}\u{1F600}`);
    expect(/[\uD800-\uDBFF]$/.test(quote)).toBe(false);
  });

  it('最多展示前 8 条（aliasOrdinal 升序）', () => {
    const candidates = Array.from({ length: 10 }, (_, i) => candidate(i + 1));
    const summary = buildFallbackSummaryV2FromCandidates({ candidates });
    expect(summary?.evidence).toHaveLength(8);
    expect(summary?.evidenceIds).toEqual(candidates.slice(0, 8).map(c => c.candidateRef));
  });
});

/**
 * P0-2（docs/agent-v2-检索取证与收口修复主线-20260811.md §2.4）：兜底候选分支此前不做
 * 任何过滤，coverage 骨架条目（snippet 恒为空、citable=true、alias_ordinal 最小）稳稳
 * 占满前 8 条，用户收到 8 行「（无可展示引文）」空壳。过滤口径与 loopDriver 的
 * eligibleForcedSubmitCandidates 同源（quoteVerification.isQuotableCandidate）。
 */
describe('buildFallbackSummaryV2FromCandidates · P0-2 空壳占位过滤', () => {
  it('空 snippet 候选全部被滤掉 → 返回 null，不渲染「（无可展示引文）」占位列表', () => {
    const skeletons = Array.from({ length: 8 }, (_, i) =>
      candidate(i + 1, { snippet: '', sourceFacts: { bookRef: 'book:b1', structuralSample: true } }));
    expect(buildFallbackSummaryV2FromCandidates({ candidates: skeletons })).toBeNull();
  });

  it('trace 844bb273 复现形状：骨架占位在前、真实摘录在后 → 只渲染真实摘录', () => {
    const skeletons = Array.from({ length: 18 }, (_, i) =>
      candidate(i + 1, { snippet: '', sourceFacts: { bookRef: 'book:b1', structuralSample: true } }));
    const real = candidate(27, {
      snippet: '你可以去 www.BusyBrainCure.com 免费做这个包含二十道题的忙碌脑自测。',
    });
    const summary = buildFallbackSummaryV2FromCandidates({ candidates: [...skeletons, real] });
    expect(summary).not.toBeNull();
    expect(summary?.evidenceIds).toEqual(['cand-27']);
    expect(summary?.body).not.toContain('（无可展示引文）');
    expect(summary?.body).toContain('www.BusyBrainCure.com');
  });

  it('snippet 非空但短于验真下限的候选同样被滤掉（送进 answerGate 也是 quote_too_short）', () => {
    expect(buildFallbackSummaryV2FromCandidates({
      candidates: [candidate(1, { snippet: '太短了' })],
    })).toBeNull();
  });

  it('reason=structural_sample 的真实章节正文不被误伤（只滤 structuralSample 标记）', () => {
    const summary = buildFallbackSummaryV2FromCandidates({
      candidates: [candidate(1, { snippet: '这是一段实打实的章节正文，长度足够作为兜底证据展示。' })],
    });
    expect(summary?.evidenceIds).toEqual(['cand-1']);
  });
});
