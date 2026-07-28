/**
 * searchBooks.test.ts — 书内语义检索适配（BEV-363）+ 直读命中透传（BEV-377 P0-1）
 *
 * 只测薄适配层本身：searchSimilarChunks/searchAcrossBooks 走注入依赖桩，
 * 不碰真实 DB/向量检索。
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../aiChatTrace', () => ({ traceRetrieval: vi.fn() }));

import { searchBooks } from '../research/tools/searchBooks';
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
