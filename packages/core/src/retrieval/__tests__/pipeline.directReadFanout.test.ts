/**
 * pipeline.directReadFanout.test.ts — 短文档直读的扇出闸（DIRECT_READ_MAX_FANOUT_BOOKS）
 *
 * 短文档直读会把整篇的全部 chunk 原样返回，且**不参与精排、不受候选池上限约束**
 * （`return [...hits, ...directHits]`），而上层 agent 对每一条结果都登记一份证据。
 * 这在「读某一篇文章时追问」下是对的；在「一次搜整个书架」下就是一次不设上限的全文灌注——
 * 检索沙箱与范围解析解耦之后，不带 bookId 的检索会真的扇到全部书上，这条闸因此成为必需。
 *
 * 真实触发条件（写这条用例时的实测）：书架 12 本里 7 本是导入的网页文章、索引字数均 < 6000，
 * 合计约 2.1 万字。没有这道闸，一次不带 bookId 的检索就会把这 2.1 万字全灌进上下文，且每轮都灌。
 */
import { describe, it, expect } from 'vitest';

import { searchAcrossBooksCore } from '../pipeline.js';
import { DIRECT_READ_MAX_FANOUT_BOOKS } from '../constants.js';
import type { ChunkRow, RetrievalPorts } from '../ports.js';

/** 每本短书 3 个 chunk，直读时会全部原样返回 */
function chunksOf(bookId: string): ChunkRow[] {
  return [0, 1, 2].map(seq => ({
    id: `${bookId}-c${seq}`,
    bookId,
    chapterChunkId: `cc-${bookId}`,
    text: `正文 ${bookId} ${seq}`,
    contextText: null,
    charCount: 300,
    seq,
    cfiStart: null,
    cfiEnd: null,
    structGroupId: null,
  }));
}

/** 全部是短书（索引字数 < DIRECT_READ_MAX_CHARS），向量路只在退回正常召回时才被调到 */
function shortBookPorts(calls: { vectorSearch: string[] }): RetrievalPorts {
  return {
    async vectorSearch(bookId) {
      calls.vectorSearch.push(bookId);
      return [{ chunkId: `${bookId}-c0`, score: 0.9 }];
    },
    async ftsSearch() { return []; },
    async loadChunksByIds(ids) {
      return new Map(ids.map(id => [id, chunksOf(id.split('-c')[0])[0]]));
    },
    async loadAllChunksOfBook(bookId) { return chunksOf(bookId); },
    async getBookIndexedChars() { return 1800; },
    async getBookLanguage() { return 'zh'; },
    async embedQuery() { return [1, 0, 0]; },
    async rerank(_query, candidates) { return candidates.map((_, i) => 1 - i / 100); },
  };
}

const booksOf = (n: number) => Array.from({ length: n }, (_, i) => `short-${i}`);

describe('短文档直读的扇出闸', () => {
  it(`扇出 ≤ ${DIRECT_READ_MAX_FANOUT_BOOKS} 本：保持全文直读（「读这篇文章时追问」要看得到全文）`, async () => {
    const calls = { vectorSearch: [] as string[] };
    const books = booksOf(DIRECT_READ_MAX_FANOUT_BOOKS);

    const hits = await searchAcrossBooksCore(shortBookPorts(calls), books, '查询', 2);

    // 每本 3 个 chunk 全部返回，且没走向量召回
    expect(hits).toHaveLength(DIRECT_READ_MAX_FANOUT_BOOKS * 3);
    expect(hits.every(h => h.directRead)).toBe(true);
    expect(calls.vectorSearch).toEqual([]);
  });

  it('扇出超过闸值：短书退回正常召回，不再整篇灌进来', async () => {
    const calls = { vectorSearch: [] as string[] };
    const books = booksOf(DIRECT_READ_MAX_FANOUT_BOOKS + 1);

    const hits = await searchAcrossBooksCore(shortBookPorts(calls), books, '查询', 2);

    // 关键断言：结果数远小于「每本全文」，且一条 directRead 都没有
    expect(hits.every(h => !h.directRead)).toBe(true);
    expect(hits.length).toBeLessThan(books.length * 3);
    // 每本都走了正常召回，按相关度和别的书一起竞争
    expect([...calls.vectorSearch].sort()).toEqual([...books].sort());
  });

  it('扇到整个书架（12 本、其中多本短文档）不会退化成全文灌注', async () => {
    const calls = { vectorSearch: [] as string[] };
    const books = booksOf(12);

    const hits = await searchAcrossBooksCore(shortBookPorts(calls), books, '查询', 2);

    // 没有这道闸时这里会是 36（12 本 × 每本 3 个 chunk 全文）
    expect(hits.length).toBeLessThan(36);
    expect(hits.some(h => h.directRead)).toBe(false);
  });
});
