/**
 * tools/__tests__/stubs.ts — 工具语义层的取数桩。
 *
 * 工具本身不碰数据库（取数一律由 McpToolDeps 注入），所以单测只需喂形状对的假数据，
 * 断言的是**出参语义**：字段名、警告文案、边界处理——那才是发给模型的东西。
 */

import type {
  McpBook,
  McpBookIndexStatus,
  McpChunk,
  McpSearchResult,
  McpToolDeps,
  McpTopic,
} from '../types.js';
import {
  PRESENTATION_SCHEMA_VERSION,
  aspectState,
  buildCanvasPresentationState,
  buildPresentationCatalog,
} from '../../presentation/index.js';

export function book(patch: Partial<McpBook> & { id: string }): McpBook {
  return { title: patch.id, format: 'epub', createdAt: 0, topicId: null, ...patch };
}

export function topic(patch: Partial<McpTopic> & { id: string }): McpTopic {
  return { name: patch.id, source: 'ai', ...patch };
}

export function status(bookId: string, embeddingStatus: string, chunked = true): McpBookIndexStatus {
  return { bookId, embeddingStatus, chunked };
}

export function chunk(patch: Partial<McpChunk> & { id: string }): McpChunk {
  return { bookId: 'b1', chapterChunkId: 'ch1', seq: 0, text: '正文', ...patch };
}

export function hit(patch: Partial<McpSearchResult> = {}): McpSearchResult {
  return {
    snippet: '人是为活着本身而活着的。',
    citable: true,
    book: { bookRef: 'book:b1', bookTitle: '活着', chapterTitle: '第三章', chunkId: 'c1' },
    ...patch,
  };
}

/** 一套什么都没有的依赖，按需覆盖其中几件 */
export function deps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    listBooks: async () => [],
    listTopics: async () => [],
    listIndexStatus: async () => [],
    findChunk: async () => null,
    listChapterChunks: async () => [],
    listProjects: async () => [],
    loadCardDocs: async () => [],
    findBookBySourceUrl: async () => null,
    searchBooks: async () => [],
    readOutline: async () => ({ snapshot: { nodes: [], links: [] }, latestVersion: null }),
    inspectCanvasPresentation: async topicId => ({
      schema_version: PRESENTATION_SCHEMA_VERSION,
      topic_id: topicId,
      outline_version: 1,
      catalog: buildPresentationCatalog(),
      state: buildCanvasPresentationState({
        topic_id: topicId,
        outline_version: 1,
        presentation_version: null,
        is_empty: true,
        style_state: aspectState(null),
        regions: [], cards: [], blocks: [],
        unmanaged_summary: { free_regions: 0, free_cards: 0, user_blocks: 0 },
      }),
    }),
    ...patch,
  };
}
