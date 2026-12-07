/**
 * 契约里资料原文、检索与段落块的查询（任务 15）：books.rawText / transcript / chapters / pages / indexStatus、
 * search.library、chunks.get / ofChapter。取数与无头侧（core/node/deps.ts）同一份 SQL，检索与无头侧同一条召回链
 * （向量 + 全文检索直接在服务的库上跑，精排照开），所以 app 里、本地 MCP、中转搜出来的是同一个结果。
 *
 * books.list / get / findBySourceUrl / patch 这类书库读写在 ../library.ts（任务 16b）。
 */
import type { PartialHandlers } from '../../api/client.js';
import type { SqlExecutor } from '../../db/types.js';
import {
  findChunkFromDb,
  getBookRawTextFromDb,
  listBookPagesFromDb,
  listChapterChunksFromDb,
  listIndexStatusFromDb,
  readUiLanguageFromDb,
  saveBookPagesToDb,
} from '../../node/deps.js';
import { resolveApiKey, createNodeHttp } from '../../node/http.js';
import { createNodeRetrievalPortsWithProbe } from '../../node/retrievalPorts.js';
import { createNodeSearchBooks } from '../../node/searchBooks.js';
import { bookChaptersFromDb } from '../../tools/bookChapters.js';
import { indexStateMap } from '../../tools/indexState.js';
import { transcriptSegmentsFromDb } from '../../tools/transcript.js';
import { McpToolError, type McpSearchResult } from '../../tools/types.js';
import { ApiError } from '../../api/protocol.js';
import { bookRef } from '../../refs.js';

/** 检索默认最多给几段（契约 limit 上限 200） */
const DEFAULT_SEARCH_LIMIT = 50;

let searchOrdinal = 0;

/**
 * 给模型看的失败（没配 Key、语义检索没跑成）：回 precondition_failed + reason=tool，消息原样。
 * 界面侧的工具依赖据此还原成 McpToolError，模型照旧拿到那句话。
 */
export function toolErrorToApi(e: unknown): never {
  if (e instanceof McpToolError) throw new ApiError('precondition_failed', e.message, { reason: 'tool' });
  throw e;
}

export function createSourceHandlers(deps: { db: SqlExecutor }): PartialHandlers {
  const { db } = deps;
  const http = createNodeHttp(db);
  const { ports, takeEmbedFailure } = createNodeRetrievalPortsWithProbe(db, http);
  const searchBooks = createNodeSearchBooks(ports, async () => Boolean(await resolveApiKey(db)), takeEmbedFailure);

  return {
    'books.rawText': async ({ id, lang }) => getBookRawTextFromDb(db, id, lang ?? (await readUiLanguageFromDb(db))),
    'books.transcript': async ({ id }) => transcriptSegmentsFromDb(db, id),
    'books.chapters': async ({ id }) => bookChaptersFromDb(db, id),
    'books.pages': async ({ id }) => listBookPagesFromDb(db, id),
    // 扫描版识字后回写逐页文字（任务 14b：内置助手改成只读连库，识字结果经服务写）。只动 book_pages，书的元数据不变，不发 book 变更
    'books.savePages': async ({ id, pages, failed }) => {
      await saveBookPagesToDb(db, id, pages, { failed });
      return null;
    },
    'books.indexStatus': async () => listIndexStatusFromDb(db),
    'chunks.get': async ({ id }) => findChunkFromDb(db, id),
    'chunks.ofChapter': async ({ chapterChunkId }) => listChapterChunksFromDb(db, chapterChunkId),
    /**
     * 不给 bookIds = 全库索引建好的书。给了就照给的搜（就绪与否由调用方先判，工具层会把没建好的书说出来）。
     * 「没配 Key」「语义检索没跑成」回 precondition_failed（reason=tool），见 toolErrorToApi。
     */
    'search.library': async ({ query, bookIds, limit }): Promise<McpSearchResult[]> => {
      const rows = await db.select<Array<{ id: string; title: string }>>('SELECT id, title FROM books');
      const titles = new Map(rows.map(r => [r.id, r.title]));
      let ids = bookIds ?? [];
      if (!bookIds) {
        const states = indexStateMap(await listIndexStatusFromDb(db));
        ids = rows.map(r => r.id).filter(id => states.get(id) === 'searchable');
      }
      if (ids.length === 0) return [];
      searchOrdinal += 1;
      const results = await searchBooks({
        action: {
          actionId: `svc_${Date.now()}_${searchOrdinal}`,
          questionId: 'service',
          source: 'book',
          query,
          targetRefs: ids.map(bookRef),
        },
        searchableBookIds: ids,
        bookTitles: titles,
      }).catch(toolErrorToApi);
      return results.slice(0, limit ?? DEFAULT_SEARCH_LIMIT);
    },
  };
}
