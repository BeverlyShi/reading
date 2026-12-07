/**
 * feeds.* / digests.* 的进程内实现（过渡期，任务 13）。
 *
 * 订阅数据一律从这里进出：读写走 feed/feedRepo 与 wikiService，写完在同一个批次里发 feed / feedFolder /
 * feedItems / digest 变更（取代原来的 reading:digest-written 窗口事件与「工具直接调 inboxStore」）。
 * 本文件不碰订阅相关的 store（wiki 根除外，见 wikiRoot）：订阅页（inboxStore）与速递页订阅这些变更自己重读。
 * 任务 6 的服务进程就绪后，由服务里的正式实现替换本文件，调用方不动。
 */
import {
  DIGEST_DIR,
  digestRel,
  isDigestDate,
  parseDigestFile,
  type McpDigestEntry,
  type McpFeedFolder,
} from '@reading/core/tools';
import { ApiError, type Change, type ChangeBus, type HandlerContext, type PartialHandlers } from '@reading/core/api';
import * as feedRepo from '@/services/feed/feedRepo';
import type { FeedFolder } from '@/services/feed/types';
// wiki 根：服务进程就绪前仍取界面当前打开的那个（任务 6 起由服务自己持有）
import { wikiRoot } from '@/services/mcpBridge/shared';

/** 新建分类没给名字（或只给了空白）时的默认名（同 inboxStore） */
const DEFAULT_FOLDER_NAME = '未命名分类'; // i18n-exception: 默认分类名写进数据库

// ── 拉新 ────────────────────────────────────────────────────────────────────
//
// 调度器（并发上限、14 天归档）现在还归订阅页的 store 管，它在 init 时把「跑一轮到期的源」登记到这里；
// 服务进程就绪后调度器搬进服务，这个登记口随之去掉。

let refresher: (() => Promise<void>) | null = null;

/** 登记「把到期的源拉一遍」；返回注销函数 */
export function registerFeedRefresher(run: () => Promise<void>): () => void {
  refresher = run;
  return () => { if (refresher === run) refresher = null; };
}

// ── 速递 ────────────────────────────────────────────────────────────────────

/** 一天的速递全文；文件不在返回 null（读失败但文件在树上的照常抛，同 topicIntro.readTopicIntro） */
async function readDigestText(root: string, date: string): Promise<string | null> {
  const wiki = await import('@/services/wiki/wikiService');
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
  const wiki = await import('@/services/wiki/wikiService');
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

// ── 工具 ────────────────────────────────────────────────────────────────────

const toMcpFolder = (folder: FeedFolder): McpFeedFolder => ({ id: folder.id, name: folder.name, position: folder.sortOrder });

/** 一批条目 → 按所属源分组（变更的 key 是源）；查不到的条目跳过 */
async function itemsByFeed(itemIds: string[]): Promise<Map<string, string[]>> {
  const wanted = new Set(itemIds);
  const groups = new Map<string, string[]>();
  for (const id of wanted) {
    const item = (await feedRepo.findItemsByIdPrefix(id)).find(i => i.id === id);
    if (!item) continue;
    groups.set(item.feedId, [...(groups.get(item.feedId) ?? []), id]);
  }
  return groups;
}

const feedItemsChanges = (groups: Map<string, string[]>): Change[] =>
  [...groups].map(([feedId, ids]) => ({ entity: 'feedItems', op: 'upsert', key: feedId, itemIds: ids }));

export function createFeedHandlers(bus: ChangeBus): PartialHandlers {
  const publish = (ctx: HandlerContext, changes: Change[]) => bus.publish(ctx.origin, ctx.requestId, changes);

  return {
    // ── 查询 ──
    'feeds.list': async () => feedRepo.listFeeds(),
    'feeds.folders': async () => (await feedRepo.listFolders()).map(toMcpFolder),
    'feeds.items': async ({ byFetchedAt, ...query }) => {
      // 速递素材窗口：按到达时间、不限状态、到达时间升序（与无头侧 listFeedItemsFetchedBetweenFromDb 同一句）
      if (byFetchedAt) {
        if (query.since === undefined || query.until === undefined) {
          // i18n-exception: 给调用方的错误说明
          throw new ApiError('invalid_args', 'byFetchedAt 需要同时给 since 与 until');
        }
        return feedRepo.listItemsFetchedBetween(query.since, query.until);
      }
      return feedRepo.searchItems(query);
    },
    'feeds.itemsByIdPrefix': async ({ prefix }) => feedRepo.findItemsByIdPrefix(prefix),
    'feeds.counts': async ({ todayStart, todayEnd }) => feedRepo.countUpdatesByFeed(todayStart, todayEnd),
    'feeds.countItems': async ({ feedId }) => feedRepo.countItemsByFeed(feedId),
    'feeds.latestFetchedAt': async () => feedRepo.latestFetchedAt(),
    'feeds.directory': async () => {
      const { loadFeedDirectory } = await import('@/services/feed/directory');
      return loadFeedDirectory().categories.flatMap(category =>
        category.feeds.map(feed => ({ category: category.title, title: feed.title, url: feed.url, desc: feed.desc })));
    },
    'feeds.discover': async ({ target }) => (await import('@/services/feed/discoverFeed')).discoverFeed(target),
    'feeds.fetchFullContent': async ({ url }) => (await import('@/services/feed/fetchFullContent')).fetchFullContent(url),

    // ── 命令 ──
    'feeds.follow': async ({ url, folderId }, ctx) => {
      const { followFeed } = await import('@/services/feed/followFeed');
      const feed = await followFeed(url, {
        folderId: folderId ?? null,
        // 图标晚到：单独发一批，让侧栏补上
        onIcon: feedId => publish(ctx, [{ entity: 'feed', op: 'upsert', key: feedId }]),
      });
      const { total } = await feedRepo.countItemsByFeed(feed.id);
      publish(ctx, [
        { entity: 'feed', op: 'upsert', key: feed.id },
        { entity: 'feedItems', op: 'upsert', key: feed.id, itemIds: [] },
      ]);
      return { feedId: feed.id, title: feed.title, siteUrl: feed.siteUrl, itemCount: total };
    },
    // 删源连带删条目、已收录的资料不动；立即删除（app 内取消订阅走 inboxStore 带撤销窗口的 unsubscribeFeeds）
    'feeds.unfollow': async ({ feedId }, ctx) => {
      await feedRepo.deleteFeed(feedId);
      publish(ctx, [
        { entity: 'feed', op: 'remove', key: feedId },
        { entity: 'feedItems', op: 'upsert', key: feedId, itemIds: [] },
      ]);
      return null;
    },
    'feeds.update': async ({ feedIds, patch }, ctx) => {
      if (patch.paused !== undefined) await feedRepo.setFeedsEnabled(feedIds, !patch.paused);
      if (patch.folderId !== undefined) await feedRepo.setFeedsFolder(feedIds, patch.folderId);
      const fields = {
        ...(patch.intervalMin !== undefined ? { intervalMin: patch.intervalMin } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
      };
      if (Object.keys(fields).length) for (const feedId of feedIds) await feedRepo.updateFeed(feedId, fields);
      publish(ctx, feedIds.map(feedId => ({ entity: 'feed', op: 'upsert', key: feedId })));
      return null;
    },
    'feeds.createFolder': async ({ name }, ctx) => {
      const folder = await feedRepo.insertFolder(name.trim() || DEFAULT_FOLDER_NAME);
      publish(ctx, [{ entity: 'feedFolder', op: 'upsert', key: folder.id }]);
      return toMcpFolder(folder);
    },
    'feeds.renameFolder': async ({ folderId, name }, ctx) => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      await feedRepo.renameFolder(folderId, trimmed);
      publish(ctx, [{ entity: 'feedFolder', op: 'upsert', key: folderId }]);
      return null;
    },
    // 只拆分类，里面的源退回未分类（不取消订阅）
    'feeds.deleteFolder': async ({ folderId }, ctx) => {
      const released = (await feedRepo.listFeeds()).filter(f => f.folderId === folderId).map(f => f.id);
      await feedRepo.deleteFolder(folderId);
      publish(ctx, [
        { entity: 'feedFolder', op: 'remove', key: folderId },
        ...released.map(feedId => ({ entity: 'feed', op: 'upsert', key: feedId }) as const),
      ]);
      return null;
    },
    'feeds.setItemsStatus': async ({ itemIds, status }, ctx) => {
      const groups = await itemsByFeed(itemIds);
      await feedRepo.setItemsStatus(itemIds, status);
      publish(ctx, feedItemsChanges(groups));
      return null;
    },
    'feeds.setItemContent': async ({ itemId, contentHtml }, ctx) => {
      const groups = await itemsByFeed([itemId]);
      await feedRepo.updateItemContent(itemId, contentHtml);
      publish(ctx, feedItemsChanges(groups));
      return null;
    },
    // 限时拉新：拉不完就按库里现有的答（拉完的那些源由调度器那边照常上屏），不转后台任务
    'feeds.refreshDue': async ({ timeoutMs }) => {
      // i18n-exception: 给调用方的错误说明
      if (!refresher) throw new ApiError('unavailable', '订阅调度器还没启动');
      const run = refresher();
      if (timeoutMs === undefined) await run;
      else await Promise.race([run, new Promise<void>(resolve => { setTimeout(resolve, timeoutMs); })]);
      return { jobId: null };
    },

    // ── 速递：wiki 根下不进索引的普通文件，读写走 wikiService ──
    'digests.list': async () => listDigestEntries(await wikiRoot()),
    'digests.read': async ({ date }) => readDigestText(await wikiRoot(), date),
    // 目录不在先建（不在骨架里）
    'digests.write': async ({ date, text }, ctx) => {
      const root = await wikiRoot();
      const wiki = await import('@/services/wiki/wikiService');
      await wiki.ensureDir(root, DIGEST_DIR);
      await wiki.writeFile(root, digestRel(date), text);
      publish(ctx, [{ entity: 'digest', op: 'upsert', key: date }]);
      return null;
    },
  };
}
