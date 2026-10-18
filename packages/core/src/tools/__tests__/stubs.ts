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
  McpFeed,
  McpFeedItem,
  McpFeedItemQuery,
  McpSearchResult,
  McpToolDeps,
  McpTopic,
  McpWikiPage,
} from '../types.js';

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

export function feed(patch: Partial<McpFeed> & { id: string }): McpFeed {
  return { title: patch.id, url: `https://${patch.id}.example.com/feed`, ...patch };
}

export function feedItem(patch: Partial<McpFeedItem> & { id: string }): McpFeedItem {
  return { feedId: 'f1', title: patch.id, fetchedAt: 0, status: 'unseen', ...patch };
}

/** 一个照查询条件真筛的 listFeedItems：按 feedId / feedIds / statuses / limit 筛，保持入参顺序（当作已按时间倒序） */
export function feedItemSource(items: readonly McpFeedItem[]): (query: McpFeedItemQuery) => Promise<McpFeedItem[]> {
  return async query => items
    .filter(item => !query.feedId || item.feedId === query.feedId)
    .filter(item => !query.feedIds || query.feedIds.includes(item.feedId))
    .filter(item => !query.statuses || query.statuses.includes(item.status))
    .slice(0, query.limit ?? Infinity);
}

/**
 * 一张 wiki 页面的索引行；标题默认取 rel 的文件名。
 * 由 app 侧算好的派生字段不传就按**只有页头那一半**兜底：主题的资料取 book_ids；
 * 总结 / 概念 / 实体的归属（topicNames）传 topic 时由它补成单元素数组；要测正文 `[[book:]]` 引用那一半就显式传。
 */
export function wikiPage(patch: Partial<McpWikiPage> & { rel: string; topic?: string }): McpWikiPage {
  const { topic, ...rest } = patch;
  const page: McpWikiPage = {
    type: 'concept',
    title: (patch.rel.split('/').pop() ?? '').replace(/\.md$/i, ''),
    ...rest,
  };
  return {
    ...page,
    ...(page.type === 'question' ? { materialBookIds: page.materialBookIds ?? page.bookIds ?? [] } : {}),
    // 总结 / 概念 / 实体属于哪个主题看页头 topic（同 app 侧 pageTopicRels）
    ...(page.type === 'output' || page.type === 'concept' || page.type === 'entity'
      ? { topicNames: page.topicNames ?? (topic ? [topic] : []) }
      : {}),
  };
}

/**
 * 一套什么都没有的依赖，按需覆盖其中几件。
 * app 独有的那几件（拉新、抓全文、发现、目录、wiki 页面）默认**不在**——默认就是「app 没开」那条路，
 * 要测全功能的那条得自己传进来。
 */
export function deps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    uiLanguage: async () => 'zh',
    listBooks: async () => [],
    listTopics: async () => [],
    listIndexStatus: async () => [],
    getBookRawText: async () => '',
    findChunk: async () => null,
    listChapterChunks: async () => [],
    findBookBySourceUrl: async () => null,
    searchBooks: async () => [],
    listFeeds: async () => [],
    listFeedItems: async () => [],
    countFeedUpdates: async () => [],
    findFeedItemsByIdPrefix: async () => [],
    countFeedItems: async () => ({ total: 0, saved: 0 }),
    setFeedItemStatus: async () => {},
    updateFeedItemContent: async () => {},
    listFeedFolders: async () => [],
    listFeedItemsFetchedBetween: async () => [],
    latestFeedItemFetchedAt: async () => null,
    listDigests: async () => [],
    readDigest: async () => null,
    writeDigest: async () => {},
    readTopicIntro: async () => null,
    listResearchTopics: async () => [],
    listTopicSummaries: async () => [],
    ...patch,
  };
}
