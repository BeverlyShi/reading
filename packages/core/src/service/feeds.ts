/**
 * feeds.* / digests.* 的实现（架构 v2 任务 B2：订阅与速递整体搬进知识库服务）。
 *
 * 订阅数据一律从这里进出：读写走 feeds/repo（服务里跑在仓储的连接上），定时拉取的调度器也在这里，
 * 界面关着时到期的源照样拉。写完在同一个批次里发 feed / feedFolder / feedItems / digest 变更，
 * 订阅页（inboxStore）与速递页订阅这些变更自己重读。
 *
 * 不依赖 Node：没有服务进程时（测试、浏览器预览）界面在进程内跑同一份（见 src/services/api/index.ts），
 * 那时不起定时器。速递文件的读写由宿主给（服务：core/wiki 的文件函数 + 服务持有的 wiki 根）。
 *
 * 留在界面的两件（不碰数据，只是抓取 / 静态数据）：feeds.directory（内置目录跟着界面语言出）、
 * feeds.fetchFullContent（现抓全文走界面的正文解析器，要 DOM）。
 */
import type { ChangeBus, HandlerContext, PartialHandlers } from '../api/client.js';
import type { Change } from '../api/changes.js';
import { ApiError } from '../api/protocol.js';
import { discoverFeed } from '../feeds/discoverFeed.js';
import { fetchFeed, type FetchFeedResult } from '../feeds/fetchFeed.js';
import { followFeed } from '../feeds/followFeed.js';
import { createFeedRepo, type FeedRepoDeps } from '../feeds/repo.js';
import { createFeedScheduler, type FeedScheduler } from '../feeds/scheduler.js';
import type { Feed, FeedFolder } from '../feeds/types.js';
import type { McpDigestEntry, McpFeedFolder } from '../tools/types.js';

/** 新建分类没给名字（或只给了空白）时的默认名（同 inboxStore） */
const DEFAULT_FOLDER_NAME = '未命名分类'; // i18n-exception: 默认分类名写进数据库

/** 速递文件（wiki 根下 digests/YYYY-MM-DD.md，不进索引的普通文件）的读写 */
export interface DigestStore {
  list(): Promise<McpDigestEntry[]>;
  /** 文件不在返回 null */
  read(date: string): Promise<string | null>;
  /** 整份写入，目录不在先建 */
  write(date: string, text: string): Promise<void>;
}

export interface FeedServiceDeps extends FeedRepoDeps {
  bus: ChangeBus;
  digests: DigestStore;
  /** 定时器间隔（测试调小）；起不起由 start() 决定 */
  tickMs?: number;
  now?: () => number;
  /** 诊断日志（拉取失败不打扰用户，只记一笔） */
  note?: (record: { kind: string; [key: string]: unknown }) => void;
}

export interface FeedService {
  handlers: PartialHandlers;
  scheduler: FeedScheduler;
  /** 起定时拉取（启动立即跑一轮，之后每分钟看一次哪些源到期） */
  start(): void;
  stop(): void;
}

const toMcpFolder = (folder: FeedFolder): McpFeedFolder => ({ id: folder.id, name: folder.name, position: folder.sortOrder });

const isUniqueViolation = (e: unknown) => /UNIQUE/i.test(e instanceof Error ? e.message : String(e));

export function createFeedService(deps: FeedServiceDeps): FeedService {
  const { bus, digests } = deps;
  const repo = createFeedRepo(deps);
  const now = deps.now ?? Date.now;
  const publish = (ctx: HandlerContext, changes: Change[]) => bus.publish(ctx.origin, ctx.requestId, changes);
  /** 服务自己发起的（定时拉取、图标晚到） */
  const publishFromService = (changes: Change[]) => bus.publish('service', null, changes);

  /** 一个源拉完：有新条目、失败、或从失败里恢复，才发变更（304 与无新增的不发，免得订阅页每分钟白重读一次） */
  const fetchOne = async (feed: Feed): Promise<FetchFeedResult> => {
    const result = await fetchFeed(feed, { repo, now });
    if (result.outcome === 'failed') deps.note?.({ kind: 'feed-fetch-failed', feedId: feed.id, error: result.error });
    if (result.added > 0 || result.outcome === 'failed' || feed.failCount > 0) {
      publishFromService([
        { entity: 'feed', op: 'upsert', key: feed.id },
        { entity: 'feedItems', op: 'upsert', key: feed.id, itemIds: [] },
      ]);
    }
    return result;
  };

  const scheduler = createFeedScheduler({
    repo,
    fetchFeed: fetchOne,
    now,
    ...(deps.tickMs !== undefined ? { tickMs: deps.tickMs } : {}),
  });

  /** 一批条目 → 按所属源分组（变更的 key 是源）；查不到的条目跳过 */
  async function itemsByFeed(itemIds: string[]): Promise<Map<string, string[]>> {
    const groups = new Map<string, string[]>();
    for (const id of new Set(itemIds)) {
      const item = (await repo.findItemsByIdPrefix(id)).find(i => i.id === id);
      if (!item) continue;
      groups.set(item.feedId, [...(groups.get(item.feedId) ?? []), id]);
    }
    return groups;
  }

  const feedItemsChanges = (groups: Map<string, string[]>): Change[] =>
    [...groups].map(([feedId, ids]) => ({ entity: 'feedItems', op: 'upsert', key: feedId, itemIds: ids }));

  const handlers: PartialHandlers = {
    // ── 查询 ──
    'feeds.list': async () => repo.listFeeds(),
    'feeds.folders': async () => (await repo.listFolders()).map(toMcpFolder),
    'feeds.items': async ({ byFetchedAt, orderBy, ...query }) => {
      // 速递素材窗口：按到达时间、不限状态、到达时间升序（与无头侧 listFeedItemsFetchedBetweenFromDb 同一句）
      if (byFetchedAt) {
        if (query.since === undefined || query.until === undefined) {
          // i18n-exception: 给调用方的错误说明
          throw new ApiError('invalid_args', 'byFetchedAt 需要同时给 since 与 until');
        }
        return repo.listItemsFetchedBetween(query.since, query.until);
      }
      // 订阅页的条目流：按发布时间（没有用到达时间）倒序，与界面的今天 / 昨天 / 更早分组同一把尺子
      if (orderBy === 'published') {
        const { feedId, statuses, since, limit } = query;
        return repo.listItems({
          ...(feedId !== undefined ? { feedId } : {}),
          ...(statuses !== undefined ? { statuses } : {}),
          ...(since !== undefined ? { since } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
      }
      return repo.searchItems(query);
    },
    'feeds.itemsByIdPrefix': async ({ prefix }) => repo.findItemsByIdPrefix(prefix),
    'feeds.counts': async ({ todayStart, todayEnd }) => repo.countUpdatesByFeed(todayStart, todayEnd),
    'feeds.countItems': async ({ feedId }) => repo.countItemsByFeed(feedId),
    'feeds.unseenCount': async ({ since }) => repo.countUnseenSince(since),
    'feeds.latestFetchedAt': async () => repo.latestFetchedAt(),
    'feeds.discover': async ({ target }) => discoverFeed(target),

    // ── 命令 ──
    'feeds.follow': async ({ url, folderId }, ctx) => {
      const feed = await followFeed(url, {
        repo,
        folderId: folderId ?? null,
        // 登记完先亮出来（首次拉取可能要十几秒）
        onInserted: inserted => publish(ctx, [{ entity: 'feed', op: 'upsert', key: inserted.id }]),
        // 图标晚到：单独发一批，让侧栏补上
        onIcon: feedId => publishFromService([{ entity: 'feed', op: 'upsert', key: feedId }]),
      });
      const { total } = await repo.countItemsByFeed(feed.id);
      publish(ctx, [
        { entity: 'feed', op: 'upsert', key: feed.id },
        { entity: 'feedItems', op: 'upsert', key: feed.id, itemIds: [] },
      ]);
      return { feedId: feed.id, title: feed.title, siteUrl: feed.siteUrl, itemCount: total };
    },
    'feeds.add': async ({ title, url, siteUrl, folderId }, ctx) => {
      let feed: Feed;
      try {
        feed = await repo.insertFeed({ title, url, siteUrl: siteUrl ?? null, folderId: folderId ?? null });
      } catch (e) {
        // i18n-exception: 给调用方的错误说明
        if (isUniqueViolation(e)) throw new ApiError('conflict', `已经订阅过：${url}`);
        throw e;
      }
      publish(ctx, [{ entity: 'feed', op: 'upsert', key: feed.id }]);
      return feed;
    },
    'feeds.refresh': async ({ feedIds }) => {
      const wanted = new Set(feedIds);
      const feeds = (await repo.listFeeds()).filter(f => wanted.has(f.id));
      // 用调度器同一个并发口径太重了：这里是用户点「重试」或刚登记的一小批，逐个拉
      for (const feed of feeds) await fetchOne(feed);
      return null;
    },
    // 删源连带删条目、已收录的资料不动；立即删除（app 内取消订阅的撤销窗口在 inboxStore，窗口过了才调这里）
    'feeds.unfollow': async ({ feedId }, ctx) => {
      await repo.deleteFeed(feedId);
      publish(ctx, [
        { entity: 'feed', op: 'remove', key: feedId },
        { entity: 'feedItems', op: 'upsert', key: feedId, itemIds: [] },
      ]);
      return null;
    },
    'feeds.update': async ({ feedIds, patch }, ctx) => {
      if (patch.paused !== undefined) await repo.setFeedsEnabled(feedIds, !patch.paused);
      if (patch.folderId !== undefined) await repo.setFeedsFolder(feedIds, patch.folderId);
      const fields = {
        ...(patch.intervalMin !== undefined ? { intervalMin: patch.intervalMin } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        // 换了地址，旧地址的条件请求头作废
        ...(patch.url !== undefined ? { url: patch.url, etag: null, lastModified: null } : {}),
      };
      if (Object.keys(fields).length) for (const feedId of feedIds) await repo.updateFeed(feedId, fields);
      publish(ctx, feedIds.map(feedId => ({ entity: 'feed', op: 'upsert', key: feedId })));
      return null;
    },
    'feeds.createFolder': async ({ name }, ctx) => {
      const folder = await repo.insertFolder(name.trim() || DEFAULT_FOLDER_NAME);
      publish(ctx, [{ entity: 'feedFolder', op: 'upsert', key: folder.id }]);
      return toMcpFolder(folder);
    },
    'feeds.renameFolder': async ({ folderId, name }, ctx) => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      await repo.renameFolder(folderId, trimmed);
      publish(ctx, [{ entity: 'feedFolder', op: 'upsert', key: folderId }]);
      return null;
    },
    // 只拆分类，里面的源退回未分类（不取消订阅）
    'feeds.deleteFolder': async ({ folderId }, ctx) => {
      const released = (await repo.listFeeds()).filter(f => f.folderId === folderId).map(f => f.id);
      await repo.deleteFolder(folderId);
      publish(ctx, [
        { entity: 'feedFolder', op: 'remove', key: folderId },
        ...released.map(feedId => ({ entity: 'feed', op: 'upsert', key: feedId }) as const),
      ]);
      return null;
    },
    'feeds.setItemsStatus': async ({ itemIds, status }, ctx) => {
      const groups = await itemsByFeed(itemIds);
      await repo.setItemsStatus(itemIds, status);
      publish(ctx, feedItemsChanges(groups));
      return null;
    },
    'feeds.setItemSaved': async ({ itemId, bookId, status }, ctx) => {
      const groups = await itemsByFeed([itemId]);
      if (bookId) await repo.markSaved(itemId, bookId);
      else await repo.unmarkSaved(itemId, status ?? 'seen');
      publish(ctx, feedItemsChanges(groups));
      return null;
    },
    'feeds.setItemContent': async ({ itemId, contentHtml }, ctx) => {
      const groups = await itemsByFeed([itemId]);
      await repo.updateItemContent(itemId, contentHtml);
      publish(ctx, feedItemsChanges(groups));
      return null;
    },
    // 限时拉新：拉不完就按库里现有的答（拉完的那些源照常发变更上屏），不转后台任务
    'feeds.refreshDue': async ({ timeoutMs }) => {
      const run = scheduler.runOnce();
      if (timeoutMs === undefined) await run;
      else await Promise.race([run, new Promise<void>(resolve => { setTimeout(resolve, timeoutMs); })]);
      return { jobId: null };
    },

    // ── 速递 ──
    'digests.list': async () => digests.list(),
    'digests.read': async ({ date }) => digests.read(date),
    'digests.write': async ({ date, text }, ctx) => {
      await digests.write(date, text);
      publish(ctx, [{ entity: 'digest', op: 'upsert', key: date }]);
      return null;
    },
  };

  return {
    handlers,
    scheduler,
    start: () => scheduler.start(),
    stop: () => scheduler.stop(),
  };
}
