/**
 * 收件箱 · 订阅文件夹（内存态）
 *
 * 覆盖：选择范围（全部 / 文件夹 / 源互斥）与可见条目、按范围「全部标记已看」、文件夹右键
 * 「全部标记已看」、建 / 改名 / 删文件夹（源退回未归类、选中退回全部）、移动源、OPML 导入按分组名
 * 复用或新建文件夹且已有源不挪。repo 全部桩掉，不碰库。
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
}));

vi.mock('@/services/feed/feedRepo', () => ({
  listFeeds: repo.listFeeds,
  insertFeed: repo.insertFeed,
  setItemStatus: repo.setItemStatus,
  markFeedSeen: repo.markFeedSeen,
  insertFolder: repo.insertFolder,
  renameFolder: repo.renameFolder,
  deleteFolder: repo.deleteFolder,
  setFeedFolder: repo.setFeedFolder,
  listFolders: async () => [],
  listItems: async () => [],
  countUnseenSince: async () => 0,
  listDueFeeds: async () => [],
  updateFeed: async () => undefined,
  deleteFeed: async () => undefined,
  insertItemsIgnore: async () => 0,
  markSaved: async () => undefined,
  archiveOlderThan: async () => 0,
}));

import { selectVisibleItems, useInboxStore } from '@/stores/inboxStore';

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
    selectedFeedId: null,
    selectedFolderId: null,
    unseenTodayCount: 0,
  });
});

const visibleIds = () => selectVisibleItems(useInboxStore.getState()).map(i => i.id);
const statusOf = (id: string) => useInboxStore.getState().items.find(i => i.id === id)?.status;

describe('选择范围', () => {
  it('都没选 = 全部；选文件夹 = 它所有源的合并条目；选源 = 只看这个源', () => {
    expect(visibleIds()).toEqual(['a1', 'b1', 'b2', 'c1']);

    useInboxStore.getState().selectFolder('d1');
    expect(visibleIds()).toEqual(['a1', 'b1', 'b2']);

    useInboxStore.getState().selectFeed('c');
    expect(visibleIds()).toEqual(['c1']);
  });

  it('源与文件夹互斥：选一个清掉另一个，selectFeed(null) 回到全部', () => {
    const s = useInboxStore.getState;
    s().selectFeed('a');
    s().selectFolder('d1');
    expect(s()).toMatchObject({ selectedFeedId: null, selectedFolderId: 'd1' });
    s().selectFeed('a');
    expect(s()).toMatchObject({ selectedFeedId: 'a', selectedFolderId: null });
    s().selectFolder('d1');
    s().selectFeed(null);
    expect(s()).toMatchObject({ selectedFeedId: null, selectedFolderId: null });
  });
});

describe('标记已看', () => {
  it('markAllSeen 在文件夹范围只清这个文件夹的', async () => {
    useInboxStore.getState().selectFolder('d1');
    await useInboxStore.getState().markAllSeen();

    expect(repo.setItemStatus.mock.calls).toEqual([['a1', 'seen'], ['b1', 'seen']]);
    expect(statusOf('a1')).toBe('seen');
    expect(statusOf('b1')).toBe('seen');
    expect(statusOf('c1')).toBe('unseen');
  });

  it('markFolderSeen 认文件夹不认筛选，逐个有未看的成员源清一遍', async () => {
    useInboxStore.getState().selectFeed('c');
    await useInboxStore.getState().markFolderSeen('d1');

    expect(repo.markFeedSeen.mock.calls).toEqual([['a'], ['b']]);
    expect(statusOf('a1')).toBe('seen');
    expect(statusOf('b1')).toBe('seen');
    expect(statusOf('c1')).toBe('unseen');
  });
});

describe('文件夹增删改', () => {
  it('createFolder 没给名字或只有空白用默认名，追加到末尾', async () => {
    const created = await useInboxStore.getState().createFolder('   ');
    expect(repo.insertFolder).toHaveBeenCalledWith('未命名文件夹');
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

  it('deleteFolder：成员退回未归类，返回个数；正选着它就退回全部', async () => {
    useInboxStore.getState().selectFolder('d1');
    const released = await useInboxStore.getState().deleteFolder('d1');

    expect(released).toBe(2);
    expect(repo.deleteFolder).toHaveBeenCalledWith('d1');
    const state = useInboxStore.getState();
    expect(state.folders).toEqual([]);
    expect(state.feeds.map(f => f.folderId)).toEqual([null, null, null]);
    expect(state.feeds.length).toBe(3);
    expect(state.selectedFolderId).toBeNull();
  });

  it('deleteFolder 删的不是正选着的，选择不动', async () => {
    useInboxStore.getState().selectFeed('c');
    await useInboxStore.getState().deleteFolder('d1');
    expect(useInboxStore.getState().selectedFeedId).toBe('c');
  });

  it('moveFeedToFolder 落库并就地改内存', async () => {
    await useInboxStore.getState().moveFeedToFolder('c', 'd1');
    expect(repo.setFeedFolder).toHaveBeenCalledWith('c', 'd1');
    expect(useInboxStore.getState().feeds.find(f => f.id === 'c')?.folderId).toBe('d1');

    await useInboxStore.getState().moveFeedToFolder('a', null);
    expect(useInboxStore.getState().feeds.find(f => f.id === 'a')?.folderId).toBeNull();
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

    expect(added).toBe(4);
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
