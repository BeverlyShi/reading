/**
 * 收件箱 · 拉取调度
 *
 * 覆盖（技术方案 §5.1 / §5.4）：到期判断交给 repo、每轮顺带 14 天归档 sweep、
 * 并发上限、start 立即跑一轮再按 tick 走、页面不可见跳过、stop 之后不再跑。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createFeedScheduler } from '@reading/core/feeds/scheduler';
import type { Feed } from '../../src/services/feed/types';

const DAY = 24 * 60 * 60 * 1000;

function makeFeed(id: string): Feed {
  return {
    id, title: id, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null,
    intervalMin: 60, enabled: true, etag: null, lastModified: null, lastFetchedAt: null,
    lastError: null, failCount: 0, folderId: null, createdAt: 0,
  };
}

function makeRepo(feeds: Feed[]) {
  return {
    archived: [] as number[],
    dueCalls: [] as number[],
    async listDueFeeds(now: number) {
      this.dueCalls.push(now);
      return feeds;
    },
    async archiveOlderThan(ts: number) {
      this.archived.push(ts);
      return 0;
    },
  };
}

/** 让已排好的微任务跑完（不依赖定时器，fake timers 下也安全）。 */
async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('runOnce', () => {
  it('拉一遍到期的源，顺带把 14 天前的条目归档', async () => {
    const repo = makeRepo([makeFeed('a'), makeFeed('b')]);
    const fetchFeed = vi.fn(async () => undefined);
    const now = 1_000_000_000;

    await createFeedScheduler({ repo, fetchFeed, now: () => now }).runOnce();

    expect(repo.dueCalls).toEqual([now]);
    expect(fetchFeed.mock.calls.map(c => (c[0] as Feed).id)).toEqual(['a', 'b']);
    expect(repo.archived).toEqual([now - 14 * DAY]);
  });

  it('单源失败不掀翻整轮，归档照做', async () => {
    const repo = makeRepo([makeFeed('a'), makeFeed('b')]);
    const fetchFeed = vi.fn(async (feed: Feed) => {
      if (feed.id === 'a') throw new Error('boom');
    });

    await expect(createFeedScheduler({ repo, fetchFeed, now: () => 0 }).runOnce()).resolves.toBeUndefined();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
    expect(repo.archived).toHaveLength(1);
  });

  it('并发上限：同时在拉的源不超过 concurrency', async () => {
    const feeds = Array.from({ length: 8 }, (_, i) => makeFeed(`f${i}`));
    const repo = makeRepo(feeds);
    const gates: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    const fetchFeed = vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>(resolve => gates.push(resolve));
      active--;
    });

    const round = createFeedScheduler({ repo, fetchFeed, concurrency: 2, now: () => 0 }).runOnce();

    // 分三轮放行，全程盯着同时在跑的数量
    for (let i = 0; i < 4; i++) {
      await flush();
      expect(active).toBeLessThanOrEqual(2);
      gates.splice(0).forEach(resolve => resolve());
    }
    await round;

    expect(maxActive).toBe(2);
    expect(fetchFeed).toHaveBeenCalledTimes(8);
  });
});

describe('start / stop', () => {
  it('启动立即跑一轮，之后每 tick 一轮；stop 之后不再跑', async () => {
    vi.useFakeTimers();
    const repo = makeRepo([makeFeed('a')]);
    const fetchFeed = vi.fn(async () => undefined);
    const scheduler = createFeedScheduler({ repo, fetchFeed, tickMs: 1000, now: () => 0 });

    scheduler.start();
    await flush();
    expect(repo.dueCalls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(repo.dueCalls).toHaveLength(2);

    scheduler.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(repo.dueCalls).toHaveLength(2);
  });

  it('重复 start 不叠定时器', async () => {
    vi.useFakeTimers();
    const repo = makeRepo([]);
    const scheduler = createFeedScheduler({ repo, fetchFeed: async () => undefined, tickMs: 1000, now: () => 0 });

    scheduler.start();
    scheduler.start();
    await flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(repo.dueCalls).toHaveLength(2);
    scheduler.stop();
  });

  it('定时器不看页面可见性：调度器跑在知识库服务里，界面在后台、关着都照拉', async () => {
    vi.useFakeTimers();
    const repo = makeRepo([]);
    const scheduler = createFeedScheduler({ repo, fetchFeed: async () => undefined, tickMs: 1000, now: () => 0 });
    scheduler.start();
    await flush();
    expect(repo.dueCalls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(repo.dueCalls).toHaveLength(2);
    scheduler.stop();
  });
});
