/**
 * tools/listBooks.ts — list_books 的工具语义层（从 mcpBridgeService.ts 搬）。
 */

import { asString, countArg, isoTime } from './args.js';
import { matchBooks } from './matchBooks.js';
import type { McpBook, McpToolDeps } from './types.js';

/** 书目列表的默认 / 最大条数：书架可能几百本，全列回去等于把书架灌进 Claude 的上下文 */
const LIST_BOOKS_DEFAULT = 20;
const LIST_BOOKS_MAX = 50;

interface BookView {
  id: string;
  title: string;
  author?: string;
  type: string;
  source_url?: string;
  imported_at?: string;
  topic_id?: string;
}

function bookView(book: McpBook): BookView {
  return {
    id: book.id,
    title: book.title,
    ...(book.author ? { author: book.author } : {}),
    type: book.format,
    ...(book.sourceUrl ? { source_url: book.sourceUrl } : {}),
    ...(isoTime(book.createdAt) ? { imported_at: isoTime(book.createdAt) } : {}),
    ...(book.topicId ? { topic_id: book.topicId } : {}),
  };
}

/**
 * 查书库：给 query 就走 find_books 那把尺子（matchBooks：全词命中优先，落空降级任一词），
 * 不给就按导入时间倒序列最近的几本。
 */
export async function listBooks(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const query = asString(args.query).trim();
  const limit = countArg(args.limit, LIST_BOOKS_DEFAULT, LIST_BOOKS_MAX);
  const books = await deps.listBooks();

  let picked: McpBook[];
  if (query) {
    const hits = new Set(
      matchBooks(query, books.map(book => ({
        bookId: book.id,
        title: book.title,
        ...(book.author ? { author: book.author } : {}),
      }))).map(hit => hit.bookId),
    );
    picked = books.filter(book => hits.has(book.id));
  } else {
    picked = [...books].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }

  return {
    total: books.length,
    matched: picked.length,
    books: picked.slice(0, limit).map(bookView),
  };
}
