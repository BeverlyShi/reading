/**
 * toolGate.test.ts — 检索工具边界硬闸（BEV-371）
 *
 * 纯函数测试，不接库：全部输入内存构造，覆盖七道闸各自的拒绝码、按序短路、
 * scope/capability 的收窄逻辑与组合指纹判重。
 */
import { describe, it, expect } from 'vitest';
import { gateSearchCall, type GateContext } from '../research/tools/toolGate';
import type { ResourceDescriptor, ResolvedScope } from '../protocol';

const RESOURCES: ResourceDescriptor[] = [
  { ref: 'book:b1', label: '《活着》', kind: 'book', availability: 'available' },
  { ref: 'book:b2', label: '《许三观卖血记》', kind: 'book', availability: 'unindexed' },
  { ref: 'chapter:b1:ch1', label: '第一章', kind: 'chapter', availability: 'available' },
];

function resolvedScope(refs: string[]): ResolvedScope {
  return {
    status: 'resolved',
    confidence: 'high',
    targets: refs.map(ref => ({ type: 'named_book' as const, ref, label: ref })),
  };
}

function ctx(overrides: Partial<GateContext> = {}): GateContext {
  return {
    contract: {
      resolvedScope: resolvedScope(['book:b1']),
      sourceConstraint: { mode: 'none' },
    },
    resources: RESOURCES,
    searchableIds: ['b1'],
    webAvailable: true,
    seenFingerprints: new Set(),
    budgetRemaining: { searchCalls: 5, pageReads: 5 },
    ...overrides,
  };
}

describe('gateSearchCall · arguments（第 1 道闸）', () => {
  it.each([undefined, '', '   '])('query=%j → invalid_arguments', query => {
    const verdict = gateSearchCall('search_books', { query }, ctx());
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_arguments' });
  });

  it('坏 JSON 标记 → invalid_arguments，优先于 scope 与预算', () => {
    const verdict = gateSearchCall(
      'search_books',
      { targetRefs: ['book:zzz'] },
      ctx({ argumentError: 'invalid_json', budgetRemaining: { searchCalls: 0, pageReads: 0 } }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_arguments' });
  });

  it('coverage bootstrap 仅允许 search_books 空 query', () => {
    expect(gateSearchCall('search_books', { query: '' }, ctx({ allowEmptyCoverageQuery: true }))).toMatchObject({ ok: true });
    expect(gateSearchCall('search_web', { query: '' }, ctx({ allowEmptyCoverageQuery: true }))).toMatchObject({ ok: false, code: 'invalid_arguments' });
  });

  it('coverage bootstrap 的坏 JSON 仍拒绝', () => {
    const verdict = gateSearchCall(
      'search_books',
      {},
      ctx({ allowEmptyCoverageQuery: true, argumentError: 'invalid_json' }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_arguments' });
  });
});

describe('gateSearchCall · scope（第 2 道闸）', () => {
  it('targetRefs 缺省 = 冻结 scope，resolvedTargetIds = searchableIds', () => {
    const verdict = gateSearchCall('search_books', { query: 'q' }, ctx());
    expect(verdict).toMatchObject({ ok: true, resolvedTargetIds: ['b1'] });
  });

  it('scope 为 none 时不限定：全库可搜，忽略模型给的 targetRefs', () => {
    const noneCtx = ctx({
      contract: { resolvedScope: { status: 'none' }, sourceConstraint: { mode: 'none' } },
      searchableIds: ['b1', 'b2'],
    });
    const verdict = gateSearchCall('search_books', { query: 'q', targetRefs: ['book:whatever'] }, noneCtx);
    expect(verdict).toMatchObject({ ok: true, resolvedTargetIds: ['b1', 'b2'] });
  });

  it('scope 外 ref → scope_violation', () => {
    const verdict = gateSearchCall('search_books', { query: 'q', targetRefs: ['book:zzz'] }, ctx());
    expect(verdict).toMatchObject({ ok: false, code: 'scope_violation' });
  });

  it('chapter ref 归属书判定：章节 ref 落在合法书内即通过', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', targetRefs: ['chapter:b1:ch1'] },
      ctx(),
    );
    expect(verdict).toMatchObject({ ok: true, resolvedTargetIds: ['b1'] });
  });

  it('search_web 没有 scope 概念，不做 ref 校验', () => {
    const verdict = gateSearchCall('search_web', { query: 'q' }, ctx());
    expect(verdict.ok).toBe(true);
  });
});

describe('gateSearchCall · source constraint（第 2 道闸）', () => {
  it('book_only 下 search_web → source_forbidden', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'book_only' } } });
    const verdict = gateSearchCall('search_web', { query: 'q' }, c);
    expect(verdict).toMatchObject({ ok: false, code: 'source_forbidden' });
  });

  it('book_only 下 search_books 不拒', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'book_only' } } });
    const verdict = gateSearchCall('search_books', { query: 'q' }, c);
    expect(verdict.ok).toBe(true);
  });

  it('no_retrieval 挡两个工具', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'no_retrieval' } } });
    expect(gateSearchCall('search_books', { query: 'q' }, c)).toMatchObject({ ok: false, code: 'source_forbidden' });
    expect(gateSearchCall('search_web', { query: 'q' }, c)).toMatchObject({ ok: false, code: 'source_forbidden' });
  });

  it('web_required 下 search_books 不拒（答案侧闸归 BEV-376）', () => {
    const c = ctx({
      contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'web_required' } },
    });
    const verdict = gateSearchCall('search_books', { query: 'q' }, c);
    expect(verdict.ok).toBe(true);
  });
});

describe('gateSearchCall · capability（第 3 道闸）', () => {
  it('未索引书集合（全不可检索）→ source_unavailable', () => {
    const c = ctx({
      contract: { resolvedScope: resolvedScope(['book:b2']), sourceConstraint: { mode: 'none' } },
      searchableIds: ['b1'],
    });
    const verdict = gateSearchCall('search_books', { query: 'q', targetRefs: ['book:b2'] }, c);
    expect(verdict).toMatchObject({ ok: false, code: 'source_unavailable' });
  });

  it('部分未索引 → 收窄为交集继续', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', targetRefs: ['book:b1', 'book:b2'] },
      ctx(),
    );
    expect(verdict).toMatchObject({ ok: true, resolvedTargetIds: ['b1'] });
  });

  it('search_web 在 webAvailable=false → source_unavailable', () => {
    const verdict = gateSearchCall('search_web', { query: 'q' }, ctx({ webAvailable: false }));
    expect(verdict).toMatchObject({ ok: false, code: 'source_unavailable' });
  });
});

describe('gateSearchCall · dedupe（第 6 道闸）', () => {
  it('同 query 不同 tool 不判重', () => {
    const seen = new Set<string>();
    const first = gateSearchCall('search_books', { query: 'q' }, ctx({ seenFingerprints: seen }));
    if (!first.ok) throw new Error('unexpected reject');
    seen.add(first.fingerprint);
    const second = gateSearchCall('search_web', { query: 'q' }, ctx({ seenFingerprints: seen }));
    expect(second.ok).toBe(true);
  });

  it('同 query 同 tool 不同 targets 不判重', () => {
    const seen = new Set<string>();
    const first = gateSearchCall('search_books', { query: 'q', targetRefs: ['book:b1'] }, ctx({ seenFingerprints: seen }));
    if (!first.ok) throw new Error('unexpected reject');
    seen.add(first.fingerprint);
    const c = ctx({
      contract: { resolvedScope: resolvedScope(['book:b1', 'book:b2']), sourceConstraint: { mode: 'none' } },
      searchableIds: ['b1', 'b2'],
      seenFingerprints: seen,
    });
    const second = gateSearchCall('search_books', { query: 'q', targetRefs: ['book:b2'] }, c);
    expect(second.ok).toBe(true);
  });

  it('完全相同（query + tool + targets）→ duplicate_query', () => {
    const seen = new Set<string>();
    const first = gateSearchCall('search_books', { query: 'q', targetRefs: ['book:b1'] }, ctx({ seenFingerprints: seen }));
    if (!first.ok) throw new Error('unexpected reject');
    seen.add(first.fingerprint);
    const second = gateSearchCall(
      'search_books',
      { query: 'q', targetRefs: ['book:b1'] },
      ctx({ seenFingerprints: seen }),
    );
    expect(second).toMatchObject({ ok: false, code: 'duplicate_query' });
  });
});

describe('gateSearchCall · query language（第 5 道闸，P0-2）', () => {
  it('目标书语言 en，query 纯中文 → query_language_mismatch', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'none' }, resourceLanguages: { b1: 'en' } } });
    const verdict = gateSearchCall('search_books', { query: '作者如何定义忙碌大脑' }, c);
    expect(verdict).toMatchObject({ ok: false, code: 'query_language_mismatch' });
  });

  it('目标书语言 zh，query 纯英文 → query_language_mismatch', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'none' }, resourceLanguages: { b1: 'zh' } } });
    const verdict = gateSearchCall('search_books', { query: 'How does the book define Busy Brain?' }, c);
    expect(verdict).toMatchObject({ ok: false, code: 'query_language_mismatch' });
  });

  it('语言一致时放行', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'none' }, resourceLanguages: { b1: 'en' } } });
    const verdict = gateSearchCall('search_books', { query: 'How does the book define Busy Brain?' }, c);
    expect(verdict.ok).toBe(true);
  });

  it('目标书语言未回填（resourceLanguages 无该书条目）→ 放行，不误拦', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'none' } } });
    const verdict = gateSearchCall('search_books', { query: '作者如何定义忙碌大脑' }, c);
    expect(verdict.ok).toBe(true);
  });

  it('多本目标书语言不一致 → 放行，不误拦', () => {
    const c = ctx({
      contract: {
        resolvedScope: resolvedScope(['book:b1', 'book:b2']),
        sourceConstraint: { mode: 'none' },
        resourceLanguages: { b1: 'en', b2: 'zh' },
      },
      searchableIds: ['b1', 'b2'],
    });
    const verdict = gateSearchCall('search_books', { query: '作者如何定义忙碌大脑' }, c);
    expect(verdict.ok).toBe(true);
  });

  it('search_web 不做语言一致性判定', () => {
    const c = ctx({ contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'none' }, resourceLanguages: { b1: 'en' } } });
    const verdict = gateSearchCall('search_web', { query: '作者如何定义忙碌大脑' }, c);
    expect(verdict.ok).toBe(true);
  });
});

describe('gateSearchCall · budget（第 7 道闸）', () => {
  it('预算为 0 → budget_exhausted', () => {
    const verdict = gateSearchCall('search_books', { query: 'q' }, ctx({ budgetRemaining: { searchCalls: 0, pageReads: 5 } }));
    expect(verdict).toMatchObject({ ok: false, code: 'budget_exhausted' });
  });
});

describe('gateSearchCall · 完整来源无预算拒绝', () => {
  it('来源 complete 时优先 source_exhausted，不消耗预算', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: '另一个问法', targetRefs: ['book:b1'] },
      ctx({
        exhaustedSourceRefs: new Set(['book:b1']),
        budgetRemaining: { searchCalls: 5, pageReads: 5 },
      }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'source_exhausted' });
  });
});

describe('gateSearchCall · 按序短路', () => {
  it('scope 违规时即使预算为 0，报的是 scope_violation 而非 budget_exhausted', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', targetRefs: ['book:zzz'] },
      ctx({ budgetRemaining: { searchCalls: 0, pageReads: 0 } }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'scope_violation' });
  });

  it('source_forbidden 优先于 capability：book_only 下 search_web 即便联网可用也报 source_forbidden', () => {
    const c = ctx({
      contract: { resolvedScope: resolvedScope(['book:b1']), sourceConstraint: { mode: 'book_only' } },
      webAvailable: true,
    });
    expect(gateSearchCall('search_web', { query: 'q' }, c)).toMatchObject({ ok: false, code: 'source_forbidden' });
  });
});
