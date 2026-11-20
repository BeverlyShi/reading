/**
 * 收件箱 · 打开条目时补全正文
 *
 * 覆盖：feed 自带全文的不抓／没有原文链接的不抓／抓到就落库并就地补进内存／抓取和落库
 * 失败都不往外抛（阅读页退化）／同一条并发只抓一次。抓取与 repo 全部桩掉，不打网络也不碰库。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FeedItem } from '@/services/feed/types';

const fetchFullContent = vi.fn(async (_url: string): Promise<string | null> => null);
vi.mock('@/services/feed/fetchFullContent', () => ({
  fetchFullContent: (url: string) => fetchFullContent(url),
}));

const updateItemContent = vi.fn(async () => undefined);
vi.mock('@/services/feed/feedRepo', () => ({
  listFeeds: async () => [],
  listItems: async () => [],
  countUnseenSince: async () => 0,
  listDueFeeds: async () => [],
  insertFeed: async () => undefined,
  updateFeed: async () => undefined,
  deleteFeed: async () => undefined,
  insertItemsIgnore: async () => 0,
  setItemStatus: async () => undefined,
  updateItemContent: (...args: unknown[]) => updateItemContent(...(args as [])),
  markFeedSeen: async () => 0,
  markSaved: async () => undefined,
  archiveOlderThan: async () => 0,
}));

import { useInboxStore } from '@/stores/inboxStore';

function makeItem(patch: Partial<FeedItem> = {}): FeedItem {
  return {
    id: 'i1',
    feedId: 'f1',
    guid: 'g1',
    title: '第一篇',
    link: 'https://a.example.com/1',
    summary: '只给了摘要',
    contentHtml: null,
    publishedAt: null,
    fetchedAt: 0,
    status: 'seen',
    savedBookId: null,
    ...patch,
  };
}

beforeEach(() => {
  fetchFullContent.mockClear();
  fetchFullContent.mockResolvedValue('<p>抓回来的全文</p>');
  updateItemContent.mockClear();
  updateItemContent.mockResolvedValue(undefined);
});

describe('ensureContent', () => {
  it('YouTube 视频不抓（阅读面板直接嵌播放器）', async () => {
    useInboxStore.setState({ items: [makeItem({ link: 'https://www.youtube.com/watch?v=2hJkprFnzhY' })] });
    await useInboxStore.getState().ensureContent('i1');
    expect(fetchFullContent).not.toHaveBeenCalled();
  });

  it('feed 自带全文的不再抓', async () => {
    useInboxStore.setState({ items: [makeItem({ contentHtml: '<p>源里就有</p>' })] });
    await useInboxStore.getState().ensureContent('i1');
    expect(fetchFullContent).not.toHaveBeenCalled();
  });

  it('没有原文链接的不抓（抓也没地方抓）', async () => {
    useInboxStore.setState({ items: [makeItem({ link: null })] });
    await useInboxStore.getState().ensureContent('i1');
    expect(fetchFullContent).not.toHaveBeenCalled();
  });

  it('抓到就落库，并且只补这一条的内存态', async () => {
    useInboxStore.setState({ items: [makeItem(), makeItem({ id: 'i2' })] });
    await useInboxStore.getState().ensureContent('i1');

    expect(fetchFullContent).toHaveBeenCalledWith('https://a.example.com/1');
    expect(updateItemContent).toHaveBeenCalledWith('i1', '<p>抓回来的全文</p>');
    const items = useInboxStore.getState().items;
    expect(items[0].contentHtml).toBe('<p>抓回来的全文</p>');
    expect(items[1].contentHtml).toBeNull();
  });

  it('抓不到就什么都不写，也不抛', async () => {
    fetchFullContent.mockResolvedValue(null);
    useInboxStore.setState({ items: [makeItem()] });

    await expect(useInboxStore.getState().ensureContent('i1')).resolves.toBeUndefined();
    expect(updateItemContent).not.toHaveBeenCalled();
    expect(useInboxStore.getState().items[0].contentHtml).toBeNull();
  });

  it('落库失败也不抛（阅读页只是退回摘要）', async () => {
    updateItemContent.mockRejectedValue(new Error('database is locked'));
    useInboxStore.setState({ items: [makeItem()] });

    await expect(useInboxStore.getState().ensureContent('i1')).resolves.toBeUndefined();
  });

  it('同一条并发只抓一次（StrictMode 双调 effect 不该敲两遍人家的站）', async () => {
    useInboxStore.setState({ items: [makeItem()] });
    await Promise.all([
      useInboxStore.getState().ensureContent('i1'),
      useInboxStore.getState().ensureContent('i1'),
    ]);
    expect(fetchFullContent).toHaveBeenCalledTimes(1);
  });
});
