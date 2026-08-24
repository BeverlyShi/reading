/**
 * node/searchBooks.ts — 无头侧的跨书检索（search_library 的取数口）。
 *
 * 与 app 内 agentV2/research/tools/searchBooks.ts 的分工：那一份是**研究会话**的检索适配层，
 * 除了召回还要记 trace、算 coverage、分配 resultRef 与证据别名——那些是 app 内 agent 的账本
 * 机制，对外 MCP 一件都用不上。这里只做「多书召回 → 检索核心 → 合并排序 → 截断」，产出
 * 直接是工具层要的形状。
 *
 * 召回本身**与 app 完全同源**：同一个 searchSimilarChunksCore / searchAcrossBooksCore、
 * 同一组阈值常量、同一个 topK、同样开精排，故同一个 query 两侧命中的 chunk 与排序一致。
 */

import {
  searchAcrossBooksCore,
  searchSimilarChunksCore,
} from '../retrieval/pipeline.js';
import { bookRef } from '../refs.js';
import { McpToolError, type McpSearchInput, type McpSearchResult } from '../tools/types.js';
import type { RetrievalPorts } from '../retrieval/ports.js';

/**
 * 每本书取几段。与 app 内 agentV2 research/limits.ts 的 BOOK_SEARCH_TOP_K 同值——
 * 两侧必须一致，否则跨书合并时每本的候选数不同，排序会漂。
 */
const BOOK_SEARCH_TOP_K = 6;

export type NodeSearchBooks = (input: McpSearchInput) => Promise<McpSearchResult[]>;

/**
 * @param ports    检索端口（见 createNodeRetrievalPorts）
 * @param hasKey   取不到向量化 Key 时返回 false：检索核心遇 embed 失败会静默降级成空结果，
 *                 而「配置没做」与「书里真没有」对模型是天差地别的两件事，必须说出来。
 */
export function createNodeSearchBooks(
  ports: RetrievalPorts,
  hasKey: () => Promise<boolean>,
  takeEmbedFailure: () => Error | null = () => null,
): NodeSearchBooks {
  return async input => {
    const bookIds = input.searchableBookIds;
    if (bookIds.length === 0) return [];

    if (!(await hasKey())) {
      throw new McpToolError(
        '未配置向量化 Key（siliconflow-proxy），无法做语义检索。'
        + '请在 Reading app 的「设置 → API 设置」里填入 Key（无头模式从同一个系统钥匙串读取），'
        + '或为本进程设置环境变量 READING_PROXY_TOKEN。本次没有检索，不要把空结果当成「书里没有」。',
      );
    }

    const query = input.action.query;
    const hits = bookIds.length === 1
      ? await searchSimilarChunksCore(ports, bookIds[0], query, BOOK_SEARCH_TOP_K, { rerank: true })
      : await searchAcrossBooksCore(ports, bookIds, query, BOOK_SEARCH_TOP_K, { rerank: true });

    // 同一 chunk 可能被跨书合并重复带回，按 book+chunk 去重（同 app 侧按 resultRef 去重）
    const seen = new Set<string>();
    const results: McpSearchResult[] = [];
    for (const hit of hits) {
      const { chunk } = hit;
      const key = `${chunk.bookId}#${chunk.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bookTitle = input.bookTitles.get(chunk.bookId) ?? chunk.bookId;
      results.push({
        snippet: chunk.text,
        // 缺 cfiStart 的 chunk 定位不到原文，只能供判断不能当出处（同 app 侧 citable 口径）
        citable: Boolean(chunk.cfiStart),
        book: {
          bookRef: bookRef(chunk.bookId),
          bookTitle,
          // 段落块 id 必须带出：read_source_context 只认它，丢了这一个字段整条接力就断
          chunkId: chunk.id,
          ...(hit.chunk.chapterTitle ? { chapterTitle: hit.chunk.chapterTitle } : {}),
        },
      });
    }
    // 零命中要分清是「书里真没有」还是「语义检索压根没跑成」：后者必须说出来，
    // 否则模型会拿着一个假的空结果把结论说死。
    const failure = takeEmbedFailure();
    if (results.length === 0 && failure) {
      throw new McpToolError(
        `语义检索没能跑起来（${failure.message}），本次没有真正检索书库。`
        + '这不代表书里没有相关内容——请把这个情况告诉用户，不要按「没找到」作答。',
      );
    }

    return results;
  };
}
