/**
 * node/searchBooks.ts —— 无头侧检索出参的字段形状。
 *
 * 回归来源是一次真实事故：工具层的桩测试自己捏了带 chunkId 的命中，全绿；而**真实链路**
 * （检索核心的 RetrievalHit → McpSearchResult 这一步映射）压根没把 chunk.id 带出来，
 * MCP 每条命中都是 `chunk=undefined`，read_source_context 的接力整条断掉。
 *
 * 所以这里不喂工具层的桩，而是从 ports 的**真实行形状**（ChunkRow）喂起：映射漏一个字段
 * 就红。桩只能证明工具自己没写错，证不了取数接线把字段带全了。
 */
import { describe, it, expect } from 'vitest';

import { createNodeSearchBooks } from '../searchBooks.js';
import { searchLibrary } from '../../tools/searchLibrary.js';
import { deps as toolDeps, book, status } from '../../tools/__tests__/stubs.js';
import type { ChunkRow, RetrievalCandidate, RetrievalPorts } from '../../retrieval/ports.js';
import type { McpSearchInput } from '../../tools/types.js';

/** 一行 paragraph_chunks（列与 core/node/deps.ts 的取数一致，检索核心拿到的就是这个形状） */
function chunkRow(id: string, patch: Partial<ChunkRow> = {}): ChunkRow {
  return {
    id,
    bookId: 'b1',
    chapterChunkId: 'ch1',
    text: `正文${id}`,
    contextText: null,
    charCount: 4,
    seq: 0,
    cfiStart: 'epubcfi(/6/4!/2)',
    cfiEnd: null,
    structGroupId: null,
    chapterTitle: '第三章',
    ...patch,
  };
}

/** 只实现检索核心真正会调到的那几件；embed/rerank 给确定值，测的是字段搬运不是排序 */
function ports(rows: ChunkRow[]): RetrievalPorts {
  const byId = new Map(rows.map(row => [row.id, row]));
  const candidates: RetrievalCandidate[] = rows.map((row, i) => ({ chunkId: row.id, score: 1 - i / 10 }));
  return {
    vectorSearch: async () => candidates,
    ftsSearch: async () => [],
    loadChunksByIds: async ids => new Map(ids.filter(id => byId.has(id)).map(id => [id, byId.get(id)!])),
    loadAllChunksOfBook: async () => rows,
    getBookIndexedChars: async () => 100_000,
    getBookLanguage: async () => 'zh',
    embedQuery: async () => [0.1, 0.2, 0.3],
    rerank: async (_query, documents) => documents.map((_, i) => 1 - i / 10),
  };
}

const input: McpSearchInput = {
  action: { actionId: 'a1', questionId: 'mcp', source: 'book', query: '活着的意义', targetRefs: ['book:b1'] },
  searchableBookIds: ['b1'],
  bookTitles: new Map([['b1', '活着']]),
};

describe('createNodeSearchBooks', () => {
  it('每条命中都带 paragraph_chunks.id（read_source_context 的接力全靠它）', async () => {
    const rows = [chunkRow('p1'), chunkRow('p2', { seq: 1 })];
    const results = await createNodeSearchBooks(ports(rows), async () => true)(input);

    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect(result.book?.chunkId, '命中缺 chunkId：取数接线漏了段落 id').toBeTruthy();
    }
    expect(results.map(r => r.book!.chunkId)).toContain('p1');
    expect(results[0].book).toMatchObject({ bookRef: 'book:b1', bookTitle: '活着', chapterTitle: '第三章' });
  });

  it('接到 search_library 上，出参里就有 chunk_id——这是冒烟里断掉的那一环', async () => {
    const rows = [chunkRow('p1')];
    const searchBooks = createNodeSearchBooks(ports(rows), async () => true);
    const result = await searchLibrary({ query: '活着的意义' }, toolDeps({
      listBooks: async () => [book({ id: 'b1', title: '活着' })],
      listIndexStatus: async () => [status('b1', 'done')],
      searchBooks,
    })) as { passages: Array<{ chunk_id: string }> };

    expect(result.passages[0].chunk_id).toBe('p1');
  });
});
