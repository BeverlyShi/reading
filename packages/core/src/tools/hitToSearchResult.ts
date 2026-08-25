/**
 * tools/hitToSearchResult.ts — 检索命中 → 检索结果**共有字段**的唯一映射。
 *
 * 无头侧（node/searchBooks.ts）与 app 侧（agentV2/research/tools/searchBooks.ts）此前各手搬
 * 一份同样的字段：bookRef/bookTitle/chapterTitle/chunkId/citable。各搬一份的代价是任一侧漏一个
 * 字段都无声——无头侧就漏过 chunkId，出参里每条命中都没有 chunk_id，read_source_context 的
 * 上下文接力整条断掉，没人发现（见 types.ts McpSearchResult.chunkId 的注释）。共有字段只在这里
 * 写一遍，两侧各自的私货（app 的预算摘录 snippet / coverage / CFI 等）留在各自那边。
 */

import { bookRef } from '../refs.js';
import type { McpSearchResult } from './types.js';

/**
 * 两侧命中类型（core RetrievalHit / app SemanticSearchHit）的结构化最小交集——
 * 只声明映射真正读到的字段，让两侧不加适配代码就能直接把 hit 传进来。
 * chapterTitle 在 core 侧长在 chunk 上（ChunkRow 由 JOIN 带出），app 侧长在 hit 上，
 * 两处都接受，hit 级优先。
 */
export interface SearchHitLike {
  chunk: {
    id: string;
    bookId: string;
    text: string;
    /** 两侧的行类型都是 `string | null`（未定位的旧数据落 null），故不能只收 undefined */
    cfiStart?: string | null;
    chapterTitle?: string;
  };
  chapterTitle?: string;
}

/** 出参把 book 收窄为必有——映射必产出 book，调用方不用判空 */
export type McpSearchResultWithBook = McpSearchResult & { book: NonNullable<McpSearchResult['book']> };

export function hitToSearchResult(
  hit: SearchHitLike,
  bookTitles: Map<string, string>,
): McpSearchResultWithBook {
  const { chunk } = hit;
  const bookTitle = bookTitles.get(chunk.bookId) ?? chunk.bookId;
  const chapterTitle = hit.chapterTitle ?? chunk.chapterTitle;
  return {
    snippet: chunk.text,
    // 缺 cfiStart 的 chunk 定位不到原文（app 侧也拼不出合法 BookEvidence.locator），
    // 只能供判断不能当出处——两侧同一口径，只写这一遍
    citable: Boolean(chunk.cfiStart),
    book: {
      bookRef: bookRef(chunk.bookId),
      bookTitle,
      // 段落块 id 必须带出：read_source_context 只认它，丢了这一个字段整条接力就断
      chunkId: chunk.id,
      ...(chapterTitle ? { chapterTitle } : {}),
    },
  };
}
