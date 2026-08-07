// BEV-378 A1 P4：runProductRetrievalEval（调用产品真实检索链路的评测入口）单测。
// 注入假 RetrievalPorts，覆盖：双路（向量+BM25）融合、精排输入确实是 contextText+text、
// FTS 零召回时的诊断字段。不改 tests/rag-eval-core.test.mjs（legacy 对照臂 runRetrievalEval
// 的用例保持不动）。
import { describe, it, expect, vi } from 'vitest';
import { normalizeSet, runProductRetrievalEval } from '../scripts/rag-eval-core.mjs';

function chunkRow(id, text, opts = {}) {
  return {
    id,
    bookId: opts.bookId ?? 'b1',
    chapterChunkId: 'cc1',
    text,
    contextText: opts.contextText ?? null,
    charCount: text.length,
    seq: opts.seq ?? 0,
    cfiStart: null,
    cfiEnd: null,
  };
}

function makeFakePorts({ vectorResults, ftsResults, chunkRows, rerank, embedQuery }) {
  const chunkMap = new Map(chunkRows.map((c) => [c.id, c]));
  return {
    async getBookIndexedChars() {
      return 500_000; // 远超 DIRECT_READ_MAX_CHARS，不触发短文档直读
    },
    async getBookLanguage() {
      return null; // P1-2：未知语言，deriveLexicalQuery 按非英文处理，原文原样透传给 ftsSearch
    },
    async vectorSearch(_bookId, _queryEmbedding, topK) {
      return vectorResults.slice(0, topK);
    },
    async ftsSearch(_bookId, _query, topK) {
      return ftsResults.slice(0, topK);
    },
    async loadChunksByIds(ids) {
      const m = new Map();
      for (const id of ids) if (chunkMap.has(id)) m.set(id, chunkMap.get(id));
      return m;
    },
    async loadAllChunksOfBook() {
      return chunkRows;
    },
    embedQuery: embedQuery ?? (async () => [1, 0, 0]),
    rerank: rerank ?? (async (_q, documents) => documents.map((_, i) => 1 - i * 0.01)),
  };
}

function makeSet(anchors) {
  return normalizeSet({
    questions: [
      { id: 'Q1', dimension: 'D1', operation: '事实定位', q: 'query text', anchors },
    ],
  });
}

describe('runProductRetrievalEval · 双路融合与诊断字段', () => {
  it('向量+BM25 各自命中不同锚点：perAnchor 记录 vecRank/ftsRank，且都能在 finalRank 里定位', async () => {
    const chunkRows = [
      chunkRow('v1', '这段包含 unique-vector-phrase 向量命中'),
      chunkRow('f1', '这段包含 unique-fts-phrase 关键词命中'),
    ];
    const ports = makeFakePorts({
      vectorResults: [{ chunkId: 'v1', score: 0.9 }],
      ftsResults: [{ chunkId: 'f1', score: 2.5 }],
      chunkRows,
    });
    const set = makeSet([
      { text: 'unique-vector-phrase', status: 'verified' },
      { text: 'unique-fts-phrase', status: 'verified' },
    ]);

    const results = await runProductRetrievalEval({
      set,
      bookIds: ['b1'],
      ports,
      config: { candidateN: 10, rerank: true },
    });

    expect(results).toHaveLength(1);
    const [vecAnchor, ftsAnchor] = results[0].perAnchor;
    expect(vecAnchor.vecRank).toBe(1);
    expect(vecAnchor.ftsRank).toBeNull(); // 不在 BM25 原始候选里
    expect(vecAnchor.finalRank).not.toBeNull();
    expect(ftsAnchor.ftsRank).toBe(1);
    expect(ftsAnchor.vecRank).toBeNull(); // 不在向量原始候选里
    expect(ftsAnchor.finalRank).not.toBeNull();
    expect(results[0].directRead).toBe(false);
    expect(results[0].ftsZeroRecall).toBe(false);
    expect(results[0].rerankUsed).toBe(true);
  });

  it('精排输入确实是 contextText + "\\n" + text（BEV-378 A1 此前评测漂掉的一处）', async () => {
    const chunkRows = [chunkRow('v1', '原文正文', { contextText: '第一章定位上下文' })];
    const capturedDocs = [];
    const ports = makeFakePorts({
      vectorResults: [{ chunkId: 'v1', score: 0.9 }],
      ftsResults: [],
      chunkRows,
      rerank: async (_q, documents) => {
        capturedDocs.push(...documents);
        return documents.map(() => 1);
      },
    });
    const set = makeSet([{ text: '原文正文', status: 'verified' }]);

    await runProductRetrievalEval({ set, bookIds: ['b1'], ports, config: { candidateN: 5, rerank: true } });

    expect(capturedDocs).toEqual(['第一章定位上下文\n原文正文']);
  });

  it('FTS 零召回：ftsZeroRecall 显式标记为 true，且不静默吞掉——仍能算出纯向量的 finalRank', async () => {
    const chunkRows = [chunkRow('v1', '唯一 anchor-phrase 命中段落')];
    const ports = makeFakePorts({
      vectorResults: [{ chunkId: 'v1', score: 0.9 }],
      ftsResults: [],
      chunkRows,
    });
    const set = makeSet([{ text: 'anchor-phrase', status: 'verified' }]);

    const results = await runProductRetrievalEval({ set, bookIds: ['b1'], ports, config: { candidateN: 5 } });

    expect(results[0].ftsZeroRecall).toBe(true);
    expect(results[0].perAnchor[0].finalRank).toBe(1);
    expect(results[0].perAnchor[0].ftsRank).toBeNull();
  });

  it('embedQuery 全程只调用一次（pipeline 内部复用同一个 embedding，不重复打代理）', async () => {
    const chunkRows = [chunkRow('v1', 'anchor-text 命中')];
    const embedQuery = vi.fn(async () => [1, 0, 0]);
    const ports = makeFakePorts({
      vectorResults: [{ chunkId: 'v1', score: 0.9 }],
      ftsResults: [],
      chunkRows,
      embedQuery,
    });
    const set = makeSet([{ text: 'anchor-text', status: 'verified' }]);

    await runProductRetrievalEval({ set, bookIds: ['b1'], ports, config: { candidateN: 5 } });

    expect(embedQuery).toHaveBeenCalledTimes(1);
  });

  it('短文档直读分流：directRead 显式标记为 true（否则召回数字失去意义）', async () => {
    const chunkRows = [chunkRow('v1', '全文直读命中 anchor-in-short-book')];
    const ports = {
      async getBookIndexedChars() { return 100; }, // 远低于 DIRECT_READ_MAX_CHARS
      async vectorSearch() { throw new Error('不应调用：短文档应跳过检索'); },
      async ftsSearch() { throw new Error('不应调用：短文档应跳过检索'); },
      async loadChunksByIds() { throw new Error('不应调用'); },
      async loadAllChunksOfBook() { return chunkRows; },
      async embedQuery() { throw new Error('不应调用：直读分流先于向量化'); },
      async rerank() { throw new Error('不应调用'); },
    };
    const set = makeSet([{ text: 'anchor-in-short-book', status: 'verified' }]);

    const results = await runProductRetrievalEval({ set, bookIds: ['b1'], ports, config: { candidateN: 5 } });

    expect(results[0].directRead).toBe(true);
    expect(results[0].ftsZeroRecall).toBeNull();
  });
});
