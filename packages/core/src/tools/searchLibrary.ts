/**
 * tools/searchLibrary.ts — search_library 的工具语义层（从 mcpBridgeService.ts 搬）。
 */

import { bookRef, parseRef } from '../refs.js';
import { asStringArray, clip, countArg, requiredArg } from './args.js';
import { McpToolError, type McpToolDeps } from './types.js';

/** 检索段落的默认 / 最大条数 */
const SEARCH_DEFAULT = 10;
const SEARCH_MAX = 20;

/**
 * 跨书语义检索：直接走 search_book 的生产执行体（向量召回 + 精排 + 结构邻接扩展），
 * 只是不登记证据——MCP 这一侧没有研究会话，别名与登记簿都无从谈起。
 */
let searchOrdinal = 0;

export async function searchLibrary(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const query = requiredArg(args, 'query', 'query');
  const limit = countArg(args.limit, SEARCH_DEFAULT, SEARCH_MAX);
  const books = await deps.listBooks();
  const titles = new Map(books.map(book => [book.id, book.title]));

  const requested = asStringArray(args.book_ids ?? args.bookIds);
  const bookIds = requested.length > 0 ? requested.filter(id => titles.has(id)) : [...titles.keys()];
  if (requested.length > 0 && bookIds.length === 0) {
    throw new McpToolError('book_ids 里没有一个是书库里的书，未执行检索。先用 list_books 拿到正确的 id。');
  }
  if (bookIds.length === 0) throw new McpToolError('书库里还没有书，无法检索。');

  searchOrdinal += 1;
  const results = await deps.searchBooks({
    action: {
      actionId: `mcp_${Date.now()}_${searchOrdinal}`,
      // MCP 侧没有「研究问题」这个概念，questionId 只是满足 SearchAction 形状的占位值
      questionId: 'mcp',
      source: 'book',
      query,
      targetRefs: bookIds.map(bookRef),
    },
    searchableBookIds: bookIds,
    bookTitles: titles,
  });

  const passages = results
    .filter(result => result.book)
    .slice(0, limit)
    .map((result, index) => {
      const book = result.book!;
      const parsed = parseRef(book.bookRef);
      return {
        rank: index + 1,
        book_id: parsed?.id ?? book.bookRef,
        book_title: book.bookTitle,
        ...(book.chapterTitle ? { chapter: book.chapterTitle } : {}),
        text: clip(result.snippet),
        // 没有可定位的 CFI 的命中不能当出处引用（同 agent 侧 citable 的口径）
        quotable: result.citable,
      };
    });

  return { query, searched_books: bookIds.length, passages };
}
