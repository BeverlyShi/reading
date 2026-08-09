/**
 * coveragePolicy.test.ts — Coverage Policy Gate（方案 §3.7 / §五-阶段5）
 *
 * 守四件事：
 *  1. required unit 的确定性定义（四类 scope 各一条）；
 *  2. 单元状态派生与政策裁决（骨架=触达但非正文，unread 一票否决）；
 *  3. Semantic Gate 候选的 `gap × coverageUnitRef` 分层与确定性批次；
 *  4. 复合判定的四象限路由（语义足/不足 × 覆盖足/不足）。
 *
 * 全部是纯函数，不碰数据库与模型（§6.2 工程验收第一条）。
 */
import { describe, it, expect } from 'vitest';
import type { TocItem } from '@/types/book';
import {
  COVERAGE_FLAT_TOC_BUCKETS,
  coverageCandidateBatches,
  coveragePolicyPassed,
  coverageSnapshotOf,
  deriveCoverageUnits,
  nextCoverageUnits,
} from '../research/coveragePolicy';
import type { BookStructure } from '../research/tools/coverageBooks';
import type { EvidenceCandidate } from '../research/evidenceRevision';
import {
  EMPTY_NO_REVISION_STREAKS,
  closeFromLatestAssessment,
  routeAfterAssessment,
  type PolicyAssessment,
  type ResearchLoopSnapshot,
} from '../research/researchAgentPolicy';
import { AGENT_V2_SCHEMA_VERSION, chapterRef, type TaskContract } from '../protocol';

const BOOK = 'b1';

function toc(label: string, href: string, subitems: TocItem[] = []): TocItem {
  return { id: href, label, href, subitems };
}

function structure(opts: {
  toc: TocItem[];
  chapters: Array<{ href: string; title: string }>;
}): BookStructure {
  return {
    bookId: BOOK,
    title: '《活着》',
    toc: opts.toc,
    chapters: opts.chapters.map((chapter, index) => ({
      id: `cc-${index}`,
      href: chapter.href,
      title: chapter.title,
      charCount: 5_000,
      order: index,
    })),
  };
}

function contract(targets: Array<{ type: 'named_book' | 'chapter'; ref: string }>): TaskContract {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    resolvedQuestion: '这本书讲了什么？',
    resolvedScope: {
      status: 'resolved',
      confidence: 'high',
      targets: targets.map(target => ({ ...target, label: target.ref })),
    },
    sourceConstraint: { mode: 'book_only' },
    answerRequirements: [],
    evidenceGoal: 'coverage',
  };
}

function candidate(alias: string, opts: Partial<EvidenceCandidate> = {}): EvidenceCandidate {
  return {
    alias,
    sourceType: 'book',
    excerpt: `摘录-${alias}`,
    sourceRef: `book:${BOOK}`,
    producer: 'search_books',
    contentKind: 'body',
    ...opts,
  };
}

describe('required unit 的确定性定义（§3.7）', () => {
  it('章节列表（section 展开后的形态）：逐章一个单元', async () => {
    const refs = ['4.xhtml', '5.xhtml', '6.xhtml'].map(href => chapterRef(BOOK, href));
    const units = await deriveCoverageUnits(
      contract(refs.map(ref => ({ type: 'chapter' as const, ref }))),
      { loadStructure: async () => null },
    );
    expect(units.map(unit => unit.ref)).toEqual(refs);
    expect(units.map(unit => unit.memberRefs)).toEqual(refs.map(ref => [ref]));
  });

  it('全书 + 层级目录：每个 top-level part/section 一个单元，成员是其子树里的正文章节', async () => {
    const units = await deriveCoverageUnits(contract([{ type: 'named_book', ref: `book:${BOOK}` }]), {
      loadStructure: async () => structure({
        toc: [
          toc('目录', 'toc.xhtml'),
          toc('SECTION ONE', 'p1.xhtml', [toc('1 起', 'c1.xhtml'), toc('2 承', 'c2.xhtml')]),
          toc('SECTION TWO', 'p2.xhtml', [toc('3 转', 'c3.xhtml')]),
        ],
        chapters: [
          { href: 'toc.xhtml', title: '目录' },
          { href: 'c1.xhtml', title: '1 起' },
          { href: 'c2.xhtml', title: '2 承' },
          { href: 'c3.xhtml', title: '3 转' },
        ],
      }),
    });
    // 「目录」是非正文章节（NON_CONTENT_PATTERN），不成单元。
    expect(units.map(unit => unit.label)).toEqual(['SECTION ONE', 'SECTION TWO']);
    expect(units[0].memberRefs).toEqual([chapterRef(BOOK, 'c1.xhtml'), chapterRef(BOOK, 'c2.xhtml')]);
    expect(units[1].memberRefs).toEqual([chapterRef(BOOK, 'c3.xhtml')]);
  });

  it('全书 + 扁平目录：正文章节按序稳定分桶，桶数封顶且重复展开恒等', async () => {
    const chapters = Array.from({ length: 13 }, (_, index) => ({
      href: `c${index}.xhtml`,
      title: `第${index + 1}章 主题`,
    }));
    const deps = {
      loadStructure: async () => structure({ toc: chapters.map(c => toc(c.title, c.href)), chapters }),
    };
    const units = await deriveCoverageUnits(contract([{ type: 'named_book', ref: `book:${BOOK}` }]), deps);
    // 桶大小取 ceil(章节数 / 桶数)，故桶数是「至多 N」而不是恒等 N（13 章 → 3 章一桶 → 5 桶）。
    expect(units.length).toBeLessThanOrEqual(COVERAGE_FLAT_TOC_BUCKETS);
    expect(units.map(unit => unit.memberRefs.length)).toEqual([3, 3, 3, 3, 1]);
    expect(units.flatMap(unit => unit.memberRefs)).toHaveLength(13);
    expect(await deriveCoverageUnits(contract([{ type: 'named_book', ref: `book:${BOOK}` }]), deps))
      .toEqual(units);
  });

  it('结构读不出来（书已删除 / DB 不可用）：退化成整书一个单元，不静默丢掉这本书', async () => {
    const units = await deriveCoverageUnits(contract([{ type: 'named_book', ref: `book:${BOOK}` }]), {
      loadStructure: async () => { throw new Error('db down'); },
    });
    expect(units).toEqual([{
      ref: `book:${BOOK}`,
      label: `book:${BOOK}`,
      memberRefs: [],
      bookRef: `book:${BOOK}`,
    }]);
  });

  it('relevance 任务没有 required unit：Coverage Policy 完全不参与判定', async () => {
    const relevance: TaskContract = { ...contract([{ type: 'named_book', ref: `book:${BOOK}` }]), evidenceGoal: 'relevance' };
    expect(await deriveCoverageUnits(relevance, { loadStructure: async () => null })).toEqual([]);
  });
});

describe('CoverageSnapshot：单元状态与政策裁决', () => {
  const refs = ['c1.xhtml', 'c2.xhtml'].map(href => chapterRef(BOOK, href));
  const units = [{ ref: refs[0], label: 'PART', memberRefs: refs, bookRef: `book:${BOOK}` }];

  it('无候选 → unread；政策不通过', () => {
    const snapshot = coverageSnapshotOf(units, []);
    expect(snapshot).toEqual({ requiredUnits: [{ ref: refs[0], status: 'unread' }] });
    expect(coveragePolicyPassed(snapshot)).toBe(false);
  });

  it('只有骨架条目 → partial（已触达，但不是正文证据）；政策通过', () => {
    const snapshot = coverageSnapshotOf(units, [
      candidate('src_1', { coverageUnitRef: refs[0], contentKind: 'skeleton' }),
      candidate('src_2', { coverageUnitRef: refs[1], contentKind: 'skeleton' }),
    ]);
    expect(snapshot.requiredUnits[0].status).toBe('partial');
    expect(coveragePolicyPassed(snapshot)).toBe(true);
  });

  it('每个成员章节都有正文候选 → complete', () => {
    const snapshot = coverageSnapshotOf(units, [
      candidate('src_1', { coverageUnitRef: refs[0] }),
      candidate('src_2', { coverageUnitRef: refs[1] }),
    ]);
    expect(snapshot.requiredUnits[0].status).toBe('complete');
  });

  it('部分成员有正文 → 仍是 partial（不四舍五入成 complete）', () => {
    const snapshot = coverageSnapshotOf(units, [candidate('src_1', { coverageUnitRef: refs[0] })]);
    expect(snapshot.requiredUnits[0].status).toBe('partial');
  });

  it('unread 单元优先成为下一批取证目标，partial 次之', () => {
    const twoUnits = [
      { ref: refs[0], label: 'A', memberRefs: [refs[0]], bookRef: `book:${BOOK}` },
      { ref: refs[1], label: 'B', memberRefs: [refs[1]], bookRef: `book:${BOOK}` },
    ];
    const snapshot = coverageSnapshotOf(twoUnits, [
      candidate('src_1', { coverageUnitRef: refs[0], contentKind: 'skeleton' }),
    ]);
    expect(nextCoverageUnits(twoUnits, snapshot, 2).map(unit => unit.ref)).toEqual([refs[1], refs[0]]);
    expect(nextCoverageUnits(twoUnits, snapshot, 1).map(unit => unit.ref)).toEqual([refs[1]]);
  });
});

describe('Semantic Gate 候选分层与确定性批次（§3.7 五条规则）', () => {
  const unitA = chapterRef(BOOK, 'c1.xhtml');
  const unitB = chapterRef(BOOK, 'c2.xhtml');

  it('骨架占位不作为语义证据：全是骨架时一个批次都产生不了', () => {
    const batches = coverageCandidateBatches({
      candidates: [
        candidate('src_1', { coverageUnitRef: unitA, contentKind: 'skeleton' }),
        candidate('src_2', { coverageUnitRef: unitB, contentKind: 'skeleton' }),
      ],
      newAliases: ['src_1', 'src_2'],
      pinnedAliases: [],
      maxPerBatch: 18,
    });
    expect(batches).toEqual([]);
  });

  it('每个 unit 每批至多一个内容型候选，同 unit 的第二条落到下一批', () => {
    const batches = coverageCandidateBatches({
      candidates: [
        candidate('src_1', { coverageUnitRef: unitA }),
        candidate('src_2', { coverageUnitRef: unitA }),
        candidate('src_3', { coverageUnitRef: unitB }),
      ],
      newAliases: [],
      pinnedAliases: [],
      maxPerBatch: 18,
    });
    expect(batches.map(batch => batch.candidates.map(c => c.alias))).toEqual([
      ['src_1', 'src_3'],
      ['src_2'],
    ]);
    expect(batches.map(batch => batch.batchId)).toEqual(['b0', 'b1']);
  });

  it('已 supported gap 的 canonical alias 每批都在，且本 revision 新证据排在同 unit 的旧证据之前', () => {
    const batches = coverageCandidateBatches({
      candidates: [
        candidate('src_1'),
        candidate('src_2', { coverageUnitRef: unitA }),
        candidate('src_3', { coverageUnitRef: unitA }),
      ],
      newAliases: ['src_3'],
      pinnedAliases: ['src_1'],
      maxPerBatch: 2,
    });
    expect(batches.map(batch => batch.candidates.map(c => c.alias))).toEqual([
      ['src_1', 'src_3'],
      ['src_1', 'src_2'],
    ]);
  });

  it('超上限时按确定性批次切分：批次划分与 batchId 只由事实决定，重复调用逐字相同', () => {
    const input = {
      candidates: Array.from({ length: 5 }, (_, index) =>
        candidate(`src_${index + 1}`, { coverageUnitRef: chapterRef(BOOK, `c${index}.xhtml`) })),
      newAliases: [],
      pinnedAliases: [],
      maxPerBatch: 2,
    };
    const first = coverageCandidateBatches(input);
    expect(first.map(batch => batch.candidates.map(c => c.alias))).toEqual([
      ['src_1', 'src_2'],
      ['src_3', 'src_4'],
      ['src_5'],
    ]);
    expect(coverageCandidateBatches(input)).toEqual(first);
  });
});

describe('复合判定的四象限（§3.7）', () => {
  const assessment = (verdict: 'sufficient' | 'insufficient'): PolicyAssessment => ({
    evidenceRevisionId: 'rev_1',
    verdict,
    nextAcquisitions: verdict === 'insufficient'
      ? [{ kind: 'search', gapId: 'd1', query: 'q', queryLanguage: 'zh' }]
      : [],
    openRequiredGapIds: verdict === 'insufficient' ? ['d1'] : [],
  });

  function snapshot(coverage?: { policyPassed: boolean; pendingUnitRefs: string[] }): ResearchLoopSnapshot {
    return {
      guard: { kind: 'continue' },
      allSourcesExhausted: false,
      hasCitableEvidence: true,
      latestRevisionId: 'rev_1',
      streaks: { ...EMPTY_NO_REVISION_STREAKS },
      resolverRedirectsUsed: 0,
      consumedActionKeys: [],
      ...(coverage ? { coverage } : {}),
    };
  }

  it('语义足 × 覆盖足 → PACKAGE_COMPLETE', () => {
    const route = routeAfterAssessment(
      assessment('sufficient'),
      snapshot({ policyPassed: true, pendingUnitRefs: [] }),
    );
    expect(route).toMatchObject({ type: 'package', exit: { state: 'PACKAGE_COMPLETE' } });
  });

  it('语义足 × 覆盖未完 → 继续覆盖（不是 complete）', () => {
    const route = routeAfterAssessment(
      assessment('sufficient'),
      snapshot({ policyPassed: false, pendingUnitRefs: ['chapter:b1:c9.xhtml'] }),
    );
    expect(route).toEqual({
      type: 'coverage_traversal',
      next: 'ACQUIRE_EVIDENCE',
      unitRefs: ['chapter:b1:c9.xhtml'],
    });
  });

  it('语义不足 × 覆盖足 → 按 relevance 同款 gap 意图继续取证', () => {
    const route = routeAfterAssessment(
      assessment('insufficient'),
      snapshot({ policyPassed: true, pendingUnitRefs: [] }),
    );
    expect(route).toMatchObject({ type: 'next_acquisition' });
  });

  it('语义不足 × 覆盖未完 → 仍先走 gap 意图（覆盖驱动是 Runtime 映射不出时的兜底）', () => {
    const route = routeAfterAssessment(
      assessment('insufficient'),
      snapshot({ policyPassed: false, pendingUnitRefs: ['chapter:b1:c9.xhtml'] }),
    );
    expect(route).toMatchObject({ type: 'next_acquisition' });
  });

  it('guard 收口时：覆盖未完的 coverage 会话即便语义充分也只能 partial', () => {
    const exit = closeFromLatestAssessment(
      { ...snapshot({ policyPassed: false, pendingUnitRefs: ['chapter:b1:c9.xhtml'] }), latestAssessment: assessment('sufficient') },
      { kind: 'budget_exhausted', dimension: 'search_calls' },
      'guard_limit',
    );
    expect(exit).toMatchObject({ state: 'PACKAGE_PARTIAL', trigger: 'guard_limit' });
  });

  it('relevance 会话没有 coverage 事实：判足即 complete，路由与阶段 4 逐字相同', () => {
    expect(routeAfterAssessment(assessment('sufficient'), snapshot()))
      .toMatchObject({ type: 'package', exit: { state: 'PACKAGE_COMPLETE' } });
    expect(closeFromLatestAssessment(
      { ...snapshot(), latestAssessment: assessment('sufficient') },
      { kind: 'budget_exhausted', dimension: 'search_calls' },
      'guard_limit',
    )).toMatchObject({ state: 'PACKAGE_COMPLETE' });
  });
});
