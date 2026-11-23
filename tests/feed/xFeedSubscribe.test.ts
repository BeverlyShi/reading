/**
 * 订阅 · X 账号同一个只订一次（inboxStore.addFeed）
 *
 * x.com/h、x.com/h?reposts=1、rsshub://twitter/user/h 地址各不相同，库里的 UNIQUE(url) 拦不住，
 * 由 addFeed 按 handle 判重：已订过就报「已经订阅过」，不再插入。@handle 直接交给 addFeed 也能订上。
 * repo、发现、拉取全部桩掉，不碰库也不联网。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feed } from '@/services/feed/types';

const repo = vi.hoisted(() => ({
  listFeeds: vi.fn(async (): Promise<unknown[]> => []),
  listItems: vi.fn(async (): Promise<unknown[]> => []),
  countUnseenSince: vi.fn(async () => 0),
  insertFeed: vi.fn(async (input: { title: string; url: string }) => ({ id: 'new', ...input })),
}));
const discover = vi.hoisted(() => vi.fn(async (url: string) => ({ feedUrl: url, iconUrl: undefined as string | undefined })));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
vi.mock('@/services/feed/feedRepo', () => ({
  ...repo,
  listFolders: async () => [],
  listDueFeeds: async () => [],
  updateFeed: async () => undefined,
  archiveOlderThan: async () => 0,
}));
vi.mock('@/services/feed/discoverFeed', () => ({ discoverFeed: discover }));
vi.mock('@/services/feed/fetchFeed', () => ({ fetchFeed: async () => ({ added: 0, outcome: 'ok' }) }));
vi.mock('@/services/feed/fetchFavicon', () => ({ fetchFavicon: async () => null }));
vi.mock('@/services/httpClient', () => ({ appFetch: async () => new Response('{}', { status: 500 }) }));

import { useInboxStore } from '@/stores/inboxStore';

const feed = (id: string, url: string, title = id): Feed => ({
  id, title, url, siteUrl: null, iconDataUrl: null, intervalMin: 60, enabled: true,
  etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId: null, createdAt: 0,
});

beforeEach(() => {
  vi.clearAllMocks();
  useInboxStore.setState({ feeds: [], items: [] });
});

describe('addFeed · X 账号判重', () => {
  it.each([
    ['显示转推的订阅', 'https://x.com/dotey?reposts=1'],
    ['RSSHub 推特路由', 'rsshub://twitter/user/Dotey'],
    ['同一地址', 'https://x.com/dotey'],
  ])('已有%s：再订 x.com/dotey 报已订阅，不插入', async (_label, existingUrl) => {
    useInboxStore.setState({ feeds: [feed('old', existingUrl, '宝玉 (@dotey)')] });
    await expect(useInboxStore.getState().addFeed('https://x.com/dotey')).rejects.toThrow('@dotey');
    expect(repo.insertFeed).not.toHaveBeenCalled();
  });

  it('已订 x.com/dotey：再贴 RSSHub 路由也算同一个', async () => {
    useInboxStore.setState({ feeds: [feed('old', 'https://x.com/dotey')] });
    await expect(useInboxStore.getState().addFeed('rsshub://x/user/dotey')).rejects.toThrow();
    expect(repo.insertFeed).not.toHaveBeenCalled();
  });

  it('别的账号照常订；@handle 直接给 addFeed 也会先归一成 x.com 账号页', async () => {
    useInboxStore.setState({ feeds: [feed('old', 'https://x.com/dotey')] });
    await useInboxStore.getState().addFeed('@OpenAI');
    expect(discover).toHaveBeenCalledWith('https://x.com/openai');
    expect(repo.insertFeed).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://x.com/openai' }));
  });
});
