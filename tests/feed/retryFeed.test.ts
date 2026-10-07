/**
 * 收件箱 · 管理订阅里的「重试」（订阅页动态与管理订阅方案批 3 §3.1）
 *
 * 覆盖 inboxStore.retryFeed：不管到没到期单拉这一个源（与调度器同一层 fetchFeed），之后重读源、条目与未看计数，
 * 按拉取后的 failCount / lastError 判成败（失败带上原因）；源已不在直接报失败；落库本身出错也算失败。
 * repo 与 fetchFeed 全部桩掉，「库」就是这里的 rows。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Feed } from '@/services/feed/types';

const db = vi.hoisted(() => ({ rows: [] as unknown[] }));
const repo = vi.hoisted(() => ({
  listFeeds: vi.fn(async () => db.rows),
  listItems: vi.fn(async (): Promise<unknown[]> => []),
  countUnseenSince: vi.fn(async () => 0),
}));
const fetchFeed = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock('@/services/feed/feedRepo', () => ({
  ...repo,
  listFolders: async () => [],
  listDueFeeds: async () => [],
  archiveOlderThan: async () => 0,
}));
vi.mock('@/services/feed/fetchFeed', () => ({ fetchFeed }));

import { useInboxStore } from '@/stores/inboxStore';

const feed = (patch: Partial<Feed> = {}): Feed => ({
  id: 'a', title: '少数派', url: 'https://a.example.com/feed', siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: 1, lastError: 'HTTP 503', failCount: 4, folderId: null,
  createdAt: 0, ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.rows = [feed()];
  useInboxStore.setState({ feeds: [feed()], items: [], unseenTodayCount: 0 });
});

describe('retryFeed', () => {
  it('拉成功：fetchFeed 拿的是这个源，之后重读源 / 条目 / 未看计数，失败记录清掉就报成功', async () => {
    fetchFeed.mockImplementation(async () => {
      db.rows = [feed({ failCount: 0, lastError: null })];
      return { outcome: 'updated', added: 0 };
    });
    await expect(useInboxStore.getState().retryFeed('a')).resolves.toEqual({ ok: true });
    expect(fetchFeed).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
    expect(repo.listFeeds).toHaveBeenCalled();
    expect(repo.listItems).toHaveBeenCalled();
    expect(repo.countUnseenSince).toHaveBeenCalled();
    expect(useInboxStore.getState().feeds[0]).toMatchObject({ failCount: 0, lastError: null });
  });

  it('还是没拉下来：报失败，原因是拉取后记下的 lastError', async () => {
    fetchFeed.mockImplementation(async () => {
      db.rows = [feed({ failCount: 5, lastError: 'HTTP 403' })];
      return { outcome: 'failed', added: 0, error: 'HTTP 403' };
    });
    await expect(useInboxStore.getState().retryFeed('a')).resolves.toEqual({ ok: false, error: 'HTTP 403' });
    expect(useInboxStore.getState().feeds[0].failCount).toBe(5);
  });

  it('落库本身出错（fetchFeed 抛出）：报失败，原因是抛出的错', async () => {
    fetchFeed.mockRejectedValue(new Error('database is locked'));
    await expect(useInboxStore.getState().retryFeed('a')).resolves.toEqual({ ok: false, error: 'database is locked' });
    expect(repo.listFeeds).toHaveBeenCalled();
  });

  it('源已经不在了：不拉，直接报失败', async () => {
    const result = await useInboxStore.getState().retryFeed('gone');
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(fetchFeed).not.toHaveBeenCalled();
  });
});
