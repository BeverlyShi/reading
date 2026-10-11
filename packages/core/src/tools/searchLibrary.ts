/**
 * tools/searchLibrary.ts — search_library 的工具语义层（从 mcpBridgeService.ts 搬）。
 *
 * **已从 MCP 对外清单下架**（2026-09-02）：它建在索引产物上，而 RAG 写侧已断，新书搜出来
 * 一片空。实现与单测原样留着，等 RAG 恢复后重新上架（defs.ts 加回定义、两侧分发加回一行）。
 *
 * 三件事在这一层做完：**范围**（主题 / 点名的书 / 全库）、**索引就绪度**（没建好的书说出来，
 * 不让模型把「还没索引」当成「书里没有」）、**出参裁剪**（含 chunk_id，read_source_context 靠它接力）。
 */

import { bookRef, parseRef } from '../refs.js';
import { asString, asStringArray, clip, countArg, requiredArg } from './args.js';
import { INDEX_STATE_LABEL, indexStateMap, type McpIndexState } from './indexState.js';
import { pick, type Bilingual } from './lang.js';
import { McpToolError, type McpToolDeps } from './types.js';

/** 三态的英文说法（中文照 INDEX_STATE_LABEL） */
const INDEX_STATE_LABEL_EN: Record<McpIndexState, string> = {
  searchable: 'searchable',
  indexing: 'is still being indexed',
  failed: 'failed to index',
};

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
  const lang = await deps.uiLanguage();
  const say = (text: Bilingual) => pick(lang, text);
  const query = requiredArg(args, 'query', 'query', lang);
  const limit = countArg(args.limit, SEARCH_DEFAULT, SEARCH_MAX);
  const books = await deps.listBooks();
  const titles = new Map(books.map(book => [book.id, book.title]));

  // 范围：topic_id 展开成该主题下的所有书，与点名的 book_ids 取并集；都不传即全库
  const topicId = asString(args.topic_id ?? args.topicId).trim();
  const requested = asStringArray(args.book_ids ?? args.bookIds);
  const scope = new Set<string>();
  if (topicId) {
    for (const book of books) if (book.topicId === topicId) scope.add(book.id);
    if (scope.size === 0) {
      throw new McpToolError(say({
        zh: `主题「${topicId}」下没有书，或这个 topic_id 不对，未执行检索。先用 browse_library 确认主题。`,
        en: `Topic "${topicId}" has no books, or this topic_id is wrong; no search was run. Check the topic with browse_library first.`,
      }));
    }
  }
  for (const id of requested) if (titles.has(id)) scope.add(id);
  if (requested.length > 0 && scope.size === 0) {
    throw new McpToolError(say({
      zh: 'book_ids 里没有一个是书库里的书，未执行检索。先用 browse_library 拿到正确的 id。',
      en: 'None of the book_ids are books in the library; no search was run. Get the correct ids with browse_library first.',
    }));
  }
  const inScope = scope.size > 0 ? [...scope] : [...titles.keys()];
  if (inScope.length === 0) {
    throw new McpToolError(say({ zh: '书库里还没有书，无法检索。', en: 'The library has no books yet, so there is nothing to search.' }));
  }

  // 索引没建好的书搜不出任何内容。静默跳过等于让模型拿一个残缺的结果当全部，必须说出来。
  const states = indexStateMap(await deps.listIndexStatus());
  const notReady = inScope.filter(id => (states.get(id) ?? 'indexing') !== 'searchable');
  const warning = notReady.length > 0
    ? say({
      zh: `注意：${notReady
        .map(id => `《${titles.get(id) ?? id}》${INDEX_STATE_LABEL[states.get(id) ?? 'indexing']}`)
        .join('、')}，本次结果不含它们的内容。`,
      en: `Note: ${notReady
        .map(id => `"${titles.get(id) ?? id}" ${INDEX_STATE_LABEL_EN[states.get(id) ?? 'indexing']}`)
        .join('; ')}. These results do not include their content.`,
    })
    : '';
  const bookIds = inScope.filter(id => !notReady.includes(id));
  if (bookIds.length === 0) {
    // 一本就绪的书都没有：给空 passages 会被读成「书里没有」，所以本次不检索，直接把话说清楚
    throw new McpToolError(say({
      zh: `${warning}本次没有执行检索——这不代表书里没有相关内容，等索引建好再搜，或如实告诉用户。`,
      en: `${warning} No search was run this time. That does not mean the books lack relevant content; `
        + 'search again once indexing is done, or tell the user plainly.',
    }));
  }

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
      // 缺 chunk_id 是取数接线的 bug（宿主没把段落 id 带出来），不是数据的正常形态：
      // 静默省掉字段只会让模型拿着一堆读不了上下文的命中干瞪眼，宁可当场炸出来。
      if (!book.chunkId) {
        throw new Error(
          `检索命中缺 chunk_id（《${book.bookTitle}》），取数接线有问题：`
          + 'searchBooks 必须把 paragraph_chunks.id 带进 book.chunkId。',
        );
      }
      return {
        rank: index + 1,
        chunk_id: book.chunkId,
        book_id: parsed?.id ?? book.bookRef,
        book_title: book.bookTitle,
        ...(book.chapterTitle ? { chapter: book.chapterTitle } : {}),
        text: clip(result.snippet),
        // 没有可定位的 CFI 的命中不能当出处引用（同 agent 侧 citable 的口径）
        quotable: result.citable,
      };
    });

  // 警告排在最前：这一条要先被读到，才不会拿着残缺的范围下结论
  return {
    ...(warning ? { warning } : {}),
    query,
    searched_books: bookIds.length,
    passages,
  };
}
