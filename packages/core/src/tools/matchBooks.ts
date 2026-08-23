/**
 * tools/matchBooks.ts — 书名/作者关键词 → 命中的书（原 agentV2/agent/toolRuntime.ts）。
 *
 * app 内 agent 的 find_books 与对外 MCP 的 list_books 用的是同一把尺子，故只留一份实现，
 * 两侧各自 import。纯函数，无 IO。
 */

/** 参与匹配的一本书（书名/作者是给模型看的语境，bookId 是工具参数的取值域） */
export interface MatchableBook {
  bookId: string;
  title: string;
  author?: string;
}

/** find_books 单次最多列几本：书架可能有几百本，全列回去等于把被截断的清单原样灌回上下文 */
export const FIND_BOOKS_MAX_HITS = 10;

/**
 * 书名/作者关键词 → 命中的书。纯函数，导出供单测。
 *
 * 两档匹配而不是一档：模型多半会把它记得的整串抄进来（「余华 活着」「许三观 卖血」），
 * 全词命中（AND）最准，所以先按 AND 找；一个词写错就整体落空，那时降级到任一词命中（OR）
 * 再试一次——查书目查空是最难自救的失败（模型只能凭空猜书名），宁可多给几条让它自己挑。
 */
export function matchBooks<T extends MatchableBook>(query: string, books: readonly T[]): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const haystack = (book: T) => `${book.title} ${book.author ?? ''}`.toLowerCase();
  const all = books.filter(book => {
    const text = haystack(book);
    return words.some(word => text.includes(word));
  });
  const and = all.filter(book => {
    const text = haystack(book);
    return words.every(word => text.includes(word));
  });
  const hits = and.length > 0 ? and : all;
  return hits.slice(0, FIND_BOOKS_MAX_HITS);
}
