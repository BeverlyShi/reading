/**
 * node/deps.ts — 无头侧的取数实现（McpToolDeps 的 Node 接线）。
 *
 * SQL 与前端逐条对照：listBooks ↔ bookService.getAllBooks、listProjects ↔
 * projectService.listProjects、loadCardDocs ↔ canvas/cardDocs.listCardDocs、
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
import type { McpBook, McpCanvasScope, McpCardDoc, McpProjectRef, McpToolDeps } from '../tools/types.js';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  format: string;
  source_url: string | null;
  created_at: number;
  topic_id: string | null;
}

const BOOK_COLUMNS = 'id, title, author, format, source_url, created_at, topic_id';

function toMcpBook(row: BookRow): McpBook {
  return {
    id: row.id,
    title: row.title,
    ...(row.author ? { author: row.author } : {}),
    format: row.format,
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    createdAt: row.created_at,
    topicId: row.topic_id,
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
 * 活项目列表（is_deleted=0）+ 各自的成员书。
 * 前端逐项目查一次 getProjectBookIds（N+1），这里一次拉回整张 project_books 再内存分组——
 * 结果完全相同（每个项目的成员按 added_at 升序），只是少了 N 次往返。
 */
export async function listProjectsFromDb(db: SqlExecutor): Promise<McpProjectRef[]> {
  const rows = await db.select<Array<{ id: string; name: string; source_topic_id: string | null }>>(
    'SELECT id, name, source_topic_id FROM projects WHERE is_deleted = 0 ORDER BY updated_at DESC',
  );
  const members = await db.select<Array<{ project_id: string; book_id: string }>>(
    'SELECT project_id, book_id FROM project_books ORDER BY added_at',
  );
  const byProject = new Map<string, string[]>();
  for (const row of members) {
    const list = byProject.get(row.project_id);
    if (list) list.push(row.book_id);
    else byProject.set(row.project_id, [row.book_id]);
  }
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    sourceTopicId: row.source_topic_id,
    sourceBookIds: byProject.get(row.id) ?? [],
  }));
}

/** 某画布范围下的写作卡片（created_at 升序 = 先建的排前面，同 listCardDocs）。 */
export async function listCardDocsFromDb(db: SqlExecutor, scope: McpCanvasScope): Promise<McpCardDoc[]> {
  const rows = await db.select<Array<{ id: string; title: string; doc_json: string; updated_at: number }>>(
    'SELECT id, title, doc_json, updated_at FROM canvas_cards WHERE scope_kind = ? AND scope_id = ? ORDER BY created_at',
    [scope.kind, scope.id],
  );
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    docJson: row.doc_json,
    updatedAt: row.updated_at,
  }));
}

/** 无头侧的一整套工具依赖：三件只读工具全部本地执行，不需要 app 在跑。 */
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
    listProjects: () => listProjectsFromDb(db),
    loadCardDocs: scope => listCardDocsFromDb(db, scope),
    findBookBySourceUrl: url => findBookBySourceUrlFromDb(db, url),
    searchBooks,
  };
}
