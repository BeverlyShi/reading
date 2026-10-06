/**
 * check_feeds：订阅内容的三档（更新概览 / 条目清单 / 读一篇）。
 *
 * 覆盖：不传参给概览（有未看的排前、总计、app 没开时注明数据截至上次拉取）、传 feed/period/query
 * 走清单（模糊匹配不命中给候选、period 把 status 放宽成 all、截断尾行、已收录带主题名、
 * 列清单不改状态）、传 item 读全文（库里有全文直接用、没有就现抓并回写、app 没开退回摘要、
 * 读完标已看、短 ID 不唯一给候选），以及 period 解析本身。
 */

import { describe, it, expect, vi } from 'vitest';

import { checkFeeds, parsePeriod } from '../checkFeeds.js';
import { McpToolError } from '../types.js';
import { book, deps, feed, feedItem, topic } from './stubs.js';

const DAY = 24 * 60 * 60 * 1000;
/** 2026-09-21 10:00 本机时间 */
const NOW = new Date(2026, 8, 21, 10, 0, 0).getTime();
const midnight = (offsetDays: number) => new Date(2026, 8, 21 + offsetDays).getTime();

const feeds = [
  feed({ id: 'f1', title: 'Latent Space', lastFetchedAt: 1_700_000_000_000 }),
  feed({ id: 'f2', title: 'Anthropic 工程博客' }),
  feed({ id: 'f3', title: 'Anthropic 新闻', lastError: 'HTTP 503' }),
];

describe('check_feeds · 第 1 档（不传参）', () => {
  const counts = [
    { feedId: 'f1', unseen: 0, today: 0 },
    { feedId: 'f2', unseen: 3, today: 2 },
    { feedId: 'f3', unseen: 1, today: 0 },
  ];

  it('有未看的排前面，给未看总数与源总数', async () => {
    const result = await checkFeeds({}, deps({
      listFeeds: async () => feeds,
      countFeedUpdates: async () => counts,
    })) as { feeds: Array<Record<string, unknown>>; total_feeds: number; total_unseen: number };

    expect(result.feeds.map(row => row.feed)).toEqual(['Anthropic 工程博客', 'Anthropic 新闻', 'Latent Space']);
    expect(result.feeds[0]).toMatchObject({ unseen: 3, today_new: 2 });
    expect(result.total_feeds).toBe(3);
    expect(result.total_unseen).toBe(4);
  });

  it('拉取失败的源带失败标记，数据截至时间取最近一次拉取', async () => {
    const result = await checkFeeds({}, deps({
      listFeeds: async () => feeds,
      countFeedUpdates: async () => counts,
    })) as { feeds: Array<Record<string, unknown>>; data_as_of: string };

    expect(result.feeds.find(row => row.feed === 'Anthropic 新闻')!.failing).toContain('HTTP 503');
    expect(result.data_as_of).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it('app 没开（依赖里没有拉新这件事）→ 注明数据截至上次拉取', async () => {
    const result = await checkFeeds({}, deps({ listFeeds: async () => feeds })) as { data_note: string };
    expect(result.data_note).toContain('未在运行');
    expect(result.data_note).toContain('数据截至上次拉取');
  });

  it('app 在跑 → 先让调度器拉一遍（限时 10 秒），不再说「截至上次拉取」', async () => {
    const refreshDueFeeds = vi.fn().mockResolvedValue(undefined);
    const result = await checkFeeds({}, deps({
      listFeeds: async () => feeds,
      refreshDueFeeds,
    })) as Record<string, unknown>;

    expect(refreshDueFeeds).toHaveBeenCalledWith(10_000);
    expect(result.data_note).toBeUndefined();
  });

  it('拉新失败不算故障：照常返回库里的，只补一句数据截至上次拉取', async () => {
    const result = await checkFeeds({}, deps({
      listFeeds: async () => feeds,
      refreshDueFeeds: async () => { throw new Error('超时'); },
    })) as { data_note: string; total_feeds: number };

    expect(result.total_feeds).toBe(3);
    expect(result.data_note).toContain('数据截至上次拉取');
  });
});

describe('check_feeds · 第 2 档（feed / period / query）', () => {
  const items = [
    feedItem({ id: 'aaaa1111-1', feedId: 'f2', title: '一篇新的', summary: '摘要一', publishedAt: NOW }),
    feedItem({
      id: 'bbbb2222-2', feedId: 'f1', title: '已收录的那篇', status: 'saved',
      savedBookId: 'b1', link: 'https://x.com/a', publishedAt: NOW - DAY,
    }),
  ];
  const listing = (patch = {}) => deps({
    listFeeds: async () => feeds,
    listFeedItems: async () => items,
    listBooks: async () => [book({ id: 'b1', topicId: 't1' })],
    listTopics: async () => [topic({ id: 't1', name: 'Harness' })],
    ...patch,
  });

  it('列出短 ID、标题、来源、状态；已收录的带上收到哪个主题', async () => {
    const result = await checkFeeds({ feed: 'Latent Space' }, listing()) as {
      items: Array<Record<string, unknown>>; count: number;
    };

    expect(result.count).toBe(2);
    expect(result.items[0]).toMatchObject({ item: 'aaaa1111', title: '一篇新的', feed: 'Anthropic 工程博客', status: '未看' });
    expect(result.items[1].status).toBe('已收录 · Harness');
    expect(result.items[1].link).toBeUndefined();
  });

  it('detailed 才给原文链接', async () => {
    const result = await checkFeeds({ feed: 'Latent Space', format: 'detailed' }, listing()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(result.items[1].link).toBe('https://x.com/a');
  });

  it('feed 模糊匹配命中一个就按它筛', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    await checkFeeds({ feed: 'latent' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedId: 'f1', statuses: ['unseen'] });
  });

  it('feed 命中多个 → 列候选让用户挑，不自己选一个', async () => {
    const listFeedItems = vi.fn();
    await expect(checkFeeds({ feed: 'anthropic' }, listing({ listFeedItems })))
      .rejects.toThrow(/匹配到多个来源：Anthropic 新闻、Anthropic 工程博客/);
    expect(listFeedItems).not.toHaveBeenCalled();
  });

  it('feed 一个都不像 → 给相近的来源名', async () => {
    await expect(checkFeeds({ feed: 'Latent Spice 周刊' }, listing()))
      .rejects.toThrow(/没有叫「Latent Spice 周刊」的来源，相近的有：Latent Space/);
  });

  it('传了 period 没传 status → 自动放宽成 all（按时间查是奔着回看去的）', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    const result = await checkFeeds({ period: 'today' }, listing({ listFeedItems })) as {
      filter: Record<string, unknown>;
    };

    expect(listFeedItems.mock.calls[0][0].statuses).toBeUndefined();
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ since: expect.any(Number), until: expect.any(Number) });
    expect(result.filter).toMatchObject({ period: '今天', status: 'all' });
  });

  it('只传 query 时 status 仍是默认的 unseen', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    await checkFeeds({ query: 'harness' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ query: 'harness', statuses: ['unseen'] });
  });

  it('status 写错 → 列出接受的写法', async () => {
    await expect(checkFeeds({ query: 'a', status: 'new' }, listing()))
      .rejects.toThrow(/unseen（默认）、seen、saved、all/);
  });

  it('period 写错 → 列出接受的写法，不去查库', async () => {
    const listFeedItems = vi.fn();
    await expect(checkFeeds({ period: '上周' }, listing({ listFeedItems })))
      .rejects.toThrow(/接受的写法/);
    expect(listFeedItems).not.toHaveBeenCalled();
  });

  it('超过 30 条截断，尾行说还有多少条、怎么缩小范围', async () => {
    const many = Array.from({ length: 42 }, (_, i) => feedItem({ id: `i${i}`.padEnd(8, '0'), feedId: 'f1' }));
    const result = await checkFeeds({ query: 'x' }, listing({ listFeedItems: async () => many })) as {
      items: unknown[]; count: number; truncated: string;
    };

    expect(result.items).toHaveLength(30);
    expect(result.count).toBe(42);
    expect(result.truncated).toContain('还有 12 条');
    expect(result.truncated).toContain('加 feed 或 period 缩小范围');
  });

  it('列清单一个字都不改：不标已看', async () => {
    const setFeedItemStatus = vi.fn();
    await checkFeeds({ feed: 'Latent Space' }, listing({ setFeedItemStatus }));
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('没有已收录的条目时不去碰书与主题那两张表', async () => {
    const listBooks = vi.fn();
    await checkFeeds({ query: 'x' }, listing({
      listFeedItems: async () => [items[0]],
      listBooks,
    }));
    expect(listBooks).not.toHaveBeenCalled();
  });
});

describe('check_feeds · 第 3 档（item）', () => {
  const article = feedItem({
    id: 'cccc3333-3', feedId: 'f1', title: '讲 harness 的那篇',
    link: 'https://x.com/h', summary: '一句摘要', publishedAt: NOW,
    contentHtml: '<p>第一段</p><p>第二段</p>',
  });
  const reading = (patch = {}) => deps({
    listFeeds: async () => feeds,
    findFeedItemsByIdPrefix: async () => [article],
    ...patch,
  });

  it('库里有全文就用它（HTML 剥成纯文本），并标已看', async () => {
    const setFeedItemStatus = vi.fn();
    const result = await checkFeeds({ item: 'cccc3333' }, reading({ setFeedItemStatus })) as {
      title: string; feed: string; link: string; text: string; status_note: string;
    };

    expect(result).toMatchObject({ title: '讲 harness 的那篇', feed: 'Latent Space', link: 'https://x.com/h' });
    expect(result.text).toBe('第一段\n\n第二段');
    expect(setFeedItemStatus).toHaveBeenCalledWith('cccc3333-3', 'seen');
    expect(result.status_note).toContain('已标为已看');
  });

  it('已经看过的不重复写状态', async () => {
    const setFeedItemStatus = vi.fn();
    await checkFeeds({ item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, status: 'seen' as const }],
      setFeedItemStatus,
    }));
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('库里没有全文 → 让 app 现抓一次并回写，下次直接命中', async () => {
    const fetchFullContent = vi.fn().mockResolvedValue('<p>抓回来的正文</p>');
    const updateFeedItemContent = vi.fn();
    const result = await checkFeeds({ item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: null }],
      fetchFullContent,
      updateFeedItemContent,
    })) as { text: string; content_note?: string };

    expect(fetchFullContent).toHaveBeenCalledWith('https://x.com/h');
    expect(updateFeedItemContent).toHaveBeenCalledWith('cccc3333-3', '<p>抓回来的正文</p>');
    expect(result.text).toBe('抓回来的正文');
    expect(result.content_note).toBeUndefined();
  });

  it('app 没开 → 给摘要并注明「全文未抓取」，别当全文总结', async () => {
    const result = await checkFeeds({ item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: null }],
    })) as { text: string; content_note: string };

    expect(result.text).toBe('一句摘要');
    expect(result.content_note).toContain('app 未运行，全文未抓取');
  });

  it('抓了也没抓下来 → 摘要 + 说明是摘要', async () => {
    const result = await checkFeeds({ item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: null }],
      fetchFullContent: async () => null,
    })) as { text: string; content_note: string };

    expect(result.text).toBe('一句摘要');
    expect(result.content_note).toContain('只给了摘要');
  });

  it('正文超长按 max_chars 截断，尾行给下一段 offset', async () => {
    const long = `<p>${'字'.repeat(500)}</p>`;
    const result = await checkFeeds({ item: 'cccc3333', max_chars: 100 }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: long }],
    })) as { returned_chars: number; has_more: boolean; next_offset: number; note: string };

    expect(result.returned_chars).toBe(100);
    expect(result.has_more).toBe(true);
    expect(result.next_offset).toBe(100);
    expect(result.note).toContain('next_offset=100');
  });

  it('短 ID 不存在 → 提示用 status=all 重新列', async () => {
    await expect(checkFeeds({ item: 'dead0000' }, reading({ findFeedItemsByIdPrefix: async () => [] })))
      .rejects.toThrow(/已经归档或不存在[\s\S]*status=all/);
  });

  it('短 ID 前缀匹配到多条 → 给候选，不挑一条读', async () => {
    const setFeedItemStatus = vi.fn();
    await expect(checkFeeds({ item: 'cccc' }, reading({
      findFeedItemsByIdPrefix: async () => [article, feedItem({ id: 'cccc9999-9', title: '另一篇' })],
      setFeedItemStatus,
    }))).rejects.toThrow(/匹配到多条/);
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('读一篇这一档不拉新：不该为读旧文章去敲人家的站', async () => {
    const refreshDueFeeds = vi.fn();
    await checkFeeds({ item: 'cccc3333' }, reading({ refreshDueFeeds }));
    expect(refreshDueFeeds).not.toHaveBeenCalled();
  });
});

describe('parsePeriod', () => {
  it('today / yesterday 是本机时区的自然日，两端都含', () => {
    expect(parsePeriod('today', NOW)).toEqual({
      since: midnight(0), until: midnight(1) - 1, label: '今天',
    });
    expect(parsePeriod('YESTERDAY', NOW)).toEqual({
      since: midnight(-1), until: midnight(0) - 1, label: '昨天',
    });
  });

  it('week / 7d 都是含今天在内的 7 个自然日', () => {
    const week = parsePeriod('week', NOW);
    expect(week).toEqual(parsePeriod('7d', NOW));
    expect(week.since).toBe(midnight(-6));
    expect(week.until).toBe(midnight(1) - 1);
  });

  it('30d 这类写法按天数算', () => {
    expect(parsePeriod('30d', NOW).since).toBe(midnight(-29));
    expect(parsePeriod('30d', NOW).label).toBe('最近 30 天');
  });

  it('YYYY-MM-DD..YYYY-MM-DD 是闭区间，写反了自动摆正', () => {
    const range = parsePeriod('2026-09-01..2026-09-03', NOW);
    expect(range.since).toBe(new Date(2026, 8, 1).getTime());
    expect(range.until).toBe(new Date(2026, 8, 4).getTime() - 1);
    expect(parsePeriod('2026-09-03..2026-09-01', NOW)).toMatchObject({ since: range.since, until: range.until });
  });

  it('单写一天就是那一天', () => {
    expect(parsePeriod('2026-09-01', NOW)).toMatchObject({
      since: new Date(2026, 8, 1).getTime(),
      until: new Date(2026, 8, 2).getTime() - 1,
    });
  });

  it('认不出来时列出接受的写法（报错要说下一步）', () => {
    const failure = (() => {
      try { parsePeriod('last week', NOW); return null; } catch (e) { return e as McpToolError; }
    })();
    expect(failure).toBeInstanceOf(McpToolError);
    for (const form of ['today', 'yesterday', 'week', '7d', '30d', '2026-09-01..2026-09-20']) {
      expect(failure!.message).toContain(form);
    }
    expect(() => parsePeriod('2026-13-01', NOW)).toThrow(McpToolError);
  });
});
