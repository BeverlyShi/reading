/**
 * node/retrievalPorts.ts — 无头侧的 RetrievalPorts 实现。
 *
 * 与前端 semanticSearchService.buildPorts() 是同一套端口的两个适配器：那边 vectorSearch /
 * ftsSearch 走 Tauri invoke 到 Rust，这边直接调批 1 移植进 core 的同一份算法；SQL 则与
 * 那边的 loadAllChunksOfBookRows / fetchChunksById / getBookIndexedChars / getBookLanguage
 * 逐字段对齐（占位符从 `$1` 换成 `?`——node:sqlite 只认位置参数，这是唯一的差别）。
 */

import { searchChunksFts } from '../fts/index.js';
import { searchSimilarChunks } from '../vector/index.js';
import type { SqlExecutor } from '../db/types.js';
import type { ChunkRow, RetrievalCandidate, RetrievalPorts } from '../retrieval/ports.js';
import type { NodeHttp } from './http.js';

/** paragraph_chunks 行（含 JOIN 出的 chapter_title / chapter_href / language）→ ChunkRow。 */
function rowToChunkRow(r: Record<string, unknown>): ChunkRow {
  return {
    id: r.id as string,
    bookId: r.book_id as string,
    chapterChunkId: r.chapter_chunk_id as string,
    text: r.text as string,
    charCount: (r.char_count as number) ?? 0,
    cfiStart: (r.cfi_start as string | null) ?? null,
    cfiEnd: (r.cfi_end as string | null) ?? null,
    seq: (r.seq as number) ?? 0,
    contextText: (r.context_text as string | null) ?? null,
    structGroupId: (r.struct_group_id as string | null) ?? null,
    chapterTitle: (r.chapter_title as string | null) ?? undefined,
    chapterHref: (r.chapter_href as string | null) ?? undefined,
    bookLang: (r.language as string | null) ?? undefined,
  };
}

const CHUNK_SELECT =
  'SELECT p.id, p.book_id, p.chapter_chunk_id, p.text, p.char_count, p.cfi_start, p.cfi_end, p.seq, p.context_text, p.struct_group_id, c.chapter_title, c.chapter_href, b.language'
  + ' FROM paragraph_chunks p'
  + ' LEFT JOIN chapter_chunks c ON p.chapter_chunk_id = c.id'
  + ' LEFT JOIN books b ON p.book_id = b.id';

/**
 * 检索端口 + 一个失败探针。
 *
 * 检索核心遇 embed 失败会**静默降级**成「没有语义召回」——在 app 里这是对的（不打断阅读），
 * 但对外部模型是灾难：它拿到的「命中 0 段」与「这个库里真没有」长得一模一样，会直接
 * 把结论说死。所以这里把最后一次 embed 失败记下来，由 searchBooks 在零命中时翻出来，
 * 变成一句模型能看懂、能自我纠正的错误。
 */
export interface NodeRetrievalPorts {
  ports: RetrievalPorts;
  /** 取走并清空「上一次 embed 失败」（有值即代表本轮语义检索没真正跑成） */
  takeEmbedFailure: () => Error | null;
}

export function createNodeRetrievalPortsWithProbe(db: SqlExecutor, http: NodeHttp): NodeRetrievalPorts {
  let embedFailure: Error | null = null;
  const ports = createNodeRetrievalPorts(db, http, e => { embedFailure = e; });
  return {
    ports,
    takeEmbedFailure: () => {
      const e = embedFailure;
      embedFailure = null;
      return e;
    },
  };
}

export function createNodeRetrievalPorts(
  db: SqlExecutor,
  http: NodeHttp,
  onEmbedFailure?: (e: Error) => void,
): RetrievalPorts {
  // 会话级缓存，同前端（索引字数与语言在一次进程生命周期内不变）
  const indexedCharsCache = new Map<string, number>();
  const languageCache = new Map<string, string | null>();

  return {
    async vectorSearch(bookId, queryEmbedding, topK, chapterChunkIds): Promise<RetrievalCandidate[]> {
      const raw = await searchSimilarChunks(db, {
        bookId,
        queryEmbedding,
        topK,
        chapterChunkIds: chapterChunkIds ?? null,
      });
      if (raw.skipped > 0) {
        console.warn(`[core/search] ${raw.skipped} 条向量因损坏/维度不符被跳过`);
      }
      return raw.results;
    },

    async ftsSearch(bookId, query, topK, chapterChunkIds): Promise<RetrievalCandidate[]> {
      const raw = await searchChunksFts(db, {
        bookId,
        query,
        topK,
        chapterChunkIds: chapterChunkIds ?? null,
      });
      return raw.results;
    },

    async loadChunksByIds(ids): Promise<Map<string, ChunkRow>> {
      const rows = new Map<string, ChunkRow>();
      // 空 ids 不能进 SQL：`IN ()` 是语法错误
      if (ids.length === 0) return rows;
      const placeholders = ids.map(() => '?').join(', ');
      const raw = await db.select<Record<string, unknown>[]>(
        `${CHUNK_SELECT} WHERE p.id IN (${placeholders})`,
        ids,
      );
      for (const r of raw) {
        const row = rowToChunkRow(r);
        rows.set(row.id, row);
      }
      return rows;
    },

    async loadAllChunksOfBook(bookId, chapterChunkIds): Promise<ChunkRow[]> {
      if (chapterChunkIds && chapterChunkIds.length === 0) return [];
      const chapterFilter = chapterChunkIds
        ? ` AND p.chapter_chunk_id IN (${chapterChunkIds.map(() => '?').join(', ')})`
        : '';
      const raw = await db.select<Record<string, unknown>[]>(
        `${CHUNK_SELECT} WHERE p.book_id = ?${chapterFilter} ORDER BY p.chapter_chunk_id, p.seq`,
        [bookId, ...(chapterChunkIds ?? [])],
      );
      return raw.map(rowToChunkRow);
    },

    async getBookIndexedChars(bookId): Promise<number | null> {
      const cached = indexedCharsCache.get(bookId);
      if (cached !== undefined) return cached;
      try {
        const rows = await db.select<Array<{ total: number }>>(
          'SELECT COALESCE(SUM(char_count), 0) AS total FROM paragraph_chunks WHERE book_id = ?',
          [bookId],
        );
        const total = rows[0]?.total ?? 0;
        indexedCharsCache.set(bookId, total);
        return total;
      } catch (e) {
        console.warn(`[core/search] 查询已索引字数失败（book=${bookId}），按「未知」处理:`, e);
        return null;
      }
    },

    async getBookLanguage(bookId): Promise<string | null> {
      const cached = languageCache.get(bookId);
      if (cached !== undefined) return cached;
      try {
        const rows = await db.select<Array<{ language: string | null }>>(
          'SELECT language FROM books WHERE id = ?',
          [bookId],
        );
        const language = rows[0]?.language ?? null;
        languageCache.set(bookId, language);
        return language;
      } catch (e) {
        console.warn(`[core/search] 查询书籍语言失败（book=${bookId}），按「未知」处理:`, e);
        return null;
      }
    },

    embedQuery: async text => {
      try {
        return await http.embedQuery(text);
      } catch (e) {
        onEmbedFailure?.(e instanceof Error ? e : new Error(String(e)));
        throw e; // 仍然抛：检索核心照旧降级，只是这次上层知道降级过
      }
    },
    rerank: (query, documents) => http.rerank(query, documents),
  };
}
