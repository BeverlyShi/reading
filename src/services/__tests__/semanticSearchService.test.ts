// @vitest-environment node
/**
 * semanticSearchService.test.ts — BEV-377 第二步：混合检索（RRF）+ 短文档直读
 *
 * 覆盖：
 *   - rrfMerge 纯函数：交叠融合、互斥合并、空列表、同 chunkId 跨列表去重累加。
 *   - 直读分流：短书（已索引字数 < 阈值）不调用 invoke('search_similar_chunks')，
 *     直接返回全书 paragraph_chunks；长书正常走向量 + BM25 混合召回。
 *   - 降级：search_chunks_fts 失败时降级为纯向量结果，不抛错。
 *   - fetchNeighborChunks（RAG 可引用邻接扩展 P0）：章内前后块 / 同结构组兄弟块的选取口径，
 *     以及邻接行必须带回 CFI（否则晋升出来的候选全是 non-citable）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { invokeMock, selectMock, embedQueryMock, getSiliconflowKeyMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  selectMock: vi.fn(),
  embedQueryMock: vi.fn().mockResolvedValue([0.1, 0.2, 0.3]),
  getSiliconflowKeyMock: vi.fn().mockResolvedValue('sk-test'),
}));

vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue({ select: selectMock }) }));
vi.mock('../embeddingService', () => ({
  embedQuery: (...args: unknown[]) => embedQueryMock(...args),
  getSiliconflowKey: (...args: unknown[]) => getSiliconflowKeyMock(...args),
}));

vi.mock('../rerankService', () => ({ rerankDocuments: vi.fn().mockResolvedValue([]) }));

import {
  fetchNeighborChunks,
  rrfMerge,
  searchAcrossBooks,
  searchSimilarChunks,
} from '../semanticSearchService';

function paragraphRow(id: string, bookId: string, seq = 0) {
  return {
    id, book_id: bookId, chapter_chunk_id: `cc_${bookId}_000`, text: `text-${id}`,
    char_count: 100, cfi_start: null, cfi_end: null, seq, chapter_title: '第一章', language: 'zh',
  };
}

describe('rrfMerge', () => {
  it('交叠融合：同一 chunkId 出现在两个列表时累加分数并排前', () => {
    const vector = [{ chunkId: 'a' }, { chunkId: 'b' }, { chunkId: 'c' }];
    const fts = [{ chunkId: 'b' }, { chunkId: 'd' }];
    const merged = rrfMerge([vector, fts], 60);
    expect(merged[0].chunkId).toBe('b'); // 两路都命中，分数最高
    expect(merged.map(m => m.chunkId)).toEqual(expect.arrayContaining(['a', 'b', 'c', 'd']));
    expect(merged).toHaveLength(4);
  });

  it('互斥合并：两个不相交列表合并后去重按各自 rank 排序', () => {
    const vector = [{ chunkId: 'a' }, { chunkId: 'b' }];
    const fts = [{ chunkId: 'x' }, { chunkId: 'y' }];
    const merged = rrfMerge([vector, fts]);
    expect(merged).toHaveLength(4);
    // 各自 rank=0 的两个（a、x）分数相同且高于 rank=1 的（b、y）
    expect(merged[0].rrfScore).toBe(merged[1].rrfScore);
    expect(merged[2].rrfScore).toBe(merged[3].rrfScore);
  });

  it('空列表返回空数组', () => {
    expect(rrfMerge([[], []])).toEqual([]);
    expect(rrfMerge([])).toEqual([]);
  });

  it('去重：同一 chunkId 在同一列表内不会重复计分多次以外的异常（仅按出现位置计一次）', () => {
    const vector = [{ chunkId: 'a' }];
    const fts = [{ chunkId: 'a' }];
    const merged = rrfMerge([vector, fts], 60);
    expect(merged).toHaveLength(1);
    expect(merged[0].rrfScore).toBeCloseTo(1 / 61 + 1 / 61, 10);
  });

  it('P1-3b：ranks 按入参 lists 下标对齐，未命中该路为 undefined', () => {
    const vector = [{ chunkId: 'a' }, { chunkId: 'b' }];
    const fts = [{ chunkId: 'b' }, { chunkId: 'c' }];
    const merged = rrfMerge([vector, fts], 60);
    const byId = Object.fromEntries(merged.map(m => [m.chunkId, m.ranks]));
    expect(byId.a).toEqual([0, undefined]); // 只在向量路，rank=0
    expect(byId.b).toEqual([1, 0]); // 双路命中：向量 rank=1，BM25 rank=0
    expect(byId.c).toEqual([undefined, 1]); // 只在 BM25 路，rank=1
  });
});

describe('searchSimilarChunks · 直读分流与混合召回', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    selectMock.mockReset();
    embedQueryMock.mockClear();
    getSiliconflowKeyMock.mockClear();
  });

  it('短书（已索引字数 < 阈值）直接全文直读，不调用 search_similar_chunks', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 3000 }];
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('p1', 'bShort', 0), paragraphRow('p2', 'bShort', 1)];
      }
      return [];
    });

    const hits = await searchSimilarChunks('bShort', '查询词', 5);

    expect(hits).toHaveLength(2);
    expect(hits.every(h => h.directRead)).toBe(true);
    expect(hits.every(h => h.matchedBy?.length === 1 && h.matchedBy[0] === 'direct_read')).toBe(true); // P1-3b
    expect(invokeMock).not.toHaveBeenCalled();
    expect(getSiliconflowKeyMock).not.toHaveBeenCalled();
  });

  it('短书 chapter relevance 直读只返回指定 chapter_chunk_id，不跨章', async () => {
    selectMock.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 3000 }];
      if (sql.includes('FROM paragraph_chunks p')) {
        expect(sql).toContain('p.chapter_chunk_id IN ($2)');
        expect(params).toEqual(['bShortChapter', 'cc_target']);
        return [{
          ...paragraphRow('p-target', 'bShortChapter', 0),
          chapter_chunk_id: 'cc_target',
        }];
      }
      return [];
    });

    const hits = await searchSimilarChunks('bShortChapter', '第三章观点', 5, {
      chapterChunkIds: ['cc_target'],
    });

    expect(hits.map(hit => hit.chunk.id)).toEqual(['p-target']);
    expect(hits.every(hit => hit.chunk.chapterChunkId === 'cc_target')).toBe(true);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(getSiliconflowKeyMock).not.toHaveBeenCalled();
  });

  it('长书（已索引字数 ≥ 阈值）并发调用向量 + BM25 两路，融合排序', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 50_000 }];
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('v1', 'bLong'), paragraphRow('f1', 'bLong')];
      }
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') {
        return { results: [{ chunkId: 'v1', score: 0.9 }], skipped: 0 };
      }
      if (cmd === 'search_chunks_fts') {
        return { results: [{ chunkId: 'f1', score: 2.5 }] };
      }
      throw new Error(`unexpected invoke ${cmd}`);
    });

    const hits = await searchSimilarChunks('bLong', '查询词', 5);

    expect(invokeMock).toHaveBeenCalledWith('search_similar_chunks', expect.objectContaining({ bookId: 'bLong' }));
    expect(invokeMock).toHaveBeenCalledWith('search_chunks_fts', expect.objectContaining({ bookId: 'bLong', query: '查询词' }));
    const ids = hits.map(h => h.chunk.id);
    expect(ids).toEqual(expect.arrayContaining(['v1', 'f1']));
    // 向量命中保留 cosine 分
    const vHit = hits.find(h => h.chunk.id === 'v1');
    expect(vHit?.score).toBe(0.9);
    expect(vHit?.matchedBy).toEqual(['vector']);
    // 纯 BM25 命中：score 置 0，rrfScore/bm25Rank/bm25Score/matchedBy 齐全（P1-3b）
    const ftsHit = hits.find(h => h.chunk.id === 'f1');
    expect(ftsHit?.rrfScore).toBeGreaterThan(0);
    expect(ftsHit?.bm25Rank).toBe(0);
    expect(ftsHit?.bm25Score).toBe(2.5);
    expect(ftsHit?.matchedBy).toEqual(['bm25']);
  });

  it('code review #5：getBookIndexedChars 查询抛错时不影响正常检索（按未知处理，不直读）', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) throw new Error('table not ready');
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('v1', 'bCharsErr'), paragraphRow('f1', 'bCharsErr')];
      }
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') {
        return { results: [{ chunkId: 'v1', score: 0.9 }], skipped: 0 };
      }
      if (cmd === 'search_chunks_fts') {
        return { results: [{ chunkId: 'f1', score: 2.5 }] };
      }
      throw new Error(`unexpected invoke ${cmd}`);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchSimilarChunks('bCharsErr', '查询词', 5);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('查询已索引字数失败'), expect.anything());
    // 未被误判为直读，走了正常检索路径（调用了 search_similar_chunks）
    expect(invokeMock).toHaveBeenCalledWith('search_similar_chunks', expect.objectContaining({ bookId: 'bCharsErr' }));
    expect(hits.map(h => h.chunk.id)).toEqual(expect.arrayContaining(['v1', 'f1']));
    warn.mockRestore();
  });

  it('code review #6：精排时向量候选数取 RERANK_CANDIDATES（30），BM25 仍是 HYBRID_CAND_K（20）', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 50_000 }];
      if (sql.includes('FROM paragraph_chunks p')) return [paragraphRow('v1', 'bRerankCand')];
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') return { results: [{ chunkId: 'v1', score: 0.9 }], skipped: 0 };
      if (cmd === 'search_chunks_fts') return { results: [] };
      throw new Error(`unexpected invoke ${cmd}`);
    });

    await searchSimilarChunks('bRerankCand', '查询词', 5, { rerank: true });

    expect(invokeMock).toHaveBeenCalledWith('search_similar_chunks', expect.objectContaining({ topK: 30 }));
    expect(invokeMock).toHaveBeenCalledWith('search_chunks_fts', expect.objectContaining({ topK: 20 }));
  });

  it('code review #6：非精排时向量候选数至少覆盖 topK（topK 大于 HYBRID_CAND_K 时不缩水）', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 50_000 }];
      if (sql.includes('FROM paragraph_chunks p')) return [paragraphRow('v1', 'bBigTopK')];
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') return { results: [{ chunkId: 'v1', score: 0.9 }], skipped: 0 };
      if (cmd === 'search_chunks_fts') return { results: [] };
      throw new Error(`unexpected invoke ${cmd}`);
    });

    await searchSimilarChunks('bBigTopK', '查询词', 25);

    expect(invokeMock).toHaveBeenCalledWith('search_similar_chunks', expect.objectContaining({ topK: 25 }));
  });

  it('code review #7：BM25-only 命中 score 置 0（不冒充 cosine），fusedRank 按融合序记录', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 50_000 }];
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('v1', 'bFusedRank'), paragraphRow('f1', 'bFusedRank')];
      }
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') return { results: [{ chunkId: 'v1', score: 0.9 }], skipped: 0 };
      if (cmd === 'search_chunks_fts') return { results: [{ chunkId: 'f1', score: 2.5 }] };
      throw new Error(`unexpected invoke ${cmd}`);
    });

    const hits = await searchSimilarChunks('bFusedRank', '查询词', 5);

    const vHit = hits.find(h => h.chunk.id === 'v1');
    const fHit = hits.find(h => h.chunk.id === 'f1');
    expect(vHit?.score).toBe(0.9);
    expect(fHit?.score).toBe(0); // 不再冒充 cosine
    expect(fHit?.rrfScore).toBeGreaterThan(0);
    expect(vHit?.fusedRank).toBeTypeOf('number');
    expect(fHit?.fusedRank).toBeTypeOf('number');
    expect(vHit?.matchedBy).toEqual(['vector']);
    expect(fHit?.matchedBy).toEqual(['bm25']);
  });

  it('search_chunks_fts 失败时降级为纯向量结果', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 50_000 }];
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('v1', 'bLong')];
      }
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') {
        return { results: [{ chunkId: 'v1', score: 0.9 }], skipped: 0 };
      }
      if (cmd === 'search_chunks_fts') {
        throw new Error('fts backend down');
      }
      throw new Error(`unexpected invoke ${cmd}`);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchSimilarChunks('bLong', '查询词', 5);

    expect(hits).toHaveLength(1);
    expect(hits[0].chunk.id).toBe('v1');
    expect(hits[0].score).toBe(0.9);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('BM25 检索失败'), expect.anything());
    warn.mockRestore();
  });
});

describe('searchAcrossBooks · 跨书 fusedRank 排序与容错', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    selectMock.mockReset();
    embedQueryMock.mockClear();
    getSiliconflowKeyMock.mockClear();
  });

  it('code review #7：跨书按 fusedRank 升序排列，同名次按 score 降序兜底（向量命中排 BM25-only 命中之前）', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) return [{ total: 50_000 }];
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('vA', 'bookA'), paragraphRow('fB', 'bookB')];
      }
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === 'search_similar_chunks') {
        if (args.bookId === 'bookA') return { results: [{ chunkId: 'vA', score: 0.9 }], skipped: 0 };
        return { results: [], skipped: 0 }; // bookB 向量无命中
      }
      if (cmd === 'search_chunks_fts') {
        if (args.bookId === 'bookB') return { results: [{ chunkId: 'fB', score: 3.0 }] };
        return { results: [] }; // bookA BM25 无命中
      }
      throw new Error(`unexpected invoke ${cmd}`);
    });

    const hits = await searchAcrossBooks(['bookA', 'bookB'], '查询词', 8);

    // vA（bookA 内 fusedRank=0，唯一候选）与 fB（bookB 内 fusedRank=0，唯一候选）同名次，
    // 按 score 降序兜底：vA（cosine 0.9）应排在 fB（BM25-only，score 置 0）之前。
    expect(hits.map(h => h.chunk.id)).toEqual(['vA', 'fB']);
    const vHit = hits.find(h => h.chunk.id === 'vA');
    const fHit = hits.find(h => h.chunk.id === 'fB');
    expect(vHit?.fusedRank).toBe(0);
    expect(fHit?.fusedRank).toBe(0);
    expect(fHit?.score).toBe(0);
    expect(fHit?.rrfScore).toBeGreaterThan(0);
    expect(fHit?.bm25Rank).toBe(0);
    expect(fHit?.bm25Score).toBe(3.0);
    expect(vHit?.matchedBy).toEqual(['vector']);
    expect(fHit?.matchedBy).toEqual(['bm25']);
  });

  it('code review #5：某本书已索引字数查询失败不拖累整体跨书检索（按未知处理，不算短书直读）', async () => {
    selectMock.mockImplementation(async (sql: string) => {
      if (sql.includes('SUM(char_count)')) throw new Error('table not ready');
      if (sql.includes('FROM paragraph_chunks p')) {
        return [paragraphRow('vA', 'bookErrA')];
      }
      return [];
    });
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'search_similar_chunks') return { results: [{ chunkId: 'vA', score: 0.8 }], skipped: 0 };
      if (cmd === 'search_chunks_fts') return { results: [] };
      throw new Error(`unexpected invoke ${cmd}`);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const hits = await searchAcrossBooks(['bookErrA'], '查询词', 8);

    expect(hits.map(h => h.chunk.id)).toEqual(['vA']);
    warn.mockRestore();
  });
});

describe('fetchNeighborChunks · 结构邻接扩展（RAG 可引用邻接扩展 P0）', () => {
  beforeEach(() => {
    selectMock.mockReset();
  });

  /** 章内 chunk 行（含 CFI——邻接候选的引用资格全靠它） */
  function neighborRow(id: string, seq: number, overrides: Record<string, unknown> = {}) {
    return {
      id, book_id: 'b1', chapter_chunk_id: 'cc1', text: `text-${id}`, char_count: 100,
      cfi_start: `epubcfi(/6/4!/${id}s)`, cfi_end: `epubcfi(/6/4!/${id}e)`, seq,
      context_text: null, chapter_title: '第一章', chapter_href: 'text/ch01.xhtml', language: 'zh',
      ...overrides,
    };
  }

  /**
   * 锚点自身行查询（WHERE id IN）/ 邻接 id 查询（WHERE chapter_chunk_id）/ 批量取回
   * （FROM paragraph_chunks p）三类 SQL 按文本特征分流。
   */
  function routeSelect(opts: {
    anchors: Array<{ id: string; chapter_chunk_id: string; seq: number; struct_group_id: string | null }>;
    neighborIds: (sql: string, params: unknown[]) => Array<{ id: string }>;
    rows: Record<string, ReturnType<typeof neighborRow>>;
  }) {
    return async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM paragraph_chunks p')) {
        return (params as string[]).map(id => opts.rows[id]).filter(Boolean);
      }
      if (sql.includes('WHERE id IN')) return opts.anchors;
      return opts.neighborIds(sql, params);
    };
  }

  it('空输入不发 SQL，直接返回空 Map', async () => {
    const byAnchor = await fetchNeighborChunks([]);
    expect(byAnchor.size).toBe(0);
    expect(selectMock).not.toHaveBeenCalled();
  });

  it('章内中间块：返回前一块与后一块（seq 升序），并带回 CFI/章节标题', async () => {
    selectMock.mockImplementation(routeSelect({
      anchors: [{ id: 'p2', chapter_chunk_id: 'cc1', seq: 2, struct_group_id: null }],
      neighborIds: (sql, params) => {
        expect(sql).toContain('seq IN');
        expect(params).toEqual(['cc1', 1, 3]);
        return [{ id: 'p1' }, { id: 'p3' }];
      },
      rows: { p1: neighborRow('p1', 1), p3: neighborRow('p3', 3) },
    }));

    const byAnchor = await fetchNeighborChunks(['p2']);
    const hits = byAnchor.get('p2') ?? [];
    expect(hits.map(h => h.chunk.id)).toEqual(['p1', 'p3']);
    expect(hits[0].chunk.cfiStart).toBe('epubcfi(/6/4!/p1s)');
    expect(hits[0].chunk.cfiEnd).toBe('epubcfi(/6/4!/p1e)');
    expect(hits[0].chapterTitle).toBe('第一章');
    expect(hits[0].chapterHref).toBe('text/ch01.xhtml');
    expect(hits[0].score).toBe(0);
  });

  it('章首块：前一块不存在时只返回后一块；章末块只返回前一块', async () => {
    selectMock.mockImplementation(routeSelect({
      anchors: [{ id: 'p0', chapter_chunk_id: 'cc1', seq: 0, struct_group_id: null }],
      neighborIds: () => [{ id: 'p1' }], // seq -1 在库里不存在
      rows: { p1: neighborRow('p1', 1) },
    }));
    expect((await fetchNeighborChunks(['p0'])).get('p0')?.map(h => h.chunk.id)).toEqual(['p1']);

    selectMock.mockImplementation(routeSelect({
      anchors: [{ id: 'p9', chapter_chunk_id: 'cc1', seq: 9, struct_group_id: null }],
      neighborIds: () => [{ id: 'p8' }],
      rows: { p8: neighborRow('p8', 8) },
    }));
    expect((await fetchNeighborChunks(['p9'])).get('p9')?.map(h => h.chunk.id)).toEqual(['p8']);
  });

  it('带 struct_group_id：取同章同组兄弟块（排除自身、最多 4 块），不混其他组', async () => {
    selectMock.mockImplementation(routeSelect({
      anchors: [{ id: 'g2', chapter_chunk_id: 'cc1', seq: 2, struct_group_id: 'cc1_g0' }],
      neighborIds: (sql, params) => {
        expect(sql).toContain('struct_group_id = $2');
        expect(sql).toContain('id != $3');
        expect(params).toEqual(['cc1', 'cc1_g0', 'g2', 4]);
        return [{ id: 'g1' }, { id: 'g3' }];
      },
      rows: { g1: neighborRow('g1', 1), g3: neighborRow('g3', 3) },
    }));

    const hits = (await fetchNeighborChunks(['g2'])).get('g2') ?? [];
    expect(hits.map(h => h.chunk.id)).toEqual(['g1', 'g3']);
  });

  it('不跨 chapter_chunk_id：邻接查询恒以锚点自己的 chapter_chunk_id 为条件', async () => {
    const seenParams: unknown[][] = [];
    selectMock.mockImplementation(routeSelect({
      anchors: [
        { id: 'a1', chapter_chunk_id: 'ccA', seq: 5, struct_group_id: null },
        { id: 'b1', chapter_chunk_id: 'ccB', seq: 1, struct_group_id: null },
      ],
      neighborIds: (_sql, params) => {
        seenParams.push(params);
        return [];
      },
      rows: {},
    }));

    await fetchNeighborChunks(['a1', 'b1']);
    expect(seenParams).toEqual([['ccA', 4, 6], ['ccB', 0, 2]]);
  });

  it('邻接 id 一个都没查到时不发批量取回查询，返回空 Map', async () => {
    selectMock.mockImplementation(routeSelect({
      anchors: [{ id: 'p2', chapter_chunk_id: 'cc1', seq: 2, struct_group_id: null }],
      neighborIds: () => [],
      rows: {},
    }));

    const byAnchor = await fetchNeighborChunks(['p2']);
    expect(byAnchor.size).toBe(0);
    expect(selectMock.mock.calls.every(([sql]) => !String(sql).includes('FROM paragraph_chunks p'))).toBe(true);
  });
});
