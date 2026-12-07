/**
 * 收件箱 · 订阅源的批量动作与撤销（订阅页表格化方案 §6–8）
 *
 * 覆盖 store 的批量动作（乐观更新、落库失败回滚并报错）与 feedActions 的 toast + 撤销：
 * 移动主题（各回各家）、新建主题并移入（移回 + 删主题）、暂停 / 恢复（各回原开关）、批量标记已看（只恢复这次改的）、
 * 删除消息（置 ignored、列表里消失、撤销各回删除前的状态）；
 * 多源立即删一次重读；取消订阅的延迟真删（撤销窗口内从界面拿掉、重读不闪回、到点才删、撤销原样读回、删后撤销 noop）；
 * 从目录订阅进主题 / 新建主题并订阅及其撤销；在主题页添加订阅源 / 导入 OPML 落进那个主题。repo 与 sonner 全部桩掉。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';

const repo = vi.hoisted(() => ({
  listFeeds: vi.fn(async (): Promise<unknown[]> => []),
  listItems: vi.fn(async (): Promise<unknown[]> => []),
  insertFeed: vi.fn(async (input: { folderId?: string | null }) => ({ id: 'n1', folderId: input.folderId ?? null })),
  insertFolder: vi.fn(async (name: string) => ({ id: `new-${name}`, name, sortOrder: 9, createdAt: 0 })),
  deleteFolder: vi.fn(async () => undefined),
  deleteFeed: vi.fn(async () => undefined),
  setFeedsFolder: vi.fn(async () => undefined),
  setFeedsEnabled: vi.fn(async () => undefined),
  setItemsStatus: vi.fn(async () => undefined),
  countUnseenSince: vi.fn(async () => 0),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));

vi.mock('sonner', () => ({ toast }));
vi.mock('@/services/feed/feedRepo', () => ({
  // 界面 feedRepo 壳的几样（架构 v2 任务 B2：拉取在服务里，壳只转一句）
  refreshFeeds: async () => undefined,
  refreshDueFeeds: async () => undefined,
  ownFeedWritesInFlight: () => 0,
  ...repo,
  listFolders: async () => [],
  listDueFeeds: async () => [],
  updateFeed: async () => undefined,
  insertItemsIgnore: async () => 0,
  markSaved: async () => undefined,
  archiveOlderThan: async () => 0,
}));
vi.mock('@/services/httpClient', () => ({ appFetch: async () => ({ text: async () => '' }) }));

import type { ApiClient } from '@reading/core/api';
import { __setApiForTests } from '@/services/api';

import { UNSUBSCRIBE_UNDO_MS, useInboxStore } from '@/stores/inboxStore';
import { defaultFilters, filterItems } from '@/services/feed/feedTable';
import {
  createTopicAndFollow, createTopicAndMove, deleteItems, followToTopic, markFeedsSeen, markItemsSeen, moveFeeds,
  toggleFeedsPaused, unsubscribeFeeds,
} from '@/pages/InboxPage/feedActions';

const feed = (id: string, folderId: string | null, enabled = true): Feed => ({
  id, title: id, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled,
  etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId, createdAt: 0,
});
const folder = (id: string, name: string, sortOrder = 0): FeedFolder => ({ id, name, sortOrder, createdAt: 0 });
const item = (id: string, feedId: string, status: FeedItem['status']): FeedItem => ({
  id, feedId, guid: id, title: id, link: null, summary: null, contentHtml: null,
  publishedAt: 0, fetchedAt: 0, status, savedBookId: null,
});

const s = useInboxStore.getState;
const folderOf = (id: string) => s().feeds.find(f => f.id === id)?.folderId;
const enabledOf = (id: string) => s().feeds.find(f => f.id === id)?.enabled;
const statusOf = (id: string) => s().items.find(i => i.id === id)?.status;
/** 最近一次带撤销的 toast：[文案, 撤销回调] */
const lastToast = () => {
  const [message, options] = toast.mock.calls.at(-1) as [string, { action?: { label: string; onClick: () => void } } | undefined];
  return { message, undo: options?.action?.onClick, label: options?.action?.label };
};
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  useInboxStore.setState({
    feeds: [feed('a', 'd1'), feed('b', null), feed('c', 'd2', false)],
    folders: [folder('d1', '科技', 0), folder('d2', '设计', 1)],
    items: [item('a1', 'a', 'unseen'), item('a2', 'a', 'seen'), item('b1', 'b', 'unseen'), item('c1', 'c', 'unseen')],
    scope: { kind: 'all' },
    filters: defaultFilters(),
    unseenTodayCount: 0,
  });
});

describe('移动主题', () => {
  it('乐观移动 + 落库；toast「已移动到「X」」，撤销把每个源移回各自原来的主题', async () => {
    await moveFeeds(['a', 'b'], 'd2');
    expect(repo.setFeedsFolder).toHaveBeenCalledWith(['a', 'b'], 'd2');
    expect(folderOf('a')).toBe('d2');
    expect(folderOf('b')).toBe('d2');
    const { message, label, undo } = lastToast();
    expect(message).toBe('已移动到「设计」');
    expect(label).toBe('撤销');

    undo!();
    await flush();
    expect(folderOf('a')).toBe('d1');
    expect(folderOf('b')).toBeNull();
    expect(repo.setFeedsFolder).toHaveBeenCalledWith(['a'], 'd1');
    expect(repo.setFeedsFolder).toHaveBeenCalledWith(['b'], null);
  });

  it('移到未分类报「未分类」', async () => {
    await moveFeeds(['a'], null);
    expect(lastToast().message).toBe('已移动到「未分类」');
  });

  it('落库失败：回滚到原主题、报错，不弹成功 toast', async () => {
    repo.setFeedsFolder.mockRejectedValueOnce(new Error('磁盘满了'));
    await moveFeeds(['a', 'b'], 'd2');
    expect(folderOf('a')).toBe('d1');
    expect(folderOf('b')).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('没改成：磁盘满了');
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('新建主题并移入', () => {
  it('建主题排最后、把源移进去；撤销 = 移回 + 删掉这个新主题', async () => {
    await createTopicAndMove(['a', 'b'], '阅读');
    expect(repo.insertFolder).toHaveBeenCalledWith('阅读');
    expect(s().folders.map(f => f.name)).toEqual(['科技', '设计', '阅读']);
    expect(folderOf('a')).toBe('new-阅读');
    expect(folderOf('b')).toBe('new-阅读');
    const { message, undo } = lastToast();
    expect(message).toBe('已新建分类「阅读」，并把订阅源移了进去');

    undo!();
    await flush();
    expect(folderOf('a')).toBe('d1');
    expect(folderOf('b')).toBeNull();
    expect(repo.deleteFolder).toHaveBeenCalledWith('new-阅读');
    expect(s().folders.map(f => f.name)).toEqual(['科技', '设计']);
  });
});

describe('暂停 / 恢复更新', () => {
  it('有没暂停的 → 全部暂停；撤销恢复各自原来的开关', async () => {
    await toggleFeedsPaused(['a', 'c']);
    expect(repo.setFeedsEnabled).toHaveBeenCalledWith(['a', 'c'], false);
    expect(enabledOf('a')).toBe(false);
    expect(lastToast().message).toBe('已暂停更新，暂停期间不再拉取新消息');

    lastToast().undo!();
    await flush();
    expect(enabledOf('a')).toBe(true);
    expect(enabledOf('c')).toBe(false);
  });

  it('全都已暂停 → 恢复更新', async () => {
    await toggleFeedsPaused(['c']);
    expect(enabledOf('c')).toBe(true);
    expect(lastToast().message).toBe('已恢复更新');
    lastToast().undo!();
    await flush();
    expect(enabledOf('c')).toBe(false);
  });

  it('落库失败回滚并报错', async () => {
    repo.setFeedsEnabled.mockRejectedValueOnce(new Error('坏了'));
    await toggleFeedsPaused(['a']);
    expect(enabledOf('a')).toBe(true);
    expect(toast.error).toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('批量标记已看', () => {
  it('这些源的全部未看一起标已看；撤销只把这次改的恢复成未看', async () => {
    await markFeedsSeen(['a', 'b']);
    expect(repo.setItemsStatus).toHaveBeenCalledWith(['a1', 'b1'], 'seen');
    expect(statusOf('a1')).toBe('seen');
    expect(statusOf('b1')).toBe('seen');
    expect(statusOf('c1')).toBe('unseen');
    expect(lastToast().message).toBe('已标记为已看');

    lastToast().undo!();
    await flush();
    expect(repo.setItemsStatus).toHaveBeenLastCalledWith(['a1', 'b1'], 'unseen');
    expect(statusOf('a1')).toBe('unseen');
    expect(statusOf('a2')).toBe('seen');
  });

  it('没有未看：不打库，toast 不带撤销', async () => {
    useInboxStore.setState({ items: [item('a2', 'a', 'seen')] });
    await markFeedsSeen(['a']);
    expect(repo.setItemsStatus).not.toHaveBeenCalled();
    expect(toast).toHaveBeenLastCalledWith('已标记为已看', undefined);
  });

  it('落库失败回滚并报错', async () => {
    repo.setItemsStatus.mockRejectedValueOnce(new Error('坏了'));
    expect(await s().markFeedsSeen(['a'])).toBeNull();
    expect(statusOf('a1')).toBe('unseen');
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('消息：标记已看与删除', () => {
  it('markItemsSeen 只改其中没看过的；撤销恢复成未看', async () => {
    await markItemsSeen(['a1', 'a2']);
    expect(repo.setItemsStatus).toHaveBeenCalledWith(['a1'], 'seen');
    expect(statusOf('a1')).toBe('seen');
    lastToast().undo!();
    await flush();
    expect(statusOf('a1')).toBe('unseen');
    expect(statusOf('a2')).toBe('seen');
  });

  it('deleteItems 置 ignored，列表里不再出现；toast 说清楚并带撤销，撤销各回删除前的状态', async () => {
    expect(await deleteItems(['a1', 'a2'])).toBe(true);
    expect(repo.setItemsStatus).toHaveBeenCalledWith(['a1', 'a2'], 'ignored');
    expect(statusOf('a1')).toBe('ignored');
    expect(filterItems(s().items, { ...defaultFilters(), time: 'all' }).map(i => i.id)).toEqual(['b1', 'c1']);
    expect(lastToast().message).toBe('已删除 2 条，不会再出现在订阅里');

    lastToast().undo!();
    await flush();
    expect(statusOf('a1')).toBe('unseen');
    expect(statusOf('a2')).toBe('seen');
  });

  it('deleteItems 落库失败：回滚、报错、不弹成功 toast，返回 false', async () => {
    repo.setItemsStatus.mockRejectedValueOnce(new Error('坏了'));
    expect(await deleteItems(['a1'])).toBe(false);
    expect(statusOf('a1')).toBe('unseen');
    expect(toast.error).toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('取消订阅多个', () => {
  it('逐个删、最后统一重读；删掉的源从订阅源筛选里拿掉，范围不动', async () => {
    useInboxStore.setState({ scope: { kind: 'folder', folderId: 'd1' }, filters: { ...s().filters, feedIds: ['a', 'c'] } });
    await s().deleteFeeds(['a', 'b']);
    expect(repo.deleteFeed.mock.calls).toEqual([['a'], ['b']]);
    expect(repo.listFeeds).toHaveBeenCalledTimes(1);
    expect(repo.listItems).toHaveBeenCalledTimes(1);
    expect(s().scope).toEqual({ kind: 'folder', folderId: 'd1' });
    expect(s().filters.feedIds).toEqual(['c']);
  });
});

describe('取消订阅：延迟真删 + 撤销', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const ALL_FEEDS = () => [feed('a', 'd1'), feed('b', null), feed('c', 'd2', false)];
  const ALL_ITEMS = () => [item('a1', 'a', 'unseen'), item('b1', 'b', 'unseen'), item('c1', 'c', 'unseen')];
  /** 撤销 / 真删后的重读是一串 await，没有定时器，排空微任务就够 */
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const feedIds = () => s().feeds.map(f => f.id);
  const itemIds = () => s().items.map(i => i.id);

  it('立即从源与条目里拿掉、从订阅源筛选里剔掉；库里先不动，到点才逐个真删并重读', async () => {
    useInboxStore.setState({ filters: { ...s().filters, feedIds: ['a', 'c'] } });
    s().unsubscribeFeeds(['a', 'b']);
    expect(feedIds()).toEqual(['c']);
    expect(itemIds()).toEqual(['c1']);
    expect(s().filters.feedIds).toEqual(['c']);
    expect(repo.deleteFeed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS - 1);
    expect(repo.deleteFeed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(repo.deleteFeed.mock.calls).toEqual([['a'], ['b']]);
    expect(repo.listFeeds).toHaveBeenCalledTimes(1);
    expect(repo.listItems).toHaveBeenCalledTimes(1);
  });

  it('撤销窗口内重读（调度器拉完会整表重读）不把它们读回来', async () => {
    const undo = s().unsubscribeFeeds(['a']);
    repo.listFeeds.mockResolvedValueOnce(ALL_FEEDS());
    repo.listItems.mockResolvedValueOnce(ALL_ITEMS());
    await s().loadFeeds();
    await s().loadItems();
    expect(feedIds()).toEqual(['b', 'c']);
    expect(itemIds()).toEqual(['b1', 'c1']);
    undo();
    await settle();
  });

  it('撤销：从库里原样读回，到点也不删', async () => {
    const undo = s().unsubscribeFeeds(['a']);
    repo.listFeeds.mockResolvedValueOnce(ALL_FEEDS());
    repo.listItems.mockResolvedValueOnce(ALL_ITEMS());
    undo();
    await settle();
    expect(feedIds()).toEqual(['a', 'b', 'c']);
    expect(itemIds()).toEqual(['a1', 'b1', 'c1']);

    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS);
    expect(repo.deleteFeed).not.toHaveBeenCalled();
  });

  it('真删之后再撤销什么也不做；不存在的、已在撤销窗口里的 id 跳过', async () => {
    const undo = s().unsubscribeFeeds(['a', 'zzz']);
    const again = s().unsubscribeFeeds(['a']);
    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS);
    expect(repo.deleteFeed.mock.calls).toEqual([['a']]);

    repo.listFeeds.mockClear();
    undo();
    again();
    await settle();
    expect(repo.listFeeds).not.toHaveBeenCalled();
  });

  it('真删失败：报错并重读', async () => {
    repo.deleteFeed.mockRejectedValueOnce(new Error('坏了'));
    s().unsubscribeFeeds(['a']);
    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS);
    expect(toast.error).toHaveBeenCalledWith('没改成：坏了');
    expect(repo.listFeeds).toHaveBeenCalledTimes(1);
  });

  it('撤销窗口内重新订阅同一个源：不重插，复活进这次的主题、算作新增；同批其它源照常到点删除', async () => {
    s().unsubscribeFeeds(['a', 'b']);
    repo.listFeeds.mockResolvedValue(ALL_FEEDS());
    const added = await s().followDirectoryFeeds(
      [{ title: 'a', url: 'https://a.example.com/feed', lang: 'zh', desc: '' }], 'd2',
    );
    expect(added).toEqual(['a']);
    expect(repo.insertFeed).not.toHaveBeenCalled();
    expect(repo.setFeedsFolder).toHaveBeenCalledWith(['a'], 'd2');
    expect(feedIds()).toEqual(['a', 'c']);

    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS);
    expect(repo.deleteFeed.mock.calls).toEqual([['b']]);
    repo.listFeeds.mockResolvedValue([]);
  });

  it('复活后撤销那次取消订阅：只读回同批其它源，复活的那个不受影响；之后再取消订阅它照常进新一批', async () => {
    const undo = s().unsubscribeFeeds(['a', 'b']);
    repo.listFeeds.mockResolvedValue(ALL_FEEDS());
    await s().followDirectoryFeeds([{ title: 'a', url: 'https://a.example.com/feed', lang: 'zh', desc: '' }], null);
    undo();
    await settle();
    expect(feedIds()).toEqual(['a', 'b', 'c']);
    s().unsubscribeFeeds(['a']);
    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS);
    expect(repo.deleteFeed.mock.calls).toEqual([['a']]);
    repo.listFeeds.mockResolvedValue([]);
  });

  it('feedActions.unsubscribeFeeds：toast 报名字 / 个数，带撤销，duration 与撤销窗口同长', async () => {
    unsubscribeFeeds([feed('a', 'd1')]);
    const [, options] = toast.mock.calls.at(-1) as [string, { duration: number }];
    expect(lastToast()).toMatchObject({ message: '已取消订阅《a》', label: '撤销' });
    expect(options.duration).toBe(UNSUBSCRIBE_UNDO_MS);
    expect(feedIds()).toEqual(['b', 'c']);
    lastToast().undo!();
    await settle();

    unsubscribeFeeds([feed('b', null), feed('c', 'd2')]);
    expect(lastToast().message).toBe('已取消订阅 2 个订阅源');
    lastToast().undo!();
    await settle();
    await vi.advanceTimersByTimeAsync(UNSUBSCRIBE_UNDO_MS);
    expect(repo.deleteFeed).not.toHaveBeenCalled();
  });
});

describe('从目录订阅进主题', () => {
  const entry = (title: string, url = `https://${title}.example.com/feed`) => ({ title, url, lang: 'zh' as const, desc: '' });

  it('followToTopic：新源落进主题，toast 报名字与主题；撤销删掉新订上的源', async () => {
    await followToTopic([entry('甲')], 'd2');
    expect(repo.insertFeed).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://甲.example.com/feed', folderId: 'd2' }));
    expect(lastToast()).toMatchObject({ message: '已订阅《甲》，放在「设计」', label: '撤销' });
    lastToast().undo!();
    await flush();
    expect(repo.deleteFeed.mock.calls).toEqual([['n1']]);
  });

  it('多个报个数，未分类报「未分类」；都已订阅过就不给撤销', async () => {
    await followToTopic([entry('甲'), entry('乙')], null);
    expect(lastToast().message).toBe('已订阅 2 个源，放在「未分类」');

    useInboxStore.setState({ feeds: [feed('a', 'd1')] });
    await followToTopic([entry('a', 'https://a.example.com/feed')], 'd1');
    expect(lastToast()).toMatchObject({ message: '这些订阅源都已经订过了', undo: undefined });
  });

  it('createTopicAndFollow：建主题并订进去；撤销先删源再删这个新主题', async () => {
    await createTopicAndFollow([entry('甲')], '新主题');
    expect(repo.insertFolder).toHaveBeenCalledWith('新主题');
    expect(repo.insertFeed).toHaveBeenCalledWith(expect.objectContaining({ folderId: 'new-新主题' }));
    expect(lastToast()).toMatchObject({ message: '已订阅《甲》，放在「新主题」', label: '撤销' });
    lastToast().undo!();
    await flush();
    expect(repo.deleteFeed).toHaveBeenCalledWith('n1');
    expect(repo.deleteFolder).toHaveBeenCalledWith('new-新主题');
    expect(repo.deleteFeed.mock.invocationCallOrder[0]).toBeLessThan(repo.deleteFolder.mock.invocationCallOrder[0]);
  });

  it('createTopicAndFollow：一个都没订上就删掉刚建的空主题；建主题失败只报错', async () => {
    await createTopicAndFollow([entry('a', 'https://a.example.com/feed')], '空的');
    expect(repo.deleteFolder).toHaveBeenCalledWith('new-空的');
    expect(repo.insertFeed).not.toHaveBeenCalled();

    repo.insertFolder.mockRejectedValueOnce(new Error('坏了'));
    await createTopicAndFollow([entry('甲')], '新');
    expect(toast.error).toHaveBeenCalledWith('新建分类失败：坏了');
    expect(repo.insertFeed).not.toHaveBeenCalled();
  });
});

describe('在主题页添加订阅源', () => {
  it('addFeed 带 folderId 就直接放进那个主题；不带进未分类（关注在服务里走，界面调 feeds.follow）', async () => {
    const call = vi.fn(async () => ({ feedId: 'n1', title: 'n1', siteUrl: null, itemCount: 0 }));
    __setApiForTests({ call, onChange: () => () => {} } as unknown as ApiClient);
    repo.listFeeds.mockResolvedValue([{ id: 'n1', folderId: 'd2' }]);
    try {
      await expect(s().addFeed('https://x.example.com/feed', 'd2')).resolves.toMatchObject({ id: 'n1' });
      expect(call).toHaveBeenLastCalledWith('feeds.follow', { url: 'https://x.example.com/feed', folderId: 'd2' });
      await s().addFeed('https://y.example.com/feed');
      expect(call).toHaveBeenLastCalledWith('feeds.follow', { url: 'https://y.example.com/feed', folderId: null });
    } finally {
      __setApiForTests(null);
    }
  });

  it('importFeeds：没带分组的进给定主题，带分组的仍按分组名', async () => {
    await s().importFeeds([
      { title: '甲', url: 'https://jia.example.com/feed' },
      { title: '乙', url: 'https://yi.example.com/feed', folder: '科技' },
    ], 'd2');
    expect(repo.insertFeed.mock.calls.map(([arg]) => (arg as { folderId: string | null }).folderId)).toEqual(['d2', 'd1']);
  });
});
