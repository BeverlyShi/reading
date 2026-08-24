/**
 * pipeline.lexicalQuery.test.ts — P1-2 接线：BM25 只吃派生后的 lexical query，
 * embedding 继续用自然 query；null 派生时跳过 BM25，只走向量召回。
 * 方案见 docs/agent-v2-retrieval-trace-issues-20260806.md §8.8。
 */
import { describe, it, expect, vi } from 'vitest';
import { searchAcrossBooksCore, searchSimilarChunksCore } from '../pipeline.js';
import type { ChunkRow, RetrievalCandidate, RetrievalPorts } from '../ports.js';

function chunkRow(id: string, bookId: string): ChunkRow {
  return {
    id,
    bookId,
    chapterChunkId: `cc-${id}`,
    text: `text-${id}`,
    contextText: null,
    charCount: 100,
    seq: 0,
    cfiStart: null,
    cfiEnd: null,
    structGroupId: null,
  };
}

/** 最小可用 RetrievalPorts：默认长书（不触发直读），语言/向量/BM25 由调用方覆盖。 */
function makePorts(overrides: Partial<RetrievalPorts> & { languages?: Record<string, string | null> } = {}): RetrievalPorts {
  const { languages = {}, ...rest } = overrides;
  return {
    async vectorSearch(): Promise<RetrievalCandidate[]> {
      return [];
    },
    async ftsSearch(): Promise<RetrievalCandidate[]> {
      return [];
    },
    async loadChunksByIds(ids) {
      const m = new Map<string, ChunkRow>();
      for (const id of ids) m.set(id, chunkRow(id, 'book-generic'));
      return m;
    },
    async loadAllChunksOfBook() {
      return [];
    },
    async getBookIndexedChars() {
      return 500_000; // 远超 DIRECT_READ_MAX_CHARS，不触发直读
    },
    async getBookLanguage(bookId: string) {
      return languages[bookId] ?? null;
    },
    async embedQuery() {
      return [1, 0, 0];
    },
    async rerank(_query, documents) {
      return documents.map(() => 1);
    },
    ...rest,
  };
}

describe('searchSimilarChunksCore · lexical query 接线（单书）', () => {
  it('英文书：ftsSearch 收到窄化后的 lexicalQuery，而非自然 query 原文', async () => {
    const ftsSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 1 }]);
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ports = makePorts({ languages: { bEn: 'en' }, ftsSearch, vectorSearch });

    const hits = await searchSimilarChunksCore(ports, 'bEn', 'What is Busy Brain definition', 5);

    expect(ftsSearch).toHaveBeenCalledWith('bEn', 'Busy Brain definition', expect.any(Number), undefined);
    expect(hits[0].lexicalQuery).toBe('Busy Brain definition');
    expect(hits[0].lexicalRulesApplied).toEqual(['nfkc', 'stopwords_en']);
    expect(hits[0].lexicalFallback).toBeUndefined();
  });

  it('中文书：ftsSearch 收到原文，不套英文规则', async () => {
    const ftsSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 1 }]);
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ports = makePorts({ languages: { bZh: 'zh' }, ftsSearch, vectorSearch });

    const hits = await searchSimilarChunksCore(ports, 'bZh', '大脑忙碌的定义是什么', 5);

    expect(ftsSearch).toHaveBeenCalledWith('bZh', '大脑忙碌的定义是什么', expect.any(Number), undefined);
    expect(hits[0].lexicalQuery).toBe('大脑忙碌的定义是什么');
    expect(hits[0].lexicalRulesApplied).toEqual([]);
  });

  it('英文书且全部 token 被滤空：跳过 ftsSearch，仍有向量结果，标记 lexicalFallback=vector_only', async () => {
    const ftsSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'should-not-be-called', score: 1 }]);
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ports = makePorts({ languages: { bEn: 'en' }, ftsSearch, vectorSearch });

    const hits = await searchSimilarChunksCore(ports, 'bEn', 'What is the of', 5);

    expect(ftsSearch).not.toHaveBeenCalled();
    expect(hits).toHaveLength(1);
    expect(hits[0].chunk.id).toBe('p1');
    expect(hits[0].lexicalQuery).toBeUndefined();
    expect(hits[0].lexicalFallback).toBe('vector_only');
  });
});

describe('searchAcrossBooksCore · lexical query 接线（跨书，按书语言各自派生）', () => {
  it('英文书与中文书各自使用正确的 lexical query，互不覆盖', async () => {
    const ftsCalls: Array<{ bookId: string; query: string }> = [];
    const ftsSearch = vi.fn(async (bookId: string, query: string): Promise<RetrievalCandidate[]> => {
      ftsCalls.push({ bookId, query });
      return [{ chunkId: `f-${bookId}`, score: 1 }];
    });
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => []);
    const ports = makePorts({
      languages: { bEn: 'en', bZh: 'zh' },
      ftsSearch,
      vectorSearch,
      async loadChunksByIds(ids) {
        const m = new Map<string, ChunkRow>();
        for (const id of ids) {
          const bookId = id.startsWith('f-bEn') ? 'bEn' : 'bZh';
          m.set(id, chunkRow(id, bookId));
        }
        return m;
      },
    });

    await searchAcrossBooksCore(ports, ['bEn', 'bZh'], 'What is Busy Brain definition', 5);

    const enCall = ftsCalls.find((c) => c.bookId === 'bEn');
    const zhCall = ftsCalls.find((c) => c.bookId === 'bZh');
    expect(enCall?.query).toBe('Busy Brain definition');
    expect(zhCall?.query).toBe('What is Busy Brain definition');
  });

  it('port 缓存：同一 bookId 在同次跨书检索内只查一次 getBookLanguage', async () => {
    const getBookLanguage = vi.fn(async (bookId: string) => (bookId === 'bDup' ? 'en' : null));
    const ports = makePorts({ getBookLanguage });

    // 同一 bookId 重复出现在入参数组内，模拟调用方未去重的边界场景。
    await searchAcrossBooksCore(ports, ['bDup', 'bDup'], 'What is this', 5);

    expect(getBookLanguage).toHaveBeenCalledTimes(1);
  });
});
