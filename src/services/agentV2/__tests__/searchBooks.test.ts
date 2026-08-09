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
