/**
 * searchBooks.test.ts — 书内语义检索适配（BEV-363）+ 直读命中透传（BEV-377 P0-1）
 *
 * 只测薄适配层本身：searchSimilarChunks/searchAcrossBooks 走注入依赖桩，
 * 不碰真实 DB/向量检索。
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../aiChatTrace', () => ({ traceRetrieval: vi.fn(), traceRetrievalPipeline: vi.fn() }));

import { searchBooks } from '../research/tools/searchBooks';
import { NOTE_MAX_CHARS_PER_CANDIDATE } from '../research/limits';
import type { SemanticSearchHit } from '../../semanticSearchService';
import type { SearchAction } from '../protocol';
import type { ParagraphChunk } from '../../../types/mindmap';

function chunk(id: string, overrides: Partial<ParagraphChunk> = {}): ParagraphChunk {
  return {
    id,
    bookId: 'b1',
    chapterChunkId: 'ch1',
    text: `原文-${id}`,
    charCount: 10,
    cfiStart: `epubcfi(/6/4!/${id})`,
    cfiEnd: null,
    seq: 0,
    contextText: null,
    structGroupId: null,
    ...overrides,
  };
}

function hit(id: string, overrides: Partial<SemanticSearchHit> = {}): SemanticSearchHit {
  return { chunk: chunk(id), score: 1, ...overrides };
}

function action(): SearchAction {
  return { actionId: 'a1', questionId: 'loop', source: 'book', query: 'q' };
}

describe('searchBooks · directRead 透传（BEV-377 P0-1）', () => {
  it('底层命中 directRead=true → NormalizedSearchResult.directRead 透传为 true', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1', { directRead: true })] },
    );
    expect(results).toHaveLength(1);
    expect(results[0].directRead).toBe(true);
    expect(results[0].sourceCoverage).toMatchObject({
      sourceRef: 'book:b1',
      coverage: 'complete',
      reason: 'full_text_loaded',
    });
  });

  it('底层命中非直读（缺省）→ NormalizedSearchResult 不带 directRead 字段', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1')] },
    );
    expect(results).toHaveLength(1);
    expect(results[0].directRead).toBeUndefined();
    expect('directRead' in results[0]).toBe(false);
  });
});

describe('searchBooks · contextNote 协议传递（P0-3B，BEV-368 §8.4）', () => {
  it('chunk.contextText 存在 → NormalizedSearchResult.book.contextNote 带出，截断到 NOTE_MAX_CHARS_PER_CANDIDATE', async () => {
    const longNote = 'A'.repeat(NOTE_MAX_CHARS_PER_CANDIDATE + 100);
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1', { chunk: chunk('c1', { contextText: longNote }) })] },
    );
    expect(results).toHaveLength(1);
    expect(results[0].book?.contextNote).toHaveLength(NOTE_MAX_CHARS_PER_CANDIDATE);
    expect(results[0].book?.contextNote).toBe(longNote.slice(0, NOTE_MAX_CHARS_PER_CANDIDATE));
  });

  it('chunk.contextText 为 null（未标注/存量书）→ contextNote 字段缺省', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1')] },
    );
    expect(results).toHaveLength(1);
    expect(results[0].book?.contextNote).toBeUndefined();
    expect('contextNote' in (results[0].book ?? {})).toBe(false);
  });
});

describe('searchBooks · coverage-aware scope', () => {
  it('chapter ref 把精确 chapterChunkIds 传到底层，普通 relevance 行为保持不变', async () => {
    const single = vi.fn(async () => [hit('c3', {
      chunk: chunk('c3', { chapterChunkId: 'chapter-db-3' }),
    })]);
    const results = await searchBooks(
      {
        action: {
          ...action(),
          targetRefs: ['chapter:b1:3.xhtml'],
        },
        searchableBookIds: ['b1'],
        bookTitles: new Map([['b1', 'Busy Brain Cure']]),
        evidenceGoal: 'relevance',
        resolvedTargetRefs: ['chapter:b1:3.xhtml'],
      },
      {
        searchSimilarChunks: single,
        getChapterChunkIds: async () => ['chapter-db-3'],
      },
    );
    expect(single).toHaveBeenCalledWith('b1', 'q', expect.any(Number), {
      rerank: true,
      chapterChunkIds: ['chapter-db-3'],
      onPipelineTrace: expect.any(Function),
    });
    expect(results).toHaveLength(1);
    expect(results[0].sourceCoverage?.sourceRef).toBe('chapter:b1:3.xhtml');
  });

  it('短/长来源混合时分别记录 complete / partial', async () => {
    const results = await searchBooks(
      {
        action: {
          ...action(),
          targetRefs: ['book:b1', 'book:b2'],
        },
        searchableBookIds: ['b1', 'b2'],
        bookTitles: new Map([['b1', '短文'], ['b2', '长文']]),
        evidenceGoal: 'relevance',
        resolvedTargetRefs: ['book:b1', 'book:b2'],
      },
      {
        searchAcrossBooks: async () => [
          hit('short', { directRead: true }),
          hit('long', { chunk: chunk('long', { bookId: 'b2' }) }),
        ],
      },
    );
    expect(results.map(result => result.sourceCoverage)).toEqual([
      { sourceRef: 'book:b1', coverage: 'complete', reason: 'full_text_loaded' },
      { sourceRef: 'book:b2', coverage: 'partial', reason: 'semantic_hits' },
    ]);
  });
});

describe('searchBooks · 结构邻接扩展（RAG 可引用邻接扩展 P0/P1）', () => {
  /** 邻接命中桩：锚点 chunkId → 邻接 hit 列表 */
  function neighbors(map: Record<string, SemanticSearchHit[]>) {
    return async (anchorChunkIds: string[]) => {
      const byAnchor = new Map<string, SemanticSearchHit[]>();
      for (const id of anchorChunkIds) if (map[id]) byAnchor.set(id, map[id]);
      return byAnchor;
    };
  }

  it('只扩展前 2 个锚点，邻居一律追加在全部锚点之后', async () => {
    const fetchNeighborChunks = vi.fn(neighbors({
      c1: [hit('n1')],
      c2: [hit('n2')],
      c3: [hit('n3')], // 第三个锚点不该被扩展
    }));
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => ['c1', 'c2', 'c3'].map(id => hit(id)), fetchNeighborChunks },
    );

    expect(fetchNeighborChunks).toHaveBeenCalledWith(['c1', 'c2']);
    expect(results.map(r => r.book?.chunkId)).toEqual(['c1', 'c2', 'c3', 'n1', 'n2']);
    expect(results.map(r => r.book?.origin)).toEqual([
      'search_anchor', 'search_anchor', 'search_anchor', 'structural_neighbor', 'structural_neighbor',
    ]);
  });

  it('邻接候选有 CFI 即 citable，带自己的 resultRef / 正文 / sourceCoverage', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      {
        searchSimilarChunks: async () => [hit('c1')],
        fetchNeighborChunks: neighbors({ c1: [hit('n1', { chapterTitle: '第二章' })] }),
      },
    );

    const neighbor = results[1];
    expect(neighbor.resultRef).toBe('res:book:b1:n1');
    expect(neighbor.citable).toBe(true);
    expect(neighbor.book?.text).toBe('原文-n1');
    expect(neighbor.book?.cfiStart).toBe('epubcfi(/6/4!/n1)');
    expect(neighbor.title).toBe('《活着》 · 第二章');
    expect(neighbor.sourceCoverage).toEqual({
      sourceRef: 'book:b1', coverage: 'partial', reason: 'semantic_hits',
    });
  });

  it('缺 CFI 的邻接块登记成 non-citable，不冒充可引用证据', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      {
        searchSimilarChunks: async () => [hit('c1')],
        fetchNeighborChunks: neighbors({ c1: [hit('n1', { chunk: chunk('n1', { cfiStart: null }) })] }),
      },
    );
    expect(results[1].citable).toBe(false);
  });

  it('邻居撞上锚点、两个锚点共享同一邻居：都只登记一次', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      {
        searchSimilarChunks: async () => [hit('c1'), hit('c2')],
        // c1 的后一块正是锚点 c2；两个锚点又共享中间块 shared
        fetchNeighborChunks: neighbors({ c1: [hit('c2'), hit('shared')], c2: [hit('shared')] }),
      },
    );
    expect(results.map(r => r.book?.chunkId)).toEqual(['c1', 'c2', 'shared']);
  });

  it('总候选数封顶 8：超出的邻居被丢弃，锚点一个不少', async () => {
    const anchors = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'];
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      {
        searchSimilarChunks: async () => anchors.map(id => hit(id)),
        fetchNeighborChunks: neighbors({
          c1: [hit('n1'), hit('n2'), hit('n3')],
          c2: [hit('n4')],
        }),
      },
    );
    expect(results).toHaveLength(8);
    expect(results.map(r => r.book?.chunkId)).toEqual([...anchors, 'n1', 'n2']);
  });

  it('directRead 命中（短书全文已交付）不做邻接扩展', async () => {
    const fetchNeighborChunks = vi.fn(neighbors({ c1: [hit('n1')] }));
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1', { directRead: true })], fetchNeighborChunks },
    );
    expect(fetchNeighborChunks).not.toHaveBeenCalled();
    expect(results).toHaveLength(1);
  });

  it('coverage 分支不走邻接扩展（骨架/整章读取自带完整结构）', async () => {
    const fetchNeighborChunks = vi.fn(neighbors({ c1: [hit('n1')] }));
    await searchBooks(
      {
        action: { ...action(), targetRefs: ['book:b1'] },
        searchableBookIds: ['b1'],
        bookTitles: new Map([['b1', '《活着》']]),
        evidenceGoal: 'coverage',
      },
      {
        searchCoverage: async () => ({ results: [], contextText: '目录结构' }),
        fetchNeighborChunks,
      },
    );
    expect(fetchNeighborChunks).not.toHaveBeenCalled();
  });

  it('邻接 snippet 走独立低档预算（400），锚点档位与扩展开关无关', async () => {
    const longText = '正'.repeat(3000);
    const hits = ['c1', 'c2'].map(id => hit(id, { chunk: chunk(id, { text: longText }) }));
    const withoutExpansion = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => hits, fetchNeighborChunks: async () => new Map() },
    );
    const withExpansion = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      {
        searchSimilarChunks: async () => hits,
        fetchNeighborChunks: neighbors({ c1: [hit('n1', { chunk: chunk('n1', { text: longText }) })] }),
      },
    );

    // 锚点摘录逐字节不变——邻居不得把真实命中挤到低预算档
    expect(withExpansion.slice(0, 2).map(r => r.snippet)).toEqual(withoutExpansion.map(r => r.snippet));
    expect(withoutExpansion.map(r => r.snippet.length)).toEqual([1400, 1000]);
    expect(withExpansion[2].snippet).toHaveLength(400);
  });

  it('邻接查询失败：静默降级为纯锚点结果，不打掉整条检索', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      {
        searchSimilarChunks: async () => [hit('c1')],
        fetchNeighborChunks: async () => { throw new Error('db down'); },
      },
    );
    expect(results.map(r => r.book?.chunkId)).toEqual(['c1']);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('searchBooks · coverageUnitRef（阶段 5 §3.7）', () => {
  it('命中带 chapterHref → book.coverageUnitRef 是该章的 chapterRef', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1', { chapterHref: 'text/ch01.xhtml', chapterTitle: '第一章' })] },
    );
    expect(results[0].book?.coverageUnitRef).toBe('chapter:b1:text/ch01.xhtml');
  });

  it('命中没有 chapterHref → 不设置 coverageUnitRef（不拿 chapterTitle 当主键）', async () => {
    const results = await searchBooks(
      { action: action(), searchableBookIds: ['b1'], bookTitles: new Map([['b1', '《活着》']]) },
      { searchSimilarChunks: async () => [hit('c1', { chapterTitle: '第一章' })] },
    );
    expect(results[0].book?.coverageUnitRef).toBeUndefined();
  });
});
