/**
 * pipeline.trace.test.ts — P1-3b：onPipelineTrace 回调（retrieval_pipeline lineage）+
 * matchedBy/vectorRank/bm25Rank/bm25Score/rrfScore 透传 + 降级/异常/空结果也要产出事件。
 * 方案见 docs/agent-v2-retrieval-trace-issues-20260806.md §8.9 P1-3b。
 */
import { describe, it, expect, vi } from 'vitest';
import { searchAcrossBooksCore, searchSimilarChunksCore } from '../pipeline.js';
import type { ChunkRow, RetrievalCandidate, RetrievalPipelineTrace, RetrievalPorts } from '../ports.js';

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
    async loadAllChunksOfBook(bookId: string) {
      return [chunkRow(`${bookId}-p1`, bookId), chunkRow(`${bookId}-p2`, bookId)];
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

describe('searchSimilarChunksCore · onPipelineTrace（单书）', () => {
  it('双路命中：hits 携带 vectorRank/bm25Rank/bm25Score/rrfScore/matchedBy，pipeline trace 记录 rerankRank', async () => {
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ftsSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 2.5 }]);
    const ports = makePorts({ vectorSearch, ftsSearch, languages: { b1: 'zh' } });
    const onPipelineTrace = vi.fn();

    const hits = await searchSimilarChunksCore(ports, 'b1', '查询词', 5, { rerank: true, onPipelineTrace });

    expect(hits[0].vectorRank).toBe(0);
    expect(hits[0].bm25Rank).toBe(0);
    expect(hits[0].bm25Score).toBe(2.5);
    expect(hits[0].rrfScore).toBeGreaterThan(0);
    expect(hits[0].matchedBy).toEqual(['vector', 'bm25']);

    expect(onPipelineTrace).toHaveBeenCalledTimes(1);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.rerankRequested).toBe(true);
    expect(trace.rerankApplied).toBe(true);
    expect(trace.degraded).toBe(false);
    expect(trace.pool).toHaveLength(1);
    expect(trace.pool[0]).toMatchObject({ chunkId: 'p1', vectorRank: 0, bm25Rank: 0, rerankRank: 0, matchedBy: ['vector', 'bm25'] });
  });

  it('BM25 检索失败：degraded=true，degradedReason=bm25_failed，仍返回向量结果', async () => {
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ftsSearch = vi.fn(async () => { throw new Error('fts down'); });
    const ports = makePorts({ vectorSearch, ftsSearch, languages: { b1: 'zh' } });
    const onPipelineTrace = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchSimilarChunksCore(ports, 'b1', '查询词', 5, { onPipelineTrace });

    expect(hits).toHaveLength(1);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.degraded).toBe(true);
    expect(trace.degradedReason).toBe('bm25_failed');
    warn.mockRestore();
  });

  it('精排返回长度不匹配：degraded=true，degradedReason=rerank_degraded，融合序兜底返回', async () => {
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ports = makePorts({ vectorSearch, rerank: async () => [] });
    const onPipelineTrace = vi.fn();

    const hits = await searchSimilarChunksCore(ports, 'b1', '查询词', 5, { rerank: true, onPipelineTrace });

    expect(hits).toHaveLength(1);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.degraded).toBe(true);
    expect(trace.degradedReason).toBe('rerank_degraded');
    expect(trace.rerankApplied).toBe(false);
  });

  it('精排抛错：degraded=true，degradedReason=rerank_exception', async () => {
    const vectorSearch = vi.fn(async (): Promise<RetrievalCandidate[]> => [{ chunkId: 'p1', score: 0.9 }]);
    const ports = makePorts({ vectorSearch, rerank: async () => { throw new Error('rerank down'); } });
    const onPipelineTrace = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchSimilarChunksCore(ports, 'b1', '查询词', 5, { rerank: true, onPipelineTrace });

    expect(hits).toHaveLength(1);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.degraded).toBe(true);
    expect(trace.degradedReason).toBe('rerank_exception');
    warn.mockRestore();
  });

  it('embedQuery 抛错（顶层异常）：degraded=true，degradedReason 以 pipeline_exception 开头，返回空数组', async () => {
    const ports = makePorts({ embedQuery: async () => { throw new Error('无 siliconflow key'); } });
    const onPipelineTrace = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchSimilarChunksCore(ports, 'b1', '查询词', 5, { onPipelineTrace });

    expect(hits).toEqual([]);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.degraded).toBe(true);
    expect(trace.degradedReason).toContain('pipeline_exception');
    warn.mockRestore();
  });

  it('两路均空结果：trace 仍触发，degraded=false（真实零命中不是失败）', async () => {
    const ports = makePorts({ languages: { b1: 'zh' } });
    const onPipelineTrace = vi.fn();

    const hits = await searchSimilarChunksCore(ports, 'b1', '查询词', 5, { onPipelineTrace });

    expect(hits).toEqual([]);
    expect(onPipelineTrace).toHaveBeenCalledTimes(1);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.degraded).toBe(false);
    expect(trace.pool).toEqual([]);
    expect(trace.poolTotal).toBe(0);
  });

  it('短文档直读：directReadOnly=true，pool 里每条 matchedBy=[direct_read]', async () => {
    const ports = makePorts({ getBookIndexedChars: async () => 3000 });
    const onPipelineTrace = vi.fn();

    const hits = await searchSimilarChunksCore(ports, 'bShort', '查询词', 5, { onPipelineTrace });

    expect(hits.every((h) => h.directRead)).toBe(true);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.directReadOnly).toBe(true);
    expect(trace.pool.every((p) => p.matchedBy.length === 1 && p.matchedBy[0] === 'direct_read')).toBe(true);
  });
});

describe('searchAcrossBooksCore · onPipelineTrace（跨书）', () => {
  it('全部短书直读：directReadOnly=true', async () => {
    const ports = makePorts({ getBookIndexedChars: async () => 3000 });
    const onPipelineTrace = vi.fn();

    const hits = await searchAcrossBooksCore(ports, ['bA', 'bB'], '查询词', 5, { onPipelineTrace });

    expect(hits.every((h) => h.directRead)).toBe(true);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.directReadOnly).toBe(true);
  });

  it('长书混合召回 + 精排：lexicalQueries 按书分别记录，pool 含各书候选', async () => {
    const vectorSearch = vi.fn(async (bookId: string): Promise<RetrievalCandidate[]> => [{ chunkId: `v-${bookId}`, score: 0.8 }]);
    const ports = makePorts({
      vectorSearch,
      languages: { bEn: 'en', bZh: 'zh' },
      async loadChunksByIds(ids) {
        const m = new Map<string, ChunkRow>();
        for (const id of ids) {
          const bookId = id.startsWith('v-bEn') ? 'bEn' : 'bZh';
          m.set(id, chunkRow(id, bookId));
        }
        return m;
      },
    });
    const onPipelineTrace = vi.fn();

    await searchAcrossBooksCore(ports, ['bEn', 'bZh'], 'What is Busy Brain definition', 5, { rerank: true, onPipelineTrace });

    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.lexicalQueries).toHaveLength(2);
    expect(trace.lexicalQueries.find((l) => l.bookId === 'bEn')?.lexicalQuery).toBe('Busy Brain definition');
    expect(trace.lexicalQueries.find((l) => l.bookId === 'bZh')?.lexicalQuery).toBe('What is Busy Brain definition');
    expect(trace.pool.map((p) => p.chunkId)).toEqual(expect.arrayContaining(['v-bEn', 'v-bZh']));
  });

  it('embedQuery 抛错（跨书顶层异常）：degraded=true，仍返回短书直读结果', async () => {
    const ports = makePorts({
      embedQuery: async () => { throw new Error('无凭证'); },
      getBookIndexedChars: async (bookId: string) => (bookId === 'bShort' ? 3000 : 500_000),
    });
    const onPipelineTrace = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchAcrossBooksCore(ports, ['bShort', 'bLong'], '查询词', 5, { onPipelineTrace });

    expect(hits.some((h) => h.directRead)).toBe(true);
    const trace = onPipelineTrace.mock.calls[0][0] as RetrievalPipelineTrace;
    expect(trace.degraded).toBe(true);
    expect(trace.degradedReason).toContain('pipeline_exception');
    warn.mockRestore();
  });
});
