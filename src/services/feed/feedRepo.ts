/**
 * feed/feedRepo.ts — 订阅数据在界面这边的入口（架构 v2 任务 B2 起是经 feeds.* 接口的薄壳）。
 *
 * 读写本身连同 SQL 整份搬进了知识库服务（packages/core/src/feeds/repo.ts，服务装配见 core/service/feeds.ts），
 * 这里保留原来的函数名与形状，调用方（inboxStore、收录、速递引用、app 上下文）不用改。
 *
 * 写操作经 ownWrite 记一笔「这个窗口自己在写」：订阅页的按钮是乐观更新，内存已经改好，
 * 自己这次写引起的变更批次不必再整表重读（见 inboxStore 的 subscribeFeedChanges）。
 */
import { getApi } from '@/services/api';
import type { Feed, FeedFolder, FeedItem, FeedItemStatus } from './types';

export type FeedPatch = Partial<Omit<Feed, 'id' | 'createdAt'>>;

export interface ListItemsOptions {
  feedId?: string;
  statuses?: FeedItemStatus[];
  since?: number;
  limit?: number;
}

export interface NewFeed {
  title: string;
  url: string;
  siteUrl?: string | null;
  /** 落到哪个文件夹；缺省未归类 */
  folderId?: string | null;
}

const api = () => getApi();

let ownWrites = 0;

/** 这个窗口自己发起、还没返回的写操作数（订阅页据此跳过自己引起的变更批次） */
export function ownFeedWritesInFlight(): number {
  return ownWrites;
}

async function ownWrite<T>(run: () => Promise<T>): Promise<T> {
  ownWrites++;
  try {
    return await run();
  } finally {
    ownWrites--;
  }
}

// 契约的结果是 Mcp* 形状（Opaque），服务给的就是这里的 Feed / FeedItem
const asFeeds = (value: unknown) => value as Feed[];
const asItems = (value: unknown) => value as FeedItem[];

// ── feeds ──

export async function listFeeds(): Promise<Feed[]> {
  return asFeeds(await api().call('feeds.list', {}));
}

/** 登记一个源（OPML 导入、目录关注）：不发现、不拉取；url 重复由服务报 conflict */
export async function insertFeed(input: NewFeed): Promise<Feed> {
  return ownWrite(async () => (await api().call('feeds.add', {
    title: input.title,
    url: input.url,
    siteUrl: input.siteUrl ?? null,
    folderId: input.folderId ?? null,
  })) as unknown as Feed);
}

/** 改源：界面只改名字、间隔与地址（X 账号切换显示转推），别的字段由服务拉取时自己维护 */
export async function updateFeed(id: string, patch: FeedPatch): Promise<void> {
  const fields = {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.intervalMin !== undefined ? { intervalMin: patch.intervalMin } : {}),
    ...(patch.url !== undefined ? { url: patch.url } : {}),
    ...(patch.enabled !== undefined ? { paused: !patch.enabled } : {}),
    ...(patch.folderId !== undefined ? { folderId: patch.folderId } : {}),
  };
  if (!Object.keys(fields).length) return;
  await ownWrite(() => api().call('feeds.update', { feedIds: [id], patch: fields }));
}

/** 删源连它的条目 */
export async function deleteFeed(id: string): Promise<void> {
  await ownWrite(() => api().call('feeds.unfollow', { feedId: id }));
}

/** 现在就拉这几个源（重试、刚登记的） */
export async function refreshFeeds(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await api().call('feeds.refresh', { feedIds: ids });
}

/** 把到期的源拉一遍（订阅页的「刷新」） */
export async function refreshDueFeeds(): Promise<void> {
  await api().call('feeds.refreshDue', {});
}

// ── feed_folders ──

export async function listFolders(): Promise<FeedFolder[]> {
  const folders = await api().call('feeds.folders', {});
  return folders.map(f => ({ id: f.id, name: f.name, sortOrder: f.position, createdAt: 0 }));
}

export async function insertFolder(name: string): Promise<FeedFolder> {
  const folder = await ownWrite(() => api().call('feeds.createFolder', { name }));
  return { id: folder.id, name: folder.name, sortOrder: folder.position, createdAt: Date.now() };
}

export async function renameFolder(id: string, name: string): Promise<void> {
  await ownWrite(() => api().call('feeds.renameFolder', { folderId: id, name }));
}

/** 只拆文件夹：成员退回未归类，不取消订阅 */
export async function deleteFolder(id: string): Promise<void> {
  await ownWrite(() => api().call('feeds.deleteFolder', { folderId: id }));
}

export async function setFeedsFolder(ids: string[], folderId: string | null): Promise<void> {
  if (!ids.length) return;
  await ownWrite(() => api().call('feeds.update', { feedIds: ids, patch: { folderId } }));
}

export async function setFeedsEnabled(ids: string[], enabled: boolean): Promise<void> {
  if (!ids.length) return;
  await ownWrite(() => api().call('feeds.update', { feedIds: ids, patch: { paused: !enabled } }));
}

// ── feed_items ──

/** 条目流：按发布时间（没有用到达时间）倒序 */
export async function listItems(opts: ListItemsOptions = {}): Promise<FeedItem[]> {
  return asItems(await api().call('feeds.items', { ...opts, orderBy: 'published' }));
}

export async function findItemsByIdPrefix(prefix: string): Promise<FeedItem[]> {
  if (!prefix) return [];
  return asItems(await api().call('feeds.itemsByIdPrefix', { prefix }));
}

export async function setItemStatus(itemId: string, status: FeedItemStatus): Promise<void> {
  await setItemsStatus([itemId], status);
}

export async function setItemsStatus(ids: string[], status: FeedItemStatus): Promise<void> {
  if (!ids.length) return;
  await ownWrite(() => api().call('feeds.setItemsStatus', { itemIds: ids, status }));
}

export async function updateItemContent(itemId: string, contentHtml: string): Promise<void> {
  await ownWrite(() => api().call('feeds.setItemContent', { itemId, contentHtml }));
}

/** 一个源的未看条目一次清完；返回改了几条 */
export async function markFeedSeen(feedId: string): Promise<number> {
  const unseen = asItems(await api().call('feeds.items', { feedId, statuses: ['unseen'] }));
  await setItemsStatus(unseen.map(item => item.id), 'seen');
  return unseen.length;
}

/** 收录成功：状态与去向一次写完 */
export async function markSaved(itemId: string, bookId: string): Promise<void> {
  await ownWrite(() => api().call('feeds.setItemSaved', { itemId, bookId }));
}

/** 撤销收录：状态退回收录前的样子，去向一并清掉 */
export async function unmarkSaved(itemId: string, status: FeedItemStatus): Promise<void> {
  await ownWrite(() => api().call('feeds.setItemSaved', { itemId, bookId: null, status }));
}

/** 红点：某时刻之后到达、还没看的条数 */
export async function countUnseenSince(ts: number): Promise<number> {
  return api().call('feeds.unseenCount', { since: ts });
}
