/**
 * semanticSearchService 单元测试（BEV-41）
 * 覆盖：按 Rust 返回顺序回填 chunk + 无 key 跳过 + 空结果 + 空 query + 缺失 chunk 丢弃
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const dbSelect = vi.fn();
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ select: (...args: unknown[]) => dbSelect(...args) }),
}));

const getSiliconflowKey = vi.fn();
const embedQuery = vi.fn();
vi.mock('../src/services/embeddingService', () => ({
  getSiliconflowKey: () => getSiliconflowKey(),
  embedQuery: (...args: unknown[]) => embedQuery(...args),
}));

import { searchSimilarChunks } from '../src/services/semanticSearchService';

// 模拟 paragraph_chunks 的 DB 行（snake_case）
function pcRow(id: string, text: string) {
  return {
    id, book_id: 'b1', chapter_chunk_id: 'cc',
    text, char_count: text.length, cfi_start: null, cfi_end: null, seq: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getSiliconflowKey.mockResolvedValue('sk-test');
  embedQuery.mockResolvedValue([0.1, 0.2, 0.3]);
});

describe('searchSimilarChunks', () => {
  it('按 Rust 返回的 score 顺序组装，不受 DB IN 行序影响', async () => {
    invoke.mockResolvedValue({
      results: [
        { chunkId: 'p2', score: 0.9 },
        { chunkId: 'p1', score: 0.5 },
      ],
      skipped: 0,
    });
    // DB 故意以相反顺序返回行
    dbSelect.mockResolvedValue([pcRow('p1', 'first'), pcRow('p2', 'second')]);

    const hits = await searchSimilarChunks('b1', '问题', 2);

    expect(invoke).toHaveBeenCalledWith('search_similar_chunks', {
      bookId: 'b1',
      queryEmbedding: [0.1, 0.2, 0.3],
      topK: 2,
    });
    expect(hits.map((h) => h.chunk.id)).toEqual(['p2', 'p1']);
    expect(hits.map((h) => h.score)).toEqual([0.9, 0.5]);
    expect(hits[0].chunk.text).toBe('second');
  });

  it('无 siliconflow key 时返回空，不调用 invoke', async () => {
    getSiliconflowKey.mockResolvedValue('');
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('空 query 直接返回空，不向量化', async () => {
    const hits = await searchSimilarChunks('b1', '   ', 5);
    expect(hits).toEqual([]);
    expect(getSiliconflowKey).not.toHaveBeenCalled();
    expect(embedQuery).not.toHaveBeenCalled();
  });

  it('检索无命中时返回空，不查 DB', async () => {
    invoke.mockResolvedValue({ results: [], skipped: 0 });
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits).toEqual([]);
    expect(dbSelect).not.toHaveBeenCalled();
  });

  it('DB 缺失的 chunk 被丢弃', async () => {
    invoke.mockResolvedValue({
      results: [
        { chunkId: 'p1', score: 0.8 },
        { chunkId: 'gone', score: 0.7 },
      ],
      skipped: 0,
    });
    dbSelect.mockResolvedValue([pcRow('p1', 'kept')]);
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits.map((h) => h.chunk.id)).toEqual(['p1']);
  });

  it('skipped>0 时仍正常返回命中', async () => {
    invoke.mockResolvedValue({ results: [{ chunkId: 'p1', score: 0.8 }], skipped: 2 });
    dbSelect.mockResolvedValue([pcRow('p1', 'kept')]);
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits).toHaveLength(1);
  });
});
