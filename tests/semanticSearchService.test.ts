// @vitest-environment node
/**
 * semanticSearchService 单元测试（BEV-41 + BEV-377 第二步）
 * 覆盖：按融合序回填 chunk + 无 key 跳过（非短文档）+ 空结果 + 空 query + 缺失 chunk 丢弃 +
 *      混合召回（向量 + BM25 并行调用，用 HYBRID_CAND_K 取候选）
 *
 * 短文档直读 / rrfMerge 纯函数的专项覆盖见 src/services/__tests__/semanticSearchService.test.ts。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn();
vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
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

/** BEV-377 第二步：书够大（超过直读阈值），走正常检索通路而非全文直读 */
const LARGE_BOOK_CHARS = 50_000;

// 模拟 paragraph_chunks 的 DB 行（snake_case）
function pcRow(id: string, text: string) {
  return {
    id, book_id: 'b1', chapter_chunk_id: 'cc',
    text, char_count: text.length, cfi_start: null, cfi_end: null, seq: 0,
  };
}

/** 按 SQL 内容路由 dbSelect：字数统计 query 走 total，其余（回填 chunk）走给定行。 */
function routeDbSelect(rowsForFetch: ReturnType<typeof pcRow>[]) {
  dbSelect.mockImplementation(async (sql: string) => {
    if (sql.includes('SUM(char_count)')) return [{ total: LARGE_BOOK_CHARS }];
    if (sql.includes('SELECT language FROM books')) return []; // P1-2：未知语言，走非英文原样规则
    return rowsForFetch;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getSiliconflowKey.mockResolvedValue('sk-test');
  embedQuery.mockResolvedValue([0.1, 0.2, 0.3]);
  // 默认视为「够大」的书，避免误落入直读分流；各用例按需覆盖回填行
  routeDbSelect([]);
});

describe('searchSimilarChunks', () => {
  it('按融合序组装 chunk，不受 DB IN 行序影响（BM25 无命中，纯向量排序）', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') {
        return {
          results: [
            { chunkId: 'p2', score: 0.9 },
            { chunkId: 'p1', score: 0.5 },
          ],
          skipped: 0,
        };
      }
      if (cmd === 'search_chunks_fts') return { results: [] };
      throw new Error(`unexpected invoke ${cmd}`);
    });
    // DB 故意以相反顺序返回行
    routeDbSelect([pcRow('p1', 'first'), pcRow('p2', 'second')]);

    const hits = await searchSimilarChunks('b1', '问题', 2);

    expect(invoke).toHaveBeenCalledWith('search_similar_chunks', {
      bookId: 'b1',
      queryEmbedding: [0.1, 0.2, 0.3],
      topK: 20, // HYBRID_CAND_K：混合召回固定候选数，与 topK 无关
    });
    expect(invoke).toHaveBeenCalledWith('search_chunks_fts', {
      bookId: 'b1',
      query: '问题',
      topK: 20,
    });
    expect(hits.map((h) => h.chunk.id)).toEqual(['p2', 'p1']);
    expect(hits.map((h) => h.score)).toEqual([0.9, 0.5]);
    expect(hits[0].chunk.text).toBe('second');
  });

  it('无 siliconflow key 时返回空，不调用 invoke（非短文档）', async () => {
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

  it('两路检索均无命中时返回空，不查 chunk 回填', async () => {
    invoke.mockResolvedValue({ results: [], skipped: 0 });
    const fetchSpy = vi.fn();
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: LARGE_BOOK_CHARS }];
      if (sql.includes('SELECT language FROM books')) return [];
      fetchSpy();
      return [];
    });
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('DB 缺失的 chunk 被丢弃', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') {
        return {
          results: [
            { chunkId: 'p1', score: 0.8 },
            { chunkId: 'gone', score: 0.7 },
          ],
          skipped: 0,
        };
      }
      if (cmd === 'search_chunks_fts') return { results: [] };
      throw new Error(`unexpected invoke ${cmd}`);
    });
    routeDbSelect([pcRow('p1', 'kept')]);
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits.map((h) => h.chunk.id)).toEqual(['p1']);
  });

  it('skipped>0 时仍正常返回命中', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') {
        return { results: [{ chunkId: 'p1', score: 0.8 }], skipped: 2 };
      }
      if (cmd === 'search_chunks_fts') return { results: [] };
      throw new Error(`unexpected invoke ${cmd}`);
    });
    routeDbSelect([pcRow('p1', 'kept')]);
    const hits = await searchSimilarChunks('b1', '问题', 5);
    expect(hits).toHaveLength(1);
  });
});
