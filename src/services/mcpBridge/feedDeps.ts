/**
 * mcpBridge/feedDeps.ts — 订阅与信息速递那几件工具（check_feeds / manage_feeds、edit_page 的速递）的
 * 生产取数与写入依赖。分发与回执仍在 mcpBridgeService.ts。
 *
 * 订阅与速递一律经契约的 feeds.* / digests.*（getApi()），这里不碰 store、不写 SQL；
 * 写入后由 handler 发 feed / feedFolder / feedItems / digest 变更，订阅页与速递页订阅变更自己重读。
 */

import { McpToolError, isDigestDate, type McpToolDeps } from '@reading/core/tools';
import { getApi } from '../api';
import { wikiIndexNow, wikiRoot } from './shared';

const api = () => getApi();

/** 页头 relations.parent 的一项 → 主题名（去 [[ ]] 与别名） */
const parentName = (raw: string) => raw.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim();

/** 订阅与速递那几件依赖（拼进 productionMcpToolDeps） */
export const feedMcpToolDeps = {
  // 订阅
  listFeeds: () => api().call('feeds.list', {}),
  listFeedItems: query => api().call('feeds.items', query),
  countFeedUpdates: (todayStart, todayEnd) => api().call('feeds.counts', { todayStart, todayEnd }),
  findFeedItemsByIdPrefix: prefix => api().call('feeds.itemsByIdPrefix', { prefix }),
  countFeedItems: feedId => api().call('feeds.countItems', { feedId }),
  setFeedItemStatus: async (itemId, status) => {
    await api().call('feeds.setItemsStatus', { itemIds: [itemId], status });
  },
  updateFeedItemContent: async (itemId, contentHtml) => {
    await api().call('feeds.setItemContent', { itemId, contentHtml });
  },
  listFeedFolders: () => api().call('feeds.folders', {}),
  listFeedItemsFetchedBetween: (start, end) =>
    api().call('feeds.items', { since: start, until: end, byFetchedAt: true }),
  latestFeedItemFetchedAt: () => api().call('feeds.latestFetchedAt', {}),

  // 信息速递：速递文件走 digests.*；主题介绍、研究主题与主题总结属于主题领域（任务 14 改走 topics.*）
  listDigests: () => api().call('digests.list', {}),
  readDigest: date => api().call('digests.read', { date }),
  writeDigest: async (date, text) => {
    // i18n-exception: 返回给 Claude 的 MCP 结果
    if (!isDigestDate(date)) throw new McpToolError(`速递日期「${date}」不是 YYYY-MM-DD。`);
    await api().call('digests.write', { date, text });
  },
  readTopicIntro: async () => (await import('../topics/topicIntro')).readTopicIntro(await wikiRoot()),
  listResearchTopics: async () => (await wikiIndexNow()).byType.question.map(page => page.title),
  listTopicSummaries: async () => (await wikiIndexNow()).byType.output.map(page => ({
    title: page.title,
    topics: page.topic ? [parentName(page.topic)].filter(Boolean) : [],
  })),
  // 限时拉新：拉不完就按库里现有的答，别把模型晾在那里等一个慢源
  refreshDueFeeds: async timeoutMs => {
    await api().call('feeds.refreshDue', { timeoutMs });
  },
  fetchFullContent: url => api().call('feeds.fetchFullContent', { url }),
  discoverFeed: target => api().call('feeds.discover', { target }),
  followFeed: (url, folderId) => api().call('feeds.follow', { url, ...(folderId !== undefined ? { folderId } : {}) }),
  // 删源连带删条目、已收录的资料不动（立即删除；app 内取消订阅走带撤销窗口的 unsubscribeFeeds）
  unfollowFeed: async feedId => {
    await api().call('feeds.unfollow', { feedId });
  },
  updateFeeds: async (feedIds, patch) => {
    await api().call('feeds.update', { feedIds, patch });
  },
  createFeedFolder: name => api().call('feeds.createFolder', { name }),
  renameFeedFolder: async (folderId, name) => {
    await api().call('feeds.renameFolder', { folderId, name });
  },
  deleteFeedFolder: async folderId => {
    await api().call('feeds.deleteFolder', { folderId });
  },
  setFeedItemsStatus: async (itemIds, status) => {
    if (!itemIds.length) return;
    await api().call('feeds.setItemsStatus', { itemIds, status });
  },
  listFeedDirectory: () => api().call('feeds.directory', {}),
} satisfies Partial<McpToolDeps>;
