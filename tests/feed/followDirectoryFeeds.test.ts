/**
 * 收件箱 · 从内置目录关注
 *
 * followDirectoryFeeds 是 importFeeds 的薄封装（目录条目少一个 siteUrl），所以这里只钉三件事：
 * 已经在库里的 url 一条都不重登，返回的是真正新增的源 id（撤销订阅按它删），带 folderId 时新源落进那个主题。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feed } from '@/services/feed/types';

const insertFeed = vi.fn(async (input: { url: string }) => ({ id: `id:${input.url}` }));
const listFeeds = vi.fn(async (): Promise<Feed[]> => []);
vi.mock('@/services/feed/feedRepo', () => ({
  // 界面 feedRepo 壳的几样（架构 v2 任务 B2：拉取在服务里，壳只转一句）
  refreshFeeds: async () => undefined,
  refreshDueFeeds: async () => undefined,
  ownFeedWritesInFlight: () => 0,
  listFeeds: (...args: unknown[]) => listFeeds(...(args as [])),
  insertFeed: (...args: unknown[]) => insertFeed(...(args as [{ url: string }])),
  listItems: async () => [],
  countUnseenSince: async () => 0,
  listDueFeeds: async () => [],
  updateFeed: async () => undefined,
  deleteFeed: async () => undefined,
  insertItemsIgnore: async () => 0,
  setItemStatus: async () => undefined,
  markSaved: async () => undefined,
  archiveOlderThan: async () => 0,
}));

import { useInboxStore } from '@/stores/inboxStore';

const EXISTING: Feed = {
  id: 'f1', title: 'OpenAI News', url: 'https://openai.com/news/rss.xml', siteUrl: null,
  iconDataUrl: null, intervalMin: 60, enabled: true, etag: null, lastModified: null,
  lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 1,
};

beforeEach(() => {
  insertFeed.mockClear();
  listFeeds.mockClear();
  listFeeds.mockResolvedValue([EXISTING]);
  useInboxStore.setState({ feeds: [EXISTING], items: [], unseenTodayCount: 0 });
});

describe('followDirectoryFeeds', () => {
  it('已关注的 url 跳过，只登记新的，返回新增源的 id', async () => {
    const added = await useInboxStore.getState().followDirectoryFeeds([
      { title: 'OpenAI News', url: 'https://openai.com/news/rss.xml', lang: 'en', desc: '官方动态' },
      { title: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/', lang: 'en', desc: 'LLM 实践笔记' },
      { title: '阮一峰的网络日志', url: 'https://www.ruanyifeng.com/blog/atom.xml', lang: 'zh', desc: '科技爱好者周刊' },
    ]);

    expect(added).toEqual(['id:https://simonwillison.net/atom/everything/', 'id:https://www.ruanyifeng.com/blog/atom.xml']);
    expect(insertFeed).toHaveBeenCalledTimes(2);
    expect(insertFeed.mock.calls.map(([arg]) => (arg as { url: string }).url)).toEqual([
      'https://simonwillison.net/atom/everything/',
      'https://www.ruanyifeng.com/blog/atom.xml',
    ]);
    // 目录不带首页地址，siteUrl 一律留空，等首次拉取时由 feed 自报。
    expect(insertFeed.mock.calls[0][0]).toMatchObject({ title: 'Simon Willison', siteUrl: null, folderId: null });
  });

  it('带 folderId 时新源都落进那个主题', async () => {
    const added = await useInboxStore.getState().followDirectoryFeeds([
      { title: 'Simon Willison', url: 'https://simonwillison.net/atom/everything/', lang: 'en', desc: 'LLM 实践笔记' },
    ], 'd1');

    expect(added).toEqual(['id:https://simonwillison.net/atom/everything/']);
    expect(insertFeed.mock.calls[0][0]).toMatchObject({ folderId: 'd1' });
  });

  it('全都已关注时不打库，返回空', async () => {
    const added = await useInboxStore.getState().followDirectoryFeeds([
      { title: 'OpenAI News', url: 'https://openai.com/news/rss.xml', lang: 'en', desc: '官方动态' },
    ]);

    expect(added).toEqual([]);
    expect(insertFeed).not.toHaveBeenCalled();
  });
});
