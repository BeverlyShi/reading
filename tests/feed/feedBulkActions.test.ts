/**
 * 收件箱 · 订阅源的批量动作与撤销（订阅页表格化方案 §6–8）
 *
 * 覆盖 store 的批量动作（乐观更新、落库失败回滚并报错）与 feedActions 的 toast + 撤销：
 * 移动主题（各回各家）、新建主题并移入（移回 + 删主题）、暂停 / 恢复（各回原开关）、批量标记已看（只恢复这次改的）、
 * 删除消息（置 ignored、列表里消失、撤销各回删除前的状态）；
 * 多源取消订阅一次重读；在主题页添加订阅源 / 导入 OPML 落进那个主题。repo 与 sonner 全部桩掉。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  ...repo,
  listFolders: async () => [],
  listDueFeeds: async () => [],
  updateFeed: async () => undefined,
  insertItemsIgnore: async () => 0,
  markSaved: async () => undefined,
  archiveOlderThan: async () => 0,
}));
const discover = vi.hoisted(() => vi.fn(async (url: string) => ({ feedUrl: url, iconUrl: undefined })));
vi.mock('@/services/feed/discoverFeed', () => ({ discoverFeed: discover }));
vi.mock('@/services/feed/fetchFeed', () => ({ fetchFeed: async () => ({ added: 0, outcome: 'ok' }) }));
vi.mock('@/services/feed/fetchFavicon', () => ({ fetchFavicon: async () => null }));
vi.mock('@/services/httpClient', () => ({ appFetch: async () => ({ text: async () => '' }) }));

import { useInboxStore } from '@/stores/inboxStore';
import { defaultFilters, filterItems } from '@/services/feed/feedTable';
import {
  createTopicAndMove, deleteItems, markFeedsSeen, markItemsSeen, moveFeeds, toggleFeedsPaused,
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
    expect(message).toBe('已新建主题「阅读」，并把订阅源移了进去');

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

describe('在主题页添加订阅源', () => {
  it('addFeed 带 folderId 就直接放进那个主题；不带进未分类', async () => {
    await s().addFeed('https://x.example.com/feed', 'd2');
    expect(repo.insertFeed).toHaveBeenLastCalledWith(expect.objectContaining({ folderId: 'd2' }));
    await s().addFeed('https://y.example.com/feed');
    expect(repo.insertFeed).toHaveBeenLastCalledWith(expect.objectContaining({ folderId: null }));
  });

  it('importFeeds：没带分组的进给定主题，带分组的仍按分组名', async () => {
    await s().importFeeds([
      { title: '甲', url: 'https://jia.example.com/feed' },
      { title: '乙', url: 'https://yi.example.com/feed', folder: '科技' },
    ], 'd2');
    expect(repo.insertFeed.mock.calls.map(([arg]) => (arg as { folderId: string | null }).folderId)).toEqual(['d2', 'd1']);
  });
});
