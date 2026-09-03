/**
 * node/deps.ts — 无头侧的取数实现（McpToolDeps 的 Node 接线）。
 *
 * SQL 与前端逐条对照：listBooks ↔ bookService.getAllBooks、listTopics ↔
 * bookService.getAllTopics、listIndexStatus ↔ bookAnalysisService.getBookIndexStates、
 * findBookBySourceUrl ↔ bookService.findBookBySourceUrl。占位符换成 `?`（node:sqlite
 * 只认位置参数），列与排序一字不改。
 *
 * 只取工具真正用得上的列：前端 getAllBooks 还要拉 cover_data（base64 封面）、toc、
 * 阅读进度与转写就绪状态，那些是书架 UI 的需求，MCP 出参一个都不含——无头侧不为
 * 用不上的字段多扫两张表。
 */

import { createNodeHttp, resolveApiKey } from './http.js';
import { createNodeRetrievalPortsWithProbe } from './retrievalPorts.js';
import { createNodeSearchBooks } from './searchBooks.js';
import type { SqlExecutor } from '../db/types.js';
import type {
  McpBook,
  McpBookIndexStatus,
  McpChunk,
  McpToolDeps,
  McpTopic,
} from '../tools/types.js';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  format: string;
  source_url: string | null;
  created_at: number;
  topic_id: string | null;
  transcript_ready: number;
}

/**
 * transcript_ready ↔ 前端 getAllBooks 那句 `SELECT DISTINCT book_id FROM transcript_segments`：
 * 转写句落库了才算转写完成，browse_library 的「转写中」状态读它。
 */
const BOOK_COLUMNS =
  'id, title, author, format, source_url, created_at, topic_id,'
  + ' EXISTS(SELECT 1 FROM transcript_segments t WHERE t.book_id = books.id) AS transcript_ready';

function toMcpBook(row: BookRow): McpBook {
  return {
    id: row.id,
    title: row.title,
    ...(row.author ? { author: row.author } : {}),
    format: row.format,
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    createdAt: row.created_at,
    topicId: row.topic_id,
    transcriptReady: Boolean(row.transcript_ready),
  };
}

export async function listBooksFromDb(db: SqlExecutor): Promise<McpBook[]> {
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books ORDER BY created_at DESC`,
  );
  return rows.map(toMcpBook);
}

export async function findBookBySourceUrlFromDb(db: SqlExecutor, url: string): Promise<McpBook | null> {
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE source_url = ? ORDER BY created_at DESC LIMIT 1`,
    [url],
  );
  return rows.length > 0 ? toMcpBook(rows[0]) : null;
}

/**
 * 一本书的纯文本正文：content_raw 是文章 / PDF 的落库处；转写类不写那张表，回落逐句转写
 * （同 lightweightAiService.getSeedTextForBook 的取数口径）。两处都没有就返回空串。
 */
export async function getBookRawTextFromDb(db: SqlExecutor, bookId: string): Promise<string> {
  const rows = await db.select<Array<{ raw_text: string }>>(
    'SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  const raw = rows[0]?.raw_text ?? '';
  if (raw.trim()) return raw;

  const segments = await db.select<Array<{ t: string }>>(
    'SELECT COALESCE(clean_text, text) AS t FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC',
    [bookId],
  );
  return segments.map(row => row.t).filter(Boolean).join('\n');
}

/** 全部主题（同前端 bookService.getAllTopics 的排序，多带一列 summary 给 browse_library 用）。 */
export async function listTopicsFromDb(db: SqlExecutor): Promise<McpTopic[]> {
  const rows = await db.select<Array<{ id: string; name: string; summary: string | null; source: string | null }>>(
    'SELECT id, name, summary, source FROM topics ORDER BY created_at DESC',
  );
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    ...(row.summary ? { summary: row.summary } : {}),
    source: row.source === 'user' ? 'user' : 'ai',
  }));
}

/**
 * 全部书的索引进度。前端逐本查（bookAnalysisService.getBookIndexStates 用 IN 批量），
 * 这里一次拉整张表——书架几百本，状态行也就几百行，比按 id 拼 IN 更省事。
 */
export async function listIndexStatusFromDb(db: SqlExecutor): Promise<McpBookIndexStatus[]> {
  const rows = await db.select<Array<{ book_id: string; embedding_status: string | null; phase1_done: number }>>(
    'SELECT book_id, embedding_status, phase1_done FROM mm_book_status',
  );
  return rows.map(row => ({
    bookId: row.book_id,
    embeddingStatus: row.embedding_status ?? 'pending',
    chunked: Boolean(row.phase1_done),
  }));
}

const CHUNK_COLUMNS = 'p.id, p.book_id, p.chapter_chunk_id, p.seq, p.text, c.chapter_title';

interface ChunkRow {
  id: string;
  book_id: string;
  chapter_chunk_id: string;
  seq: number;
  text: string;
  chapter_title: string | null;
}

function toMcpChunk(row: ChunkRow): McpChunk {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterChunkId: row.chapter_chunk_id,
    seq: row.seq,
    text: row.text,
    ...(row.chapter_title ? { chapterTitle: row.chapter_title } : {}),
  };
}

/** 按 id 取一个段落块（章节标题 JOIN 自 chapter_chunks，同检索侧的取数口径）。 */
export async function findChunkFromDb(db: SqlExecutor, chunkId: string): Promise<McpChunk | null> {
  const rows = await db.select<ChunkRow[]>(
    `SELECT ${CHUNK_COLUMNS} FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
      WHERE p.id = ?`,
    [chunkId],
  );
  return rows.length > 0 ? toMcpChunk(rows[0]) : null;
}

/** 同一章的全部段落块，按 seq 升序 = 原文顺序（idx_paragraph_chunks_chapter 正好覆盖）。 */
export async function listChapterChunksFromDb(db: SqlExecutor, chapterChunkId: string): Promise<McpChunk[]> {
  const rows = await db.select<ChunkRow[]>(
    `SELECT ${CHUNK_COLUMNS} FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
      WHERE p.chapter_chunk_id = ? ORDER BY p.seq`,
    [chapterChunkId],
  );
  return rows.map(toMcpChunk);
}

/** 无头侧的一整套工具依赖：只读工具全部本地执行，不需要 app 在跑。 */
export function createNodeToolDeps(db: SqlExecutor): McpToolDeps {
  const http = createNodeHttp(db);
  const { ports, takeEmbedFailure } = createNodeRetrievalPortsWithProbe(db, http);
  const searchBooks = createNodeSearchBooks(
    ports,
    async () => Boolean(await resolveApiKey(db)),
    takeEmbedFailure,
  );

  return {
    listBooks: () => listBooksFromDb(db),
    listTopics: () => listTopicsFromDb(db),
    listIndexStatus: () => listIndexStatusFromDb(db),
    getBookRawText: bookId => getBookRawTextFromDb(db, bookId),
    findChunk: chunkId => findChunkFromDb(db, chunkId),
    listChapterChunks: chapterChunkId => listChapterChunksFromDb(db, chapterChunkId),
    findBookBySourceUrl: url => findBookBySourceUrlFromDb(db, url),
    searchBooks,
  };
}
