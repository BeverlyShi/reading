/**
 * pipeline.degraded.test.ts — 精排降级兜底排序（orderForDegradedFallback）。
 *
 * 回归来源是一次真实事故：融合序（RRF）在双路结构下把向量第一名压到第 7，把标准答案所在的
 * chunk 压到第 13。降级路径此前直接 `hits.slice(0, topK)` 返回融合序（日志却写着「降级回纯
 * cosine」），topK=6 时标准答案整条丢失，返回的恰好是精排判定第 14~23 名的那一批。
 *
 * 下面 realTracePoolRanks 的名次全部取自那次 trace 的 retrieval_pipeline.pool 实录。
 */
import { describe, it, expect, vi } from 'vitest';
import { orderForDegradedFallback, searchAcrossBooksCore, searchSimilarChunksCore } from '../pipeline.js';
import type { ChunkRow, RetrievalCandidate, RetrievalHit, RetrievalPorts } from '../ports.js';

function chunkRow(id: string): ChunkRow {
  return {
    id,
    bookId: 'book-1',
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

function hit(id: string, vectorRank?: number, bm25Rank?: number, score?: number): RetrievalHit {
  return {
    chunk: chunkRow(id),
    score: score ?? (vectorRank === undefined ? 0 : 1 - vectorRank / 100),
    ...(vectorRank === undefined ? {} : { vectorRank }),
    ...(bm25Rank === undefined ? {} : { bm25Rank }),
  };
}

/** 真实 trace 的融合池（按 fusedRank 升序），`_001_001` 是向量第 1、`_006_008` 是标准答案。 */
function realTracePool(): RetrievalHit[] {
  return [
    hit('fused0', 12, 5),
    hit('fused1', 20, 3),
    hit('fused2', 24, 1),
    hit('fused3', 9, 15),
    hit('fused4', 16, 11),
    hit('fused5', 13, 17),
    hit('_001_001', 0, undefined), // 向量第 1，融合第 7
    hit('bm25only', undefined, 0), // BM25 第 1，向量未召回
    hit('v1', 1, undefined),
    hit('v2', 2, undefined),
    hit('_003_011', 3, undefined),
    hit('_006_008', 4, undefined), // B01 标准答案所在 chunk，融合第 13
  ];
}

describe('orderForDegradedFallback', () => {
  it('把向量名次排到前面——真实事故里丢失的标准答案重新进入 topK', () => {
    const ordered = orderForDegradedFallback(realTracePool(), 6);
    const top6 = ordered.slice(0, 6).map((h) => h.chunk.id);

    // 改动前：融合序前 6 名是 fused0..fused5，标准答案与向量第 1 都在外面。
    expect(top6).toContain('_006_008');
    expect(top6).toContain('_001_001');
    expect(top6[0]).toBe('_001_001');
  });

  it('给纯 BM25 命中留末位席位，词法通道不会整条消失', () => {
    const ordered = orderForDegradedFallback(realTracePool(), 6);
    const top6 = ordered.slice(0, 6).map((h) => h.chunk.id);

    expect(top6).toContain('bm25only');
    // 5 个向量席位 + 1 个 BM25 席位：BM25-only 落在末位，不挤占向量前排。
    expect(top6.indexOf('bm25only')).toBe(5);
  });

  it('topK=1 时优先向量最优候选，不让 BM25 独占唯一席位', () => {
    const pool = [hit('bm25', undefined, 0), hit('vector', 0)];

    expect(orderForDegradedFallback(pool, 1)[0].chunk.id).toBe('vector');
  });

  it('BM25 保留席选真正的 BM25 最优项，即使它同时是 vector hit', () => {
    const pool = [
      hit('vector-best', 0, undefined),
      hit('both-bm25-best', 1, 0),
      hit('bm25-only-worse', undefined, 1),
    ];

    expect(orderForDegradedFallback(pool, 2).slice(0, 2).map(h => h.chunk.id))
      .toEqual(['vector-best', 'both-bm25-best']);
  });

  it('跨书模式用全局 cosine score，不直接比较每本书都从 0 开始的 vectorRank', () => {
    const pool = [
      hit('book-a-r0', 0, undefined, 0.4),
      hit('book-b-r0', 0, undefined, 0.9),
      hit('book-b-r1', 1, undefined, 0.8),
    ];

    expect(orderForDegradedFallback(pool, 2, 'cross').slice(0, 2).map(h => h.chunk.id))
      .toEqual(['book-b-r0', 'book-b-r1']);
  });

  it('只重排不丢弃：返回的候选集合与传入完全一致', () => {
    const pool = realTracePool();
    const ordered = orderForDegradedFallback(pool, 6);

    expect(ordered).toHaveLength(pool.length);
    expect(new Set(ordered.map((h) => h.chunk.id))).toEqual(new Set(pool.map((h) => h.chunk.id)));
  });

  it('没有纯 BM25 候选时，空出的席位由融合序补齐，不留空位', () => {
    const pool = [hit('a', 5, 2), hit('b', 0, 9), hit('c', 1, undefined)];
    const ordered = orderForDegradedFallback(pool, 6);

    expect(ordered.map((h) => h.chunk.id)).toEqual(['b', 'c', 'a']);
  });

  it('候选不足 2 条或 topK 非正时原样返回', () => {
    const single = [hit('only', 3)];
    expect(orderForDegradedFallback(single, 6)).toBe(single);

    const pool = realTracePool();
    expect(orderForDegradedFallback(pool, 0)).toBe(pool);
  });
});

function makePorts(options: {
  vectors: Record<string, RetrievalCandidate[]>;
  bm25?: Record<string, RetrievalCandidate[]>;
  rerank: RetrievalPorts['rerank'];
}): RetrievalPorts {
  return {
    async vectorSearch(bookId) { return options.vectors[bookId] ?? []; },
    async ftsSearch(bookId) { return options.bm25?.[bookId] ?? []; },
    async loadChunksByIds(ids) {
      return new Map(ids.map(id => {
        const bookId = id.startsWith('b-') ? 'book-b' : 'book-a';
        return [id, { ...chunkRow(id), bookId }];
      }));
    },
    async loadAllChunksOfBook() { return []; },
    async getBookIndexedChars() { return 500_000; },
    async getBookLanguage() { return 'zh'; },
    async embedQuery() { return [1, 0, 0]; },
    rerank: options.rerank,
  };
}

describe('pipeline 精排降级实际路径', () => {
  it.each([
    ['empty', async () => []],
    ['exception', async () => { throw new Error('reranker down'); }],
  ])('单书 reranker %s 时走向量优先 + BM25 保留席', async (_kind, rerank) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ports = makePorts({
      vectors: { 'book-a': [{ chunkId: 'a-vector', score: 0.95 }, { chunkId: 'a-both', score: 0.8 }] },
      bm25: { 'book-a': [{ chunkId: 'a-both', score: 3 }, { chunkId: 'a-bm25-only', score: 2 }] },
      rerank,
    });

    const result = await searchSimilarChunksCore(ports, 'book-a', '查询', 2, { rerank: true });

    expect(result.map(h => h.chunk.id)).toEqual(['a-vector', 'a-both']);
    warn.mockRestore();
  });

  it.each([
    ['empty', async () => []],
    ['exception', async () => { throw new Error('reranker down'); }],
  ])('跨书 reranker %s 时按全局 cosine 排序', async (_kind, rerank) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ports = makePorts({
      vectors: {
        'book-a': [{ chunkId: 'a-r0', score: 0.4 }, { chunkId: 'a-r1', score: 0.3 }],
        'book-b': [{ chunkId: 'b-r0', score: 0.9 }, { chunkId: 'b-r1', score: 0.8 }],
      },
      rerank,
    });

    const result = await searchAcrossBooksCore(ports, ['book-a', 'book-b'], '查询', 2, { rerank: true });

    expect(result.slice(0, 2).map(h => h.chunk.id)).toEqual(['b-r0', 'b-r1']);
    warn.mockRestore();
  });
});
