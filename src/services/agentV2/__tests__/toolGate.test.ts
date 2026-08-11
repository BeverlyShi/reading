/**
 * toolGate.test.ts — 检索工具边界硬闸（BEV-371）
 *
 * 纯函数测试，不接库：全部输入内存构造，覆盖九道闸各自的拒绝码、按序短路、
 * scope/capability 的收窄逻辑与组合指纹判重（query 指纹 + P1-1 evidence-gap 指纹）。
 */
import { describe, it, expect } from 'vitest';
import { allSourcesExhausted, gateSearchCall, type GateContext } from '../research/tools/toolGate';
import { progressFromEntrance } from '../research/researchProgress';
import { isTerminalRejection, type EvidenceAssessment, type RejectionCode, type ResourceDescriptor, type ResolvedScope, type TaskContract } from '../protocol';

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

describe('gateSearchCall · dedupe evidence gap（第 7 道闸，P1-1；#10 轮级计数）', () => {
  it('同 gap 已占 1 个研究轮 → 第 2 轮改写 query 继续补证仍放行', () => {
    const first = gateSearchCall(
      'search_books',
      { query: '作者如何定义 SHIFT', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const consumed = new Map<string, number>([[first.gapFingerprint!, 1]]);
    const second = gateSearchCall(
      'search_books',
      { query: 'SHIFT 概念的具体含义是什么', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx({ consumedGapFingerprints: consumed }),
    );
    expect(second.ok).toBe(true);
  });

  it('同 gap 已占 2 个研究轮 → 第 3 轮拒绝（duplicate_evidence_gap）', () => {
    const first = gateSearchCall(
      'search_books',
      { query: '作者如何定义 SHIFT', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const consumed = new Map<string, number>([[first.gapFingerprint!, 2]]);
    const third = gateSearchCall(
      'search_books',
      { query: 'SHIFT 到底指什么', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx({ consumedGapFingerprints: consumed }),
    );
    expect(third).toMatchObject({ ok: false, code: 'duplicate_evidence_gap' });
    if (third.ok) throw new Error('unexpected pass');
    expect(third.message).toContain('definition');
    expect(third.message).toContain('2');
  });

  it('同轮多条不同 query 共用一次配额：调用方剔除本轮后计数不变，全部放行', () => {
    // 调用方（toolExecutor）不在批内递增，同批第二条看到的仍是「此前 0 轮」
    const consumed = new Map<string, number>();
    for (const query of ['SHIFT 是什么', 'SHIFT 的适用条件', 'SHIFT 的反例']) {
      const verdict = gateSearchCall(
        'search_books',
        { query, gapId: 'definition', targetRefs: ['book:b1'] },
        ctx({ consumedGapFingerprints: consumed }),
      );
      expect(verdict.ok).toBe(true);
    }
  });

  it('同 gap 换 targetRefs → 放行（范围变化属实质变化）', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const consumed = new Map<string, number>([[first.gapFingerprint!, 2]]);
    const c = ctx({
      contract: { resolvedScope: resolvedScope(['book:b1', 'book:b2']), sourceConstraint: { mode: 'none' } },
      searchableIds: ['b1', 'b2'],
      consumedGapFingerprints: consumed,
    });
    const second = gateSearchCall(
      'search_books',
      { query: 'q2', gapId: 'definition', targetRefs: ['book:b2'] },
      c,
    );
    expect(second.ok).toBe(true);
  });

  it('同 gap 换 tool → 放行（工具变化属实质变化）', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const consumed = new Map<string, number>([[first.gapFingerprint!, 2]]);
    const second = gateSearchCall(
      'search_web',
      { query: 'q', gapId: 'definition' },
      ctx({ consumedGapFingerprints: consumed }),
    );
    expect(second.ok).toBe(true);
  });

  it('不同 gap 词汇相近互不误杀（definition vs symptoms）', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'Busy Brain 定义', gapId: 'definition', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const consumed = new Map<string, number>([[first.gapFingerprint!, 2]]);
    const second = gateSearchCall(
      'search_books',
      { query: 'Busy Brain 症状', gapId: 'symptoms', targetRefs: ['book:b1'] },
      ctx({ consumedGapFingerprints: consumed }),
    );
    expect(second.ok).toBe(true);
  });

  it('不带 gapId 的调用不受这道闸影响（老会话/降级兼容）', () => {
    // 刻意构造一个与「假如带了 gapId」会撞上的已消耗集合，验证不带 gapId 时完全绕开判定。
    const consumed = new Map<string, number>([['definition|search_books|book:b1', 5]]);
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', targetRefs: ['book:b1'] },
      ctx({ consumedGapFingerprints: consumed }),
    );
    expect(verdict.ok).toBe(true);
  });

  it('第 3 轮 + 与已试 query 实质相同 → 仍拒，且文案给出换措辞这条出路', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'Tesla stock closing price August 8 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const third = gateSearchCall(
      'search_books',
      { query: 'tesla stock closing price on august 8, 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx({
        consumedGapFingerprints: new Map([[first.gapFingerprint!, 2]]),
        consumedGapQueries: new Map([[first.gapFingerprint!, ['Tesla stock closing price August 8 2025']]]),
      }),
    );
    expect(third).toMatchObject({ ok: false, code: 'duplicate_evidence_gap' });
    if (third.ok) throw new Error('unexpected pass');
    expect(third.message).toContain('实质相同');
    expect(third.message).toContain('换一个明显不同的检索');
  });

  it('第 3 轮 + 实质换了措辞（加限定词）→ 放行', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'Tesla stock closing price August 8 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const third = gateSearchCall(
      'search_books',
      { query: 'Tesla stock closing price August 8 2025 historical data', gapId: 'close', targetRefs: ['book:b1'] },
      ctx({
        consumedGapFingerprints: new Map([[first.gapFingerprint!, 2]]),
        consumedGapQueries: new Map([[first.gapFingerprint!, ['Tesla stock closing price August 8 2025']]]),
      }),
    );
    expect(third.ok).toBe(true);
  });

  it('换措辞有绝对上限：第 4 轮即便实质不同也拒，文案不再许诺改写', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'Tesla stock closing price August 8 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const fourth = gateSearchCall(
      'search_books',
      { query: 'TSLA daily OHLC time series August 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx({
        consumedGapFingerprints: new Map([[first.gapFingerprint!, 3]]),
        consumedGapQueries: new Map([[first.gapFingerprint!, [
          'Tesla stock closing price August 8 2025',
          'Tesla stock closing price August 8 2025 historical data',
        ]]]),
      }),
    );
    expect(fourth).toMatchObject({ ok: false, code: 'duplicate_evidence_gap' });
    if (fourth.ok) throw new Error('unexpected pass');
    expect(fourth.message).toContain('换措辞重试的额度也已用完');
  });

  it('拿不到该 gap 的历史 query（老会话/未接线）→ 维持原来的无条件拒绝', () => {
    const first = gateSearchCall(
      'search_books',
      { query: 'Tesla stock closing price August 8 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const third = gateSearchCall(
      'search_books',
      { query: 'TSLA daily OHLC time series August 2025', gapId: 'close', targetRefs: ['book:b1'] },
      ctx({
        consumedGapFingerprints: new Map([[first.gapFingerprint!, 2]]),
        consumedGapQueries: new Map(),
      }),
    );
    expect(third).toMatchObject({ ok: false, code: 'duplicate_evidence_gap' });
  });

  it('中文换措辞同样放行（单字切分口径）', () => {
    const first = gateSearchCall(
      'search_books',
      { query: '忙碌大脑自测题目', gapId: 'test-items', targetRefs: ['book:b1'] },
      ctx(),
    );
    if (!first.ok) throw new Error('unexpected reject');
    const consumedGapQueries = new Map([[first.gapFingerprint!, ['忙碌大脑自测题目']]]);
    const consumedGapFingerprints = new Map([[first.gapFingerprint!, 2]]);
    // 只是把空格挪了个位置 → 实质相同，仍拒
    expect(gateSearchCall(
      'search_books',
      { query: '忙碌大脑 自测题目', gapId: 'test-items', targetRefs: ['book:b1'] },
      ctx({ consumedGapFingerprints, consumedGapQueries }),
    )).toMatchObject({ ok: false, code: 'duplicate_evidence_gap' });
    // 换了检索角度 → 放行
    expect(gateSearchCall(
      'search_books',
      { query: '忙碌大脑自测题目完整二十题清单', gapId: 'test-items', targetRefs: ['book:b1'] },
      ctx({ consumedGapFingerprints, consumedGapQueries }),
    ).ok).toBe(true);
  });

  it('coverage bootstrap 三连击（同 tool、无 gapId、各自不同 targetRefs）互不自撞', () => {
    const consumed = new Map<string, number>();
    for (const ref of ['book:b1', 'book:b2', 'chapter:b1:ch1']) {
      const c = ctx({
        contract: { resolvedScope: resolvedScope([ref]), sourceConstraint: { mode: 'none' } },
        searchableIds: ['b1', 'b2'],
        allowEmptyCoverageQuery: true,
        consumedGapFingerprints: consumed,
      });
      const verdict = gateSearchCall('search_books', { query: '', targetRefs: [ref] }, c);
      expect(verdict.ok).toBe(true);
    }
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

describe('gateSearchCall · evidence assessment（第 8 道闸，P0-3）', () => {
  const SUFFICIENT_ASSESSMENT = {
    answerDimensions: [{
      id: 'definition',
      label: '核心定义',
      necessity: 'required' as const,
      status: 'supported' as const,
      supportingAliases: ['src_1'],
    }],
    verdict: 'sufficient_complete' as const,
  };
  const INSUFFICIENT_ASSESSMENT = {
    answerDimensions: [{
      id: 'definition',
      label: '核心定义',
      necessity: 'required' as const,
      status: 'missing' as const,
      supportingAliases: [],
    }],
    verdict: 'insufficient' as const,
  };

  it('不携带 assessment → 照旧放行（向后兼容）', () => {
    const verdict = gateSearchCall('search_books', { query: 'q' }, ctx());
    expect(verdict.ok).toBe(true);
  });

  it('携带 insufficient assessment + 合法 gapId → 放行', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'definition', assessment: INSUFFICIENT_ASSESSMENT },
      ctx(),
    );
    expect(verdict.ok).toBe(true);
  });

  it('携带 insufficient assessment 但 gapId 缺失 → gap_not_open', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', assessment: INSUFFICIENT_ASSESSMENT },
      ctx(),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'gap_not_open' });
  });

  it('gapId 指向已 supported 的维度 → gap_not_open', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'definition', assessment: SUFFICIENT_ASSESSMENT },
      ctx({ knownAliasOrdinals: new Set([1]) }),
    );
    // 全部 required 已 supported，优先判 all_required_supported（而非单纯的 gap_not_open）
    expect(verdict).toMatchObject({ ok: false, code: 'all_required_supported' });
  });

  it('全部 required 维度已 supported，模型仍请求继续检索 → all_required_supported', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', assessment: SUFFICIENT_ASSESSMENT },
      ctx({ knownAliasOrdinals: new Set([1]) }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'all_required_supported' });
  });

  it('supportingAliases 引用未登记别名 → invalid_assessment_alias', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'definition', assessment: SUFFICIENT_ASSESSMENT },
      ctx({ knownAliasOrdinals: new Set() }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_assessment_alias' });
  });

  it('search_web 同样受 assessment 门禁约束', () => {
    const verdict = gateSearchCall(
      'search_web',
      { query: 'q', assessment: SUFFICIENT_ASSESSMENT },
      ctx({ knownAliasOrdinals: new Set([1]) }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'all_required_supported' });
  });

  it('assessment 形状不对 → 视为未携带，照旧放行', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', assessment: { garbage: true } },
      ctx(),
    );
    expect(verdict.ok).toBe(true);
  });
});

// ── #16：assessment/gapId 结构必填（turn ≥ 1）+ 防死锁一次性豁免 ──────────────

describe('gateSearchCall · assessment 结构必填（第 9 道闸，#16）', () => {
  const VALID_ASSESSMENT = {
    answerDimensions: [{
      id: 'd1',
      label: '核心定义',
      necessity: 'required' as const,
      status: 'missing' as const,
      supportingAliases: [] as string[],
    }],
    verdict: 'insufficient' as const,
  };

  it('①requireAssessment=true 且缺 assessment → assessment_required，文案含最小可照抄模板', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q' },
      ctx({ requireAssessment: true }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_required' });
    if (verdict.ok) throw new Error('unexpected pass');
    expect(verdict.message).toContain('assessment');
    expect(verdict.message).toContain('gapId');
    expect(verdict.message).toContain('"verdict":"insufficient"');
  });

  it('①requireAssessment=true 且带 assessment 但缺 gapId → assessment_required（二者任一缺失即拒）', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', assessment: VALID_ASSESSMENT },
      ctx({ requireAssessment: true }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_required' });
  });

  it('②带齐 assessment 与合法 gapId → 放行且正常校验 gapId（第 10 道闸语义不变）', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: VALID_ASSESSMENT },
      ctx({ requireAssessment: true }),
    );
    expect(verdict.ok).toBe(true);
  });

  it('②gapId 不指向 required+missing 维度时，即便结构齐全仍走既有语义闸（gap_not_open）', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'nonexistent', assessment: VALID_ASSESSMENT },
      ctx({ requireAssessment: true }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'gap_not_open' });
  });

  it('③首次违规（priorAssessmentViolation 缺省/false）→ 硬拒绝，不放行', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q' },
      ctx({ requireAssessment: true, priorAssessmentViolation: false }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_required' });
  });

  it('③本会话已发生过一次违规（priorAssessmentViolation=true）→ 放行执行，打 assessmentViolation 标记', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q' },
      ctx({ requireAssessment: true, priorAssessmentViolation: true }),
    );
    expect(verdict).toMatchObject({ ok: true, assessmentViolation: true });
  });

  it('③豁免放行时跳过第 10 道语义闸——即便 gapId 缺失也不再报 gap_not_open', () => {
    const verdict = gateSearchCall(
      'search_web',
      { query: 'q' },
      ctx({ requireAssessment: true, priorAssessmentViolation: true }),
    );
    expect(verdict).toMatchObject({ ok: true, assessmentViolation: true });
  });

  it('④requireAssessment=false（turn 0 豁免同款模式）→ 缺 assessment/gapId 仍照旧放行，不打标记', () => {
    const verdict = gateSearchCall('search_books', { query: 'q' }, ctx({ requireAssessment: false }));
    expect(verdict).toMatchObject({ ok: true });
    if (!verdict.ok) throw new Error('unexpected reject');
    expect(verdict.assessmentViolation).toBeUndefined();
  });

  it('④requireAssessment 缺省（未接线/老调用点）→ 等价于不强制，向后兼容', () => {
    const verdict = gateSearchCall('search_books', { query: 'q' }, ctx());
    expect(verdict.ok).toBe(true);
  });

  it('search_web 同样受结构必填约束', () => {
    const verdict = gateSearchCall(
      'search_web',
      { query: 'q' },
      ctx({ requireAssessment: true }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_required' });
  });
});

// ── #10：Turn 0 初始 assessment 状态校验（第 10 道闸）────────────────────────

describe('gateSearchCall · Turn 0 初始 assessment（第 10 道闸，#10）', () => {
  function initial(overrides: {
    status?: 'supported' | 'missing';
    supportingAliases?: string[];
    verdict?: 'sufficient_complete' | 'sufficient_partial' | 'insufficient';
  } = {}) {
    return {
      answerDimensions: [
        { id: 'd1', label: '核心定义', necessity: 'required', status: 'missing', supportingAliases: [] as string[] },
        {
          id: 'd2',
          label: '典型表现',
          necessity: 'required',
          status: overrides.status ?? 'missing',
          supportingAliases: overrides.supportingAliases ?? ([] as string[]),
        },
      ],
      verdict: overrides.verdict ?? 'insufficient',
    };
  }

  const turnZeroCtx = () => ctx({
    requireAssessment: true,
    initialAssessmentTurn: true,
    knownAliasOrdinals: new Set([1]),
  });

  it('全 missing / aliases 为空 / insufficient → 放行', () => {
    const verdict = gateSearchCall('search_books', { query: 'q', gapId: 'd1', assessment: initial() }, turnZeroCtx());
    expect(verdict.ok).toBe(true);
  });

  it('出现 status=supported 的维度 → invalid_initial_assessment', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: initial({ status: 'supported' }) },
      turnZeroCtx(),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_initial_assessment' });
    if (verdict.ok) throw new Error('unexpected pass');
    expect(verdict.message).toContain('d2');
  });

  it('supportingAliases 非空（即便别名真实登记过）→ invalid_initial_assessment', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: initial({ supportingAliases: ['src_1'] }) },
      turnZeroCtx(),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_initial_assessment' });
  });

  it('verdict 不是 insufficient → invalid_initial_assessment', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: initial({ verdict: 'sufficient_partial' }) },
      turnZeroCtx(),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_initial_assessment' });
  });

  it('gapId 未指向 required+missing 维度 → 仍报既有的 gap_not_open', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'nope', assessment: initial() },
      turnZeroCtx(),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'gap_not_open' });
  });

  it('search_web 同样受初始状态约束', () => {
    const verdict = gateSearchCall(
      'search_web',
      { query: 'q', gapId: 'd1', assessment: initial({ status: 'supported' }) },
      turnZeroCtx(),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'invalid_initial_assessment' });
  });

  it('非 Turn 0（initialAssessmentTurn 缺省）→ 已 supported 的维度照旧合法', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: initial({ status: 'supported', supportingAliases: ['src_1'] }) },
      ctx({ requireAssessment: true, knownAliasOrdinals: new Set([1]) }),
    );
    expect(verdict.ok).toBe(true);
  });
});

describe('gateSearchCall · Probe 清单结构冻结', () => {
  const entrance: EvidenceAssessment = {
    answerDimensions: [{
      id: 'd1', label: '核心定义', necessity: 'required', status: 'missing', supportingAliases: [],
    }],
    verdict: 'insufficient',
  };

  it('只更新 status 与 supportingAliases → 放行', () => {
    const assessment: EvidenceAssessment = {
      answerDimensions: [{
        ...entrance.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'],
      }],
      verdict: 'insufficient',
    };
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd2', assessment: {
        answerDimensions: [
          assessment.answerDimensions[0],
          { id: 'd2', label: '缺口', necessity: 'required', status: 'missing', supportingAliases: [] },
        ],
        verdict: 'insufficient',
      } },
      ctx({
        requireAssessment: true,
        knownAliasOrdinals: new Set([1]),
        entranceAssessment: {
          answerDimensions: [
            entrance.answerDimensions[0],
            { id: 'd2', label: '缺口', necessity: 'required', status: 'missing', supportingAliases: [] },
          ],
          verdict: 'insufficient',
        },
      }),
    );
    expect(verdict.ok).toBe(true);
  });

  it('重命名维度 → assessment_structure_changed', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: {
        answerDimensions: [{ ...entrance.answerDimensions[0], label: '被改写' }],
        verdict: 'insufficient',
      } },
      ctx({ requireAssessment: true, entranceAssessment: entrance }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_structure_changed' });
  });
});

describe('gateSearchCall · canonical ResearchProgress transition', () => {
  const definition: EvidenceAssessment = {
    answerDimensions: [
      { id: 'd1', label: '定义', necessity: 'required', status: 'missing', supportingAliases: [] },
      { id: 'd2', label: '机制', necessity: 'required', status: 'missing', supportingAliases: [] },
    ],
    verdict: 'insufficient',
  };

  it('生产严格模式下 canonical prior 缺失 → assessment_required，不接受 proposal 自报状态', () => {
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: definition },
      ctx({ requireAssessment: true, requireCanonicalProgress: true }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_required' });
  });

  it('prior 已 supported，proposal 回退或删除 alias → assessment_structure_changed', () => {
    const supported: EvidenceAssessment = {
      answerDimensions: [
        { ...definition.answerDimensions[0], status: 'supported', supportingAliases: ['src_1'] },
        definition.answerDimensions[1],
      ],
      verdict: 'insufficient',
    };
    const progress = progressFromEntrance(supported, 1);
    const verdict = gateSearchCall(
      'search_books',
      { query: 'q', gapId: 'd1', assessment: definition },
      ctx({
        requireAssessment: true,
        requireCanonicalProgress: true,
        entranceAssessment: definition,
        researchProgress: progress,
        knownAliasOrdinals: new Set([1]),
        turnIndex: 2,
      }),
    );
    expect(verdict).toMatchObject({ ok: false, code: 'assessment_structure_changed' });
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

// ── BEV-386 层 1：拒绝码分类（终结性 / 可修复）────────────────────────────

describe('isTerminalRejection（拒绝码性质分类）', () => {
  it.each<RejectionCode>(['source_exhausted', 'not_readable', 'all_required_supported'])(
    '%s → 终结性（该动作类任何变体都不可能成功）',
    code => expect(isTerminalRejection(code)).toBe(true),
  );

  it.each<RejectionCode>([
    'invalid_arguments',
    'scope_violation',
    'source_forbidden',
    'source_unavailable',
    'duplicate_query',
    'budget_exhausted',
    'concurrency_limit',
    'research_not_started',
    'timeout',
    'search_failed',
    'unknown_tool',
    'research_ended',
    'duplicate_url',
    'fetch_failed',
    'empty_content',
    'no_relevant_passage',
    'research_closure_only',
    'extraction_junk',
    'query_language_mismatch',
    'gap_not_open',
    'invalid_assessment_alias',
    'duplicate_evidence_gap',
    'assessment_required',
    'invalid_initial_assessment',
    'assessment_mismatch',
  ])('%s → 可修复（拒绝 + 反馈，模型重试有意义）', code => expect(isTerminalRejection(code)).toBe(false));
});

// ── BEV-386 层 1：动作空间坍缩同源判定 ─────────────────────────────────────

describe('allSourcesExhausted（坍缩检测 / availability 共用的同源判定）', () => {
  function bookOnlyContract(refs: string[]): Pick<TaskContract, 'resolvedScope' | 'sourceConstraint'> {
    return { resolvedScope: resolvedScope(refs), sourceConstraint: { mode: 'book_only' } };
  }

  it('book_only + 单书 scope 全部耗尽 → true', () => {
    expect(allSourcesExhausted(bookOnlyContract(['book:b1']), new Set(['book:b1']))).toBe(true);
  });

  it('book_only + 单书 scope 未耗尽 → false', () => {
    expect(allSourcesExhausted(bookOnlyContract(['book:b1']), new Set())).toBe(false);
  });

  it('book_only + 多书 scope 部分耗尽（一书全文一书检索）→ false，不误触发', () => {
    expect(allSourcesExhausted(bookOnlyContract(['book:b1', 'book:b2']), new Set(['book:b1']))).toBe(false);
  });

  it('book_only + 多书 scope 全部耗尽 → true', () => {
    expect(allSourcesExhausted(bookOnlyContract(['book:b1', 'book:b2']), new Set(['book:b1', 'book:b2']))).toBe(true);
  });

  it('sourceConstraint 非 book_only（即便来源已耗尽）→ false，search_web 仍可能有用', () => {
    const contract: Pick<TaskContract, 'resolvedScope' | 'sourceConstraint'> = {
      resolvedScope: resolvedScope(['book:b1']),
      sourceConstraint: { mode: 'none' },
    };
    expect(allSourcesExhausted(contract, new Set(['book:b1']))).toBe(false);
  });

  it('scope 未冻结（status=none）→ false，判不准不触发', () => {
    const contract: Pick<TaskContract, 'resolvedScope' | 'sourceConstraint'> = {
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'book_only' },
    };
    expect(allSourcesExhausted(contract, new Set())).toBe(false);
  });

  it('scope 含书籍之外的目标（如历史消息引用）→ false，不判定混合 scope', () => {
    const contract: Pick<TaskContract, 'resolvedScope' | 'sourceConstraint'> = {
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [
          { type: 'named_book', ref: 'book:b1', label: 'b1' },
          { type: 'prior_turn', ref: 'message:m1', label: 'm1' },
        ],
      },
      sourceConstraint: { mode: 'book_only' },
    };
    expect(allSourcesExhausted(contract, new Set(['book:b1']))).toBe(false);
  });
});
