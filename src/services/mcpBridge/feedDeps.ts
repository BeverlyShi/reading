/**
 * mcpBridge/feedDeps.ts — 订阅与信息速递那几件工具（check_feeds / manage_feeds、edit_page 的速递）的
 * 生产取数与写入依赖。从 mcpBridgeService.ts 原样搬出（2026-12 拆分，行为不变）；分发与回执仍在
 * mcpBridgeService.ts。取数模块一律动态 import，理由同那里的 productionMcpToolDeps。
 */

import {
  McpToolError,
  DIGEST_DIR,
  digestRel,
  isDigestDate,
  parseDigestFile,
  type McpDigestEntry,
  type McpToolDeps,
} from '@reading/core/tools';
import { DIGEST_WRITTEN_EVENT } from '../digest/digestFile';
import { wikiIndexNow, wikiRoot } from './shared';

// ── 信息速递 ───────────────────────────────────────────────────────────────

/** 一天的速递全文；文件不在返回 null（读失败但文件在树上的照常抛，同 topicIntro.readTopicIntro） */
async function readDigestText(root: string, date: string): Promise<string | null> {
  const wiki = await import('../wiki/wikiService');
  const rel = digestRel(date);
  try {
    return await wiki.readFile(root, rel);
  } catch (e) {
    const tree = await wiki.listTree(root).catch(() => null);
    if (!tree || tree.some(entry => entry.relPath === rel)) throw e;
    return null;
  }
}

/** 全部速递的日期与页头：列树挑出 digests/YYYY-MM-DD.md，逐份读页头 */
async function listDigestEntries(root: string): Promise<McpDigestEntry[]> {
  const wiki = await import('../wiki/wikiService');
  const dates = (await wiki.listTree(root))
    .map(entry => new RegExp(`^${DIGEST_DIR}/(\\d{4}-\\d{2}-\\d{2})\\.md$`).exec(entry.relPath)?.[1])
    .filter((date): date is string => !!date && isDigestDate(date))
    .sort();
  const entries: McpDigestEntry[] = [];
  for (const date of dates) {
    entries.push({ date, meta: parseDigestFile(await wiki.readFile(root, digestRel(date)), date).meta });
  }
  return entries;
}

/** 速递落盘：目录不在先建（不在骨架里），写完告诉正开着它的编辑器与订阅页 */
export async function writeDigestFile(root: string, date: string, text: string): Promise<void> {
  // i18n-exception: 返回给 Claude 的 MCP 结果
  if (!isDigestDate(date)) throw new McpToolError(`速递日期「${date}」不是 YYYY-MM-DD。`);
  const wiki = await import('../wiki/wikiService');
  await wiki.ensureDir(root, DIGEST_DIR);
  await wiki.writeFile(root, digestRel(date), text);
  (await import('../../stores/wikiStore')).useWikiStore.getState().noteExternalWrite(digestRel(date));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(DIGEST_WRITTEN_EVENT, { detail: { date } }));
  }
}

/** 页头 relations.parent 的一项 → 主题名（去 [[ ]] 与别名） */
const parentName = (raw: string) => raw.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim();

/** 订阅与速递那几件依赖（拼进 productionMcpToolDeps） */
export const feedMcpToolDeps = {
  // 订阅：取数走 feedRepo，会改动 UI 能看见的东西的那几件走 inboxStore（否则 app 里的
  // 列表与蓝点还停在改之前的样子，用户看到的和 Claude 说的对不上）
  listFeeds: async () => (await import('../feed/feedRepo')).listFeeds(),
  listFeedItems: async query => (await import('../feed/feedRepo')).searchItems(query),
  countFeedUpdates: async (todayStart, todayEnd) =>
    (await import('../feed/feedRepo')).countUpdatesByFeed(todayStart, todayEnd),
  findFeedItemsByIdPrefix: async prefix =>
    (await import('../feed/feedRepo')).findItemsByIdPrefix(prefix),
  countFeedItems: async feedId => (await import('../feed/feedRepo')).countItemsByFeed(feedId),
  setFeedItemStatus: async (itemId, status) => {
    await (await import('../feed/feedRepo')).setItemStatus(itemId, status);
    const { useInboxStore } = await import('../../stores/inboxStore');
    await useInboxStore.getState().loadItems();
    await useInboxStore.getState().refreshUnseenToday();
  },
  updateFeedItemContent: async (itemId, contentHtml) =>
    (await import('../feed/feedRepo')).updateItemContent(itemId, contentHtml),
  listFeedFolders: async () => (await (await import('../feed/feedRepo')).listFolders())
    .map(folder => ({ id: folder.id, name: folder.name, position: folder.sortOrder })),
  listFeedItemsFetchedBetween: async (start, end) =>
    (await import('../feed/feedRepo')).listItemsFetchedBetween(start, end),
  latestFeedItemFetchedAt: async () => (await import('../feed/feedRepo')).latestFetchedAt(),

  // 信息速递：速递与主题介绍是 wiki 根下不进索引的普通文件，读写走 wikiService；
  // 研究主题与主题总结取自 wiki 索引（主题 = question 页，主题总结 = output 页）
  listDigests: async () => listDigestEntries(await wikiRoot()),
  readDigest: async date => readDigestText(await wikiRoot(), date),
  writeDigest: async (date, text) => writeDigestFile(await wikiRoot(), date, text),
  readTopicIntro: async () => (await import('../topics/topicIntro')).readTopicIntro(await wikiRoot()),
  listResearchTopics: async () => (await wikiIndexNow()).byType.question.map(page => page.title),
  listTopicSummaries: async () => (await wikiIndexNow()).byType.output.map(page => ({
    title: page.title,
    topics: page.topic ? [parentName(page.topic)].filter(Boolean) : [],
  })),
  // 限时拉新：拉不完就按库里现有的答，别把模型晾在那里等一个慢源
  refreshDueFeeds: async timeoutMs => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    await Promise.race([
      useInboxStore.getState().refreshNow(),
      new Promise<void>(resolve => { setTimeout(resolve, timeoutMs); }),
    ]);
  },
  fetchFullContent: async url => (await import('../feed/fetchFullContent')).fetchFullContent(url),
  discoverFeed: async target => (await import('../feed/discoverFeed')).discoverFeed(target),
  followFeed: async (feedUrl, folderId) => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    const feed = await useInboxStore.getState().addFeed(feedUrl, folderId ?? null);
    const { total } = await (await import('../feed/feedRepo')).countItemsByFeed(feed.id);
    return { feedId: feed.id, title: feed.title, siteUrl: feed.siteUrl, itemCount: total };
  },
  // 删源连带删条目、已收录的资料不动；走立即删除的 deleteFeed（app 内取消订阅走带撤销窗口的 unsubscribeFeeds）
  unfollowFeed: async feedId => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    await useInboxStore.getState().deleteFeed(feedId);
  },
  // 改设置、分类、条目状态：一律走 inboxStore（同 app 里的那几个按钮），侧栏、列表与蓝点跟着变
  updateFeeds: async (feedIds, patch) => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    const store = useInboxStore.getState();
    if (patch.paused !== undefined) await store.setFeedsEnabled(feedIds, !patch.paused);
    if (patch.folderId !== undefined) await store.setFeedsFolder(feedIds, patch.folderId);
    const fields = {
      ...(patch.intervalMin !== undefined ? { intervalMin: patch.intervalMin } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
    };
    if (Object.keys(fields).length) for (const feedId of feedIds) await store.updateFeed(feedId, fields);
  },
  createFeedFolder: async name => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    const folder = await useInboxStore.getState().createFolder(name);
    return { id: folder.id, name: folder.name, position: folder.sortOrder };
  },
  renameFeedFolder: async (folderId, name) => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    await useInboxStore.getState().renameFolder(folderId, name);
  },
  deleteFeedFolder: async folderId => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    await useInboxStore.getState().deleteFolder(folderId);
  },
  setFeedItemsStatus: async (itemIds, status) => {
    const { useInboxStore } = await import('../../stores/inboxStore');
    await useInboxStore.getState().setItemsStatus(itemIds, status);
    await useInboxStore.getState().refreshUnseenToday();
  },
  listFeedDirectory: async () => {
    const { loadFeedDirectory } = await import('../feed/directory');
    return loadFeedDirectory().categories.flatMap(category =>
      category.feeds.map(feed => ({
        category: category.title,
        title: feed.title,
        url: feed.url,
        desc: feed.desc,
      })));
  },
} satisfies Partial<McpToolDeps>;
