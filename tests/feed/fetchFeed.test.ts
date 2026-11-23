/**
 * 收件箱 · 单源拉取
 *
 * 覆盖（技术方案 §5.1）：条件请求头 / 304 只更新时间 / 2xx 入库并回写 etag /
 * 首次拉取截到最近 30 条 / 失败累加 fail_count 记 last_error。
 * fetch 与 repo 全走 deps 注入，不打网络也不碰库。
 */
import { describe, it, expect, vi } from 'vitest';
import { fetchFeed } from '../../src/services/feed/fetchFeed';
import { DEFAULT_RSSHUB_INSTANCE } from '../../src/services/feed/rsshub';
import type { FeedPatch } from '../../src/services/feed/feedRepo';
import { unseenFeedIds } from '../../src/stores/inboxStore';
import type { Feed, FeedItem, FeedItemStatus, ParsedItem } from '../../src/services/feed/types';

function makeFeed(patch: Partial<Feed> = {}): Feed {
  return {
    id: 'feed-1',
    title: '灯下漫笔',
    url: 'https://dengxia.example.com/feed.xml',
    siteUrl: null,
    iconDataUrl: null,
    intervalMin: 60,
    enabled: true,
    etag: null,
    lastModified: null,
    lastFetchedAt: null,
    lastError: null,
    failCount: 0,
    folderId: null,
    createdAt: 0,
    ...patch,
  };
}

/** 记账用的假 repo：只把调用记下来。 */
function makeRepo() {
  const inserted: Array<{ feedId: string; items: ParsedItem[]; status?: FeedItemStatus }> = [];
  const patches: FeedPatch[] = [];
  return {
    inserted,
    patches,
    async insertItemsIgnore(feedId: string, items: ParsedItem[], status?: FeedItemStatus) {
      inserted.push({ feedId, items, status });
      return items.length;
    },
    async updateFeed(_id: string, patch: FeedPatch) {
      patches.push(patch);
    },
  };
}

function rss(items: string): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>灯下漫笔</title><link>https://dengxia.example.com</link><description>笔记</description>
    ${items}</channel></rss>`;
}

const TWO_ITEMS = rss(`
  <item><title>第一篇</title><link>https://dengxia.example.com/1</link><guid>a1</guid>
    <pubDate>Tue, 09 Sep 2026 08:00:00 GMT</pubDate><description>第一篇摘要</description></item>
  <item><title>第二篇</title><link>https://dengxia.example.com/2</link><guid>a2</guid>
    <pubDate>Mon, 08 Sep 2026 08:00:00 GMT</pubDate><description>第二篇摘要</description></item>
`);

function response(init: { status: number; body?: string; headers?: Record<string, string> }): Response {
  return {
    ok: init.status >= 200 && init.status < 300,
    status: init.status,
    headers: new Headers(init.headers ?? {}),
    text: async () => init.body ?? '',
  } as unknown as Response;
}

describe('fetchFeed · 2xx', () => {
  it('条目入库，etag / last_modified 回写，fail_count 归零', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({
      status: 200,
      body: TWO_ITEMS,
      headers: { etag: 'W/"v2"', 'last-modified': 'Tue, 09 Sep 2026 08:30:00 GMT' },
    }));

    const result = await fetchFeed(makeFeed({ lastFetchedAt: 1000, failCount: 2 }), {
      fetchImpl, repo, now: () => 9999,
    });

    expect(result).toEqual({ outcome: 'updated', added: 2 });
    expect(repo.inserted[0].items.map(i => i.guid)).toEqual(['a1', 'a2']);
    expect(repo.patches).toEqual([{
      etag: 'W/"v2"',
      lastModified: 'Tue, 09 Sep 2026 08:30:00 GMT',
      lastFetchedAt: 9999,
      lastError: null,
      failCount: 0,
    }]);
  });

  it('带上条件请求头与统一 UA', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: TWO_ITEMS }));

    await fetchFeed(
      makeFeed({ lastFetchedAt: 1000, etag: 'W/"v1"', lastModified: 'Mon, 08 Sep 2026 08:00:00 GMT' }),
      { fetchImpl, repo },
    );

    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.headers).toEqual({
      'User-Agent': 'Wenji/1.0',
      'If-None-Match': 'W/"v1"',
      'If-Modified-Since': 'Mon, 08 Sep 2026 08:00:00 GMT',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('首次拉取（没拉过）只留最近 30 条', async () => {
    const many = Array.from({ length: 40 }, (_, i) => `
      <item><title>第 ${i} 篇</title><link>https://dengxia.example.com/p${i}</link><guid>g${i}</guid>
        <pubDate>${new Date(Date.UTC(2026, 8, 1) + i * 3600_000).toUTCString()}</pubDate></item>`).join('');
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: rss(many) }));

    const result = await fetchFeed(makeFeed({ lastFetchedAt: null }), { fetchImpl, repo });

    expect(result.added).toBe(30);
    const guids = repo.inserted[0].items.map(i => i.guid);
    expect(guids).toHaveLength(30);
    // 留下的是最近的 30 条（g39 最新，g10 是第 30 新）
    expect(guids[0]).toBe('g39');
    expect(guids).toContain('g10');
    expect(guids).not.toContain('g9');
  });

  it('rsshub:// 的源按当前实例发请求（库里存的还是原地址）', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: TWO_ITEMS }));

    // 推特路由例外（改走 fxtwitter，见 xFeed.test.ts），这里用别的路由
    await fetchFeed(makeFeed({ url: 'rsshub://github/repos/x', lastFetchedAt: 1 }), { fetchImpl, repo });

    expect(fetchImpl.mock.calls[0][0]).toBe(`${DEFAULT_RSSHUB_INSTANCE}/github/repos/x`);
  });

  it('首次拉取入库算已看，之后拉到的新条目才是未看', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: TWO_ITEMS }));

    await fetchFeed(makeFeed({ lastFetchedAt: null }), { fetchImpl, repo });
    expect(repo.inserted[0].status).toBe('seen');

    await fetchFeed(makeFeed({ lastFetchedAt: 1000 }), { fetchImpl, repo });
    expect(repo.inserted[1].status).toBe('unseen');
  });

  it('首次拉取之后，这个源不在左栏红点的集合里', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: TWO_ITEMS }));

    await fetchFeed(makeFeed({ lastFetchedAt: null }), { fetchImpl, repo });
    const { feedId, items, status } = repo.inserted[0];
    const stored: FeedItem[] = items.map((it, i) => ({
      id: `i${i}`, feedId, guid: it.guid, title: it.title, link: it.link, summary: it.summary,
      contentHtml: it.contentHtml, publishedAt: it.publishedAt, fetchedAt: 0,
      status: status ?? 'unseen', savedBookId: null,
    }));
    expect(unseenFeedIds(stored).has('feed-1')).toBe(false);
  });

  it('首次拉取失败后再拉成功，仍按首次处理（算已看）', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: TWO_ITEMS }));

    // 失败只累加 fail_count，lastFetchedAt 仍是 null 的那份 Feed 交给下一轮
    await fetchFeed(makeFeed({ lastFetchedAt: null, failCount: 1 }), { fetchImpl, repo });
    expect(repo.inserted[0].status).toBe('seen');
  });

  it('增量拉取不截断', async () => {
    const repo = makeRepo();
    const many = Array.from({ length: 40 }, (_, i) =>
      `<item><title>第 ${i} 篇</title><guid>g${i}</guid></item>`).join('');
    const fetchImpl = vi.fn(async () => response({ status: 200, body: rss(many) }));

    const result = await fetchFeed(makeFeed({ lastFetchedAt: 1 }), { fetchImpl, repo });
    expect(result.added).toBe(40);
  });
});

describe('fetchFeed · 304', () => {
  it('内容没变：不入库，只更新 last_fetched_at 并清掉失败记录', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 304 }));

    const result = await fetchFeed(makeFeed({ lastFetchedAt: 1, etag: 'W/"v1"' }), {
      fetchImpl, repo, now: () => 4242,
    });

    expect(result).toEqual({ outcome: 'notModified', added: 0 });
    expect(repo.inserted).toHaveLength(0);
    expect(repo.patches).toEqual([{ lastFetchedAt: 4242, lastError: null, failCount: 0 }]);
  });
});

describe('fetchFeed · 失败', () => {
  it('HTTP 错误：fail_count++、last_error 记原文，不入库', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 500 }));

    const result = await fetchFeed(makeFeed({ failCount: 2 }), { fetchImpl, repo, now: () => 7 });

    expect(result.outcome).toBe('failed');
    expect(result.error).toBe('HTTP 500');
    expect(repo.inserted).toHaveLength(0);
    expect(repo.patches).toEqual([{ lastFetchedAt: 7, lastError: 'HTTP 500', failCount: 3 }]);
  });

  it('网络抛错同样只记账，不往外抛', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => { throw new Error('timed out'); });

    const result = await fetchFeed(makeFeed(), { fetchImpl, repo });
    expect(result).toEqual({ outcome: 'failed', added: 0, error: 'timed out' });
    expect(repo.patches[0].failCount).toBe(1);
  });

  it('拉回来的不是 feed：解析报错也走失败分支', async () => {
    const repo = makeRepo();
    const fetchImpl = vi.fn(async () => response({ status: 200, body: '<html>登录页</html>' }));

    const result = await fetchFeed(makeFeed(), { fetchImpl, repo });
    expect(result.outcome).toBe('failed');
    expect(repo.patches[0].lastError).toBeTruthy();
  });
});
