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
    snippet: `候选正文-${ordinal}`,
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
