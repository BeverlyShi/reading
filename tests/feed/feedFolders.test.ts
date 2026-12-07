/**
 * 收件箱 · 范围、筛选与订阅主题（内存态；代码里主题仍叫 folder）
 *
 * 覆盖：读条目的数据窗口（除 ignored 外全读、上限 3000）、换范围只清搜索与主题筛选、筛选 / 排序 / 重置、
 * 主题右键「全部标记已看」、建 / 改名 / 删主题（源退回未分类、正看着就退回全部）、删源退回它的主题、
 * OPML 导入按分组名复用或新建主题且已有源不挪。repo 全部桩掉，不碰库。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';

const repo = vi.hoisted(() => ({
  listFeeds: vi.fn(async (): Promise<unknown[]> => []),
  insertFeed: vi.fn(async (input: { folderId?: string | null }) => ({ folderId: input.folderId ?? null })),
  setItemStatus: vi.fn(async () => undefined),
  markFeedSeen: vi.fn(async () => 0),
  insertFolder: vi.fn(async (name: string) => ({ id: `new-${name}`, name, sortOrder: 9, createdAt: 0 })),
  renameFolder: vi.fn(async () => undefined),
  deleteFolder: vi.fn(async () => undefined),
  setFeedFolder: vi.fn(async () => undefined),
  listItems: vi.fn(async (): Promise<unknown[]> => []),
  deleteFeed: vi.fn(async () => undefined),
}));

vi.mock('@/services/feed/feedRepo', () => ({
  // 界面 feedRepo 壳的几样（架构 v2 任务 B2：拉取在服务里，壳只转一句）
  refreshFeeds: async () => undefined,
  refreshDueFeeds: async () => undefined,
  ownFeedWritesInFlight: () => 0,
  listFeeds: repo.listFeeds,
  insertFeed: repo.insertFeed,
  setItemStatus: repo.setItemStatus,
  markFeedSeen: repo.markFeedSeen,
  insertFolder: repo.insertFolder,
  renameFolder: repo.renameFolder,
  deleteFolder: repo.deleteFolder,
  setFeedFolder: repo.setFeedFolder,
  listFolders: async () => [],
  listItems: repo.listItems,
  countUnseenSince: async () => 0,
  listDueFeeds: async () => [],
  updateFeed: async () => undefined,
  deleteFeed: repo.deleteFeed,
  insertItemsIgnore: async () => 0,
  markSaved: async () => undefined,
  archiveOlderThan: async () => 0,
}));

import { useInboxStore } from '@/stores/inboxStore';
import { defaultFilters, defaultManageFilters } from '@/services/feed/feedTable';

const feed = (id: string, folderId: string | null, url = `https://${id}.example.com/feed`): Feed => ({
  id, title: id, url, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true, etag: null,
  lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId, createdAt: 0,
});
const folder = (id: string, name: string, sortOrder: number): FeedFolder => ({ id, name, sortOrder, createdAt: 0 });
const item = (id: string, feedId: string, status: FeedItem['status'] = 'unseen'): FeedItem => ({
  id, feedId, guid: id, title: id, link: null, summary: null, contentHtml: null,
  publishedAt: null, fetchedAt: 0, status, savedBookId: null,
});

const FEEDS = [feed('a', 'd1'), feed('b', 'd1'), feed('c', null)];
const ITEMS = [item('a1', 'a'), item('b1', 'b'), item('b2', 'b', 'seen'), item('c1', 'c')];

beforeEach(() => {
  Object.values(repo).forEach(fn => fn.mockClear());
  useInboxStore.setState({
    feeds: FEEDS,
    folders: [folder('d1', '技术', 0)],
    items: ITEMS,
    scope: { kind: 'all' },
    filters: defaultFilters(),
    manageFilters: defaultManageFilters(),
    manageSort: { key: 'time', dir: 'desc' },
    unseenTodayCount: 0,
  });
});

const statusOf = (id: string) => useInboxStore.getState().items.find(i => i.id === id)?.status;

describe('数据窗口', () => {
  it('除 ignored 外的状态全读（含 archived），上限 3000', async () => {
    await useInboxStore.getState().loadItems();
    expect(repo.listItems).toHaveBeenCalledWith({ statuses: ['unseen', 'seen', 'saved', 'archived'], limit: 3000 });
  });
});

describe('范围与筛选', () => {
  const s = useInboxStore.getState;

  it('默认：全部订阅源、时间全部、状态全部；管理订阅不筛、最近更新降序', () => {
    useInboxStore.setState({ scope: { kind: 'all' }, filters: defaultFilters() });
    expect(s().scope).toEqual({ kind: 'all' });
    expect(s().filters).toEqual(defaultFilters());
    expect(s().filters.time).toBe('all');
    expect(s().manageFilters).toEqual({ q: '', folderIds: [], health: null });
    expect(s().manageSort).toEqual({ key: 'time', dir: 'desc' });
  });

  it('换范围只清搜索词、主题筛选与订阅源筛选（动态与管理订阅两边），时间 / 状态 / 健康状态 / 排序保留', () => {
    const time = { from: 1, to: 2 };
    s().setFilters({ time, status: 'unseen', q: 'ai', folderIds: ['d1', null], feedIds: ['a'] });
    s().setManageFilters({ q: '少数', folderIds: [null], health: 'failing' });
    s().setManageSort({ key: 'name', dir: 'asc' });
    s().setScope({ kind: 'folder', folderId: 'd1' });
    expect(s().scope).toEqual({ kind: 'folder', folderId: 'd1' });
    expect(s().filters).toEqual({ time, status: 'unseen', q: '', folderIds: [], feedIds: [] });
    expect(s().manageFilters).toEqual({ q: '', folderIds: [], health: 'failing' });
    expect(s().manageSort).toEqual({ key: 'name', dir: 'asc' });
  });

  it('管理订阅的筛选单独存：改它不动动态的筛选；重置回默认', () => {
    s().setManageFilters({ q: 'x', health: 'paused' });
    expect(s().filters).toEqual(defaultFilters());
    s().resetManageFilters();
    expect(s().manageFilters).toEqual(defaultManageFilters());
  });

  it('focusFeed：订阅源筛选换成只有它；范围装不下就换到它所在的主题', () => {
    s().setFilters({ status: 'unseen', feedIds: ['b'] });
    s().focusFeed('a');
    expect(s().scope).toEqual({ kind: 'all' });
    expect(s().filters.feedIds).toEqual(['a']);

    s().setScope({ kind: 'folder', folderId: 'd1' });
    s().setFilters({ q: 'x' });
    s().focusFeed('c');
    expect(s().scope).toEqual({ kind: 'folder', folderId: null });
    expect(s().filters).toEqual({ ...defaultFilters(), status: 'unseen', feedIds: ['c'] });
  });

  it('resetFilters 回到默认（全部时间 / 全部 / 不搜 / 不按主题、订阅源筛）', () => {
    s().setFilters({ time: 'today', status: 'seen', q: 'x', folderIds: [null], feedIds: ['a'] });
    s().resetFilters();
    expect(s().filters).toEqual(defaultFilters());
  });
});

describe('标记已看', () => {
  it('markFolderSeen 认主题不认范围，逐个有未看的成员源清一遍', async () => {
    useInboxStore.getState().setScope({ kind: 'folder', folderId: null });
    await useInboxStore.getState().markFolderSeen('d1');

    expect(repo.markFeedSeen.mock.calls).toEqual([['a'], ['b']]);
    expect(statusOf('a1')).toBe('seen');
    expect(statusOf('b1')).toBe('seen');
    expect(statusOf('c1')).toBe('unseen');
  });
});

describe('主题增删改', () => {
  it('createFolder 没给名字或只有空白用默认名，追加到末尾', async () => {
    const created = await useInboxStore.getState().createFolder('   ');
    expect(repo.insertFolder).toHaveBeenCalledWith('未命名分类');
    expect(useInboxStore.getState().folders.map(f => f.id)).toEqual(['d1', created.id]);

    await useInboxStore.getState().createFolder(' 设计 ');
    expect(repo.insertFolder).toHaveBeenLastCalledWith('设计');
  });

  it('renameFolder trim 后为空不改', async () => {
    await useInboxStore.getState().renameFolder('d1', '  ');
    expect(repo.renameFolder).not.toHaveBeenCalled();

    await useInboxStore.getState().renameFolder('d1', ' 前端 ');
    expect(repo.renameFolder).toHaveBeenCalledWith('d1', '前端');
    expect(useInboxStore.getState().folders[0].name).toBe('前端');
  });

  it('deleteFolder：成员退回未分类，返回个数；正看着它就退回全部', async () => {
    useInboxStore.getState().setScope({ kind: 'folder', folderId: 'd1' });
    const released = await useInboxStore.getState().deleteFolder('d1');

    expect(released).toBe(2);
    expect(repo.deleteFolder).toHaveBeenCalledWith('d1');
    const state = useInboxStore.getState();
    expect(state.folders).toEqual([]);
    expect(state.feeds.map(f => f.folderId)).toEqual([null, null, null]);
    expect(state.feeds.length).toBe(3);
    expect(state.scope).toEqual({ kind: 'all' });
  });

  it('deleteFolder 删的不是正看着的，范围不动', async () => {
    useInboxStore.getState().setScope({ kind: 'folder', folderId: null });
    await useInboxStore.getState().deleteFolder('d1');
    expect(useInboxStore.getState().scope).toEqual({ kind: 'folder', folderId: null });
  });

  it('deleteFeed：把它从订阅源筛选里拿掉，范围不动', async () => {
    useInboxStore.getState().setScope({ kind: 'folder', folderId: 'd1' });
    useInboxStore.getState().setFilters({ feedIds: ['a', 'b'] });
    await useInboxStore.getState().deleteFeed('a');
    expect(repo.deleteFeed).toHaveBeenCalledWith('a');
    expect(useInboxStore.getState().scope).toEqual({ kind: 'folder', folderId: 'd1' });
    expect(useInboxStore.getState().filters.feedIds).toEqual(['b']);
  });
});

describe('importFeeds 带文件夹', () => {
  it('同名文件夹复用、没有就新建（一组只建一次），已订阅的 url 不挪，没分组的进未归类', async () => {
    const added = await useInboxStore.getState().importFeeds([
      { title: 'a', url: 'https://a.example.com/feed', folder: '设计' },        // 已订阅，不挪
      { title: '甲', url: 'https://x.example.com/feed', folder: ' 技术 ' },     // 复用 d1
      { title: '乙', url: 'https://y.example.com/feed', folder: '设计' },       // 新建「设计」
      { title: '丙', url: 'https://z.example.com/feed', folder: '设计' },       // 复用刚建的
      { title: '丁', url: 'https://w.example.com/feed' },                      // 未归类
    ]);

    expect(added).toHaveLength(4);
    expect(repo.insertFolder).toHaveBeenCalledTimes(1);
    expect(repo.insertFolder).toHaveBeenCalledWith('设计');
    expect(repo.insertFeed.mock.calls.map(([arg]) => [arg.url, arg.folderId])).toEqual([
      ['https://x.example.com/feed', 'd1'],
      ['https://y.example.com/feed', 'new-设计'],
      ['https://z.example.com/feed', 'new-设计'],
      ['https://w.example.com/feed', null],
    ]);
    expect(repo.setFeedFolder).not.toHaveBeenCalled();
    expect(useInboxStore.getState().folders.map(f => f.name)).toEqual(['技术', '设计']);
  });

  it('一组源全都已订阅时不凭空建空文件夹', async () => {
    await useInboxStore.getState().importFeeds([
      { title: 'a', url: 'https://a.example.com/feed', folder: '新组' },
    ]);
    expect(repo.insertFolder).not.toHaveBeenCalled();
  });

  it('followDirectoryFeeds 一律进未归类', async () => {
    await useInboxStore.getState().followDirectoryFeeds([
      { title: '甲', url: 'https://x.example.com/feed', lang: 'zh', desc: '' },
    ]);
    expect(repo.insertFeed.mock.calls[0][0]).toMatchObject({ folderId: null });
  });
});
