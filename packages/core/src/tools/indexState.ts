/**
 * tools/indexState.ts — mm_book_status → 「这本书现在能不能搜」的唯一翻译处。
 *
 * 口径照抄 app 内的 bookAnalysisService.isBookSearchable：**分块跑完 且 向量化 done/partial**
 * 才算可搜，两侧必须一字不差，否则同一本书在 app 里能搜、经 MCP 却被判成搜不到。
 *
 * 对外只留三态：模型要知道的只有「能搜 / 还在建 / 建坏了」。skipped（没配向量化 Key）、
 * 压根没有状态行（刚导入）这些内部区别一律并进「索引构建中」——它们对模型的行为后果相同
 * （这本书现在搜不到内容），而真到了没 Key 那一步，search_library 自己会报得更清楚。
 */

import type { McpBookIndexStatus } from './types.js';

export type McpIndexState = 'searchable' | 'indexing' | 'failed';

/** 三态的人话标签：出参里直接给这几个字，md 描述里也照这几个字写 */
export const INDEX_STATE_LABEL: Record<McpIndexState, string> = {
  searchable: '可搜',
  indexing: '索引构建中',
  failed: '索引失败',
};

/** 一本书的状态行 → 三态。查不到状态行（刚导入 / 从没跑过索引）按「构建中」。 */
export function indexState(status: McpBookIndexStatus | undefined): McpIndexState {
  if (!status) return 'indexing';
  if (status.embeddingStatus === 'error' || status.embeddingStatus === 'failed') return 'failed';
  if (status.chunked && (status.embeddingStatus === 'done' || status.embeddingStatus === 'partial')) {
    return 'searchable';
  }
  return 'indexing';
}

/** 书 id → 三态。两件工具都要按 id 查，索引表只拉一次。 */
export function indexStateMap(statuses: McpBookIndexStatus[]): Map<string, McpIndexState> {
  return new Map(statuses.map(status => [status.bookId, indexState(status)]));
}
