/**
 * check_feeds：订阅内容的四档（按分类的更新概览 / 条目清单 / 读一篇 / 速递素材）。
 *
 * 覆盖：不传参给概览（按分类分组、未分类最后、分类内有未看的排前、总计、app 没开时注明数据截至
 * 上次拉取）、传 category/feed/period/query 走清单（分类模糊匹配与「未分类」、每条带分类、模糊匹配
 * 不命中给候选、period 把 status 放宽成 all、截断尾行、已收录带主题名、列清单不改状态）、传 item
 * 读全文（库里有全文直接用、没有就现抓并回写、app 没开退回摘要、读完标已看、mark_seen:false 不改
 * 状态、短 ID 不唯一给候选）、传 digest 拿速递素材（按分类分组、摘录、主题介绍、上一份提要、
 * 今天已编辑、空窗口、上限 80、不改状态、忽略其它参数），以及 period 解析本身。
 */

import { describe, it, expect, vi } from 'vitest';

import { LIST_CAP, checkFeeds, feedCategories, parsePeriod } from '../checkFeeds.js';
import { McpToolError, type McpDigestEntry, type McpFeedFolder } from '../types.js';
import { book, deps, feed, feedItem, feedItemSource, topic } from './stubs.js';

const DAY = 24 * 60 * 60 * 1000;
/** 2026-09-21 10:00 本机时间 */
const NOW = new Date(2026, 8, 21, 10, 0, 0).getTime();
const midnight = (offsetDays: number) => new Date(2026, 8, 21 + offsetDays).getTime();

const feeds = [
  feed({ id: 'f1', title: 'Latent Space', lastFetchedAt: 1_700_000_000_000, folderId: 'd1' }),
  feed({ id: 'f2', title: 'Anthropic 工程博客', folderId: 'd1' }),
  feed({ id: 'f3', title: 'Anthropic 新闻', lastError: 'HTTP 503' }),
  feed({ id: 'f4', title: '雪球', folderId: 'd2' }),
];
/** 侧栏顺序：投资在前；「空分类」一个源都没有 */
const folders: McpFeedFolder[] = [
  { id: 'd1', name: 'AI科技', position: 1 },
  { id: 'd2', name: '投资', position: 0 },
  { id: 'd3', name: '空分类', position: 2 },
];

describe('feedCategories', () => {
  it('分类按侧栏顺序、同名并成一个、未分类最后、空分类默认不出；指向已删分类的源算未分类', () => {
    const twins: McpFeedFolder[] = [...folders, { id: 'd4', name: 'AI科技', position: 3 }];
    const list = feedCategories(twins, [...feeds, feed({ id: 'f5', folderId: 'd4' }), feed({ id: 'f6', folderId: 'gone' })]);
    expect(list.map(category => [category.name, category.feeds.map(item => item.id)])).toEqual([
      ['投资', ['f4']],
      ['AI科技', ['f1', 'f2', 'f5']],
      ['未分类', ['f3', 'f6']],
    ]);
    expect(feedCategories(folders, feeds, true).map(category => category.name)).toEqual(['投资', 'AI科技', '空分类', '未分类']);
  });
});

describe('check_feeds · action 必传与无关参数', () => {
  it('缺 action 或写错：报错并列出两个 action 与各自要传什么，不猜', async () => {
    await expect(checkFeeds({ feed: 'Latent' }, deps()))
      .rejects.toThrow(/check_feeds 缺少 action 参数（必传）[\s\S]*list（有什么更新[\s\S]*read（读一篇（item）或读一份速递（digest）/);
    await expect(checkFeeds({ action: 'overview' }, deps())).rejects.toThrow(/action「overview」认不出来/);
    await expect(checkFeeds({ action: 'digest_material' }, deps())).rejects.toThrow(/action「digest_material」认不出来/);
    await expect(checkFeeds({}, deps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/^check_feeds is missing the action parameter \(required\); options: list/);
  });

  it('read 没给 item / digest：说清要传什么并附示例；两个都给就拒', async () => {
    await expect(checkFeeds({ action: 'read' }, deps()))
      .rejects.toThrow('action=read 要传 item，例如 {"action":"read","item":"3f9a1c2e"}。');
    await expect(checkFeeds({ action: 'read', item: 'aaaa', digest: 'latest' }, deps()))
      .rejects.toThrow(/item 和 digest 只能传一个/);
    // 只传 status 也算筛选条件：「有哪些已收录的」这种问法要能列出来
    const saved = await checkFeeds({ action: 'list', status: 'saved' }, deps()) as { filter: { status: string } };
    expect(saved.filter.status).toBe('saved');
  });

  it('list 什么都不传就是未看概况，用不上的参数照常忽略并注明', async () => {
    const result = await checkFeeds({ action: 'list', mark_seen: false }, deps({
      listFeeds: async () => [],
    })) as { categories: unknown[]; ignored: string };
    expect(result.categories).toEqual([]);
    expect(result.ignored).toBe('action=list 用不上这些参数，这次忽略了：mark_seen。');
  });
});

describe('check_feeds · list 不传参 = 未看概况', () => {
  const counts = [
    { feedId: 'f1', unseen: 0, today: 0 },
    { feedId: 'f2', unseen: 3, today: 2 },
    { feedId: 'f3', unseen: 1, today: 0 },
  ];
  type Overview = {
    categories: Array<{ category: string; feeds: Array<Record<string, unknown>> }>;
    total_feeds: number;
    total_unseen: number;
    data_as_of: string;
  };

  it('按分类分组（侧栏顺序、未分类最后），没未看也没失败的源与因此空掉的分类不出，给未看总数与全部源数', async () => {
    const result = await checkFeeds({ action: 'list' }, deps({
      listFeeds: async () => feeds,
      listFeedFolders: async () => folders,
      countFeedUpdates: async () => [...counts, { feedId: 'f4', unseen: 2, today: 0 }],
    })) as Overview;

    expect(result.categories.map(group => [group.category, group.feeds.map(row => row.feed)])).toEqual([
      ['投资', ['雪球']],
      ['AI科技', ['Anthropic 工程博客']],
      ['未分类', ['Anthropic 新闻']],
    ]);
    expect(result.categories[1].feeds[0]).toMatchObject({ unseen: 3, today_new: 2 });
    expect(result.total_feeds).toBe(4);
    expect(result.total_unseen).toBe(6);
  });

  it('拉取失败的源带失败标记，数据截至时间取最近一次拉取', async () => {
    const result = await checkFeeds({ action: 'list' }, deps({
      listFeeds: async () => feeds,
      listFeedFolders: async () => folders,
      countFeedUpdates: async () => counts,
    })) as Overview;

    expect(result.categories.map(group => group.category)).toEqual(['AI科技', '未分类']);
    expect(result.categories[1].feeds[0].failing).toContain('HTTP 503');
    expect(result.data_as_of).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it('一个分类都没有时全部算未分类', async () => {
    const result = await checkFeeds({ action: 'list' }, deps({ listFeeds: async () => feeds })) as Overview;
    expect(result.categories.map(group => group.category)).toEqual(['未分类']);
  });

  it('app 没开（依赖里没有拉新这件事）→ 注明数据截至上次拉取', async () => {
    const result = await checkFeeds({ action: 'list' }, deps({ listFeeds: async () => feeds })) as { data_note: string };
    expect(result.data_note).toContain('未在运行');
    expect(result.data_note).toContain('数据截至上次拉取');
  });

  it('app 在跑 → 先让调度器拉一遍（限时 10 秒），不再说「截至上次拉取」', async () => {
    const refreshDueFeeds = vi.fn().mockResolvedValue(undefined);
    const result = await checkFeeds({ action: 'list' }, deps({
      listFeeds: async () => feeds,
      refreshDueFeeds,
    })) as Record<string, unknown>;

    expect(refreshDueFeeds).toHaveBeenCalledWith(10_000);
    expect(result.data_note).toBeUndefined();
  });

  it('拉新失败不算故障：照常返回库里的，只补一句数据截至上次拉取', async () => {
    const result = await checkFeeds({ action: 'list' }, deps({
      listFeeds: async () => feeds,
      refreshDueFeeds: async () => { throw new Error('超时'); },
    })) as { data_note: string; total_feeds: number };

    expect(result.total_feeds).toBe(4);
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
    listFeedFolders: async () => folders,
    listFeedItems: async () => items,
    listBooks: async () => [book({ id: 'b1', topicId: 't1' })],
    listTopics: async () => [topic({ id: 't1', name: 'Harness' })],
    ...patch,
  });

  it('列出短 ID、标题、来源、状态；已收录的带上收到哪个主题', async () => {
    const result = await checkFeeds({ action: 'list', feed: 'Latent Space' }, listing()) as {
      items: Array<Record<string, unknown>>; count: number;
    };

    expect(result.count).toBe(2);
    expect(result.items[0]).toMatchObject({
      item: 'aaaa1111', title: '一篇新的', feed: 'Anthropic 工程博客', category: 'AI科技', status: '未看',
    });
    expect(result.items[1].status).toBe('已收录 · Harness');
    expect(result.items[1].link).toBeUndefined();
  });

  it('category 按分类名模糊匹配，筛这个分类下的全部源，可与 period 叠加', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    const result = await checkFeeds({ action: 'list', category: 'ai', period: 'today' }, listing({ listFeedItems })) as {
      filter: Record<string, unknown>;
    };
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedIds: ['f1', 'f2'], since: expect.any(Number) });
    expect(listFeedItems.mock.calls[0][0].feedId).toBeUndefined();
    expect(result.filter).toMatchObject({ category: 'AI科技', period: '今天' });
  });

  it('category 传「未分类」→ 没归分类的源；分类下一个源都没有 → 空组', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    await checkFeeds({ action: 'list', category: '未分类' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedIds: ['f3'] });
    await checkFeeds({ action: 'list', category: '空分类' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[1][0]).toMatchObject({ feedIds: [] });
  });

  it('英文界面：category 认 Uncategorized，出参的分类、状态、period、提示都是英文', async () => {
    const listFeedItems = vi.fn().mockResolvedValue(items);
    const en = (patch = {}) => listing({ uiLanguage: async () => 'en', listFeedItems, ...patch });
    // 夹具的发布时间是固定的 NOW，按真实时钟算的「近 7 天」会把它们当补拉的老文章略过，这里只测英文出参
    const result = await checkFeeds({ action: 'list', category: 'uncategorized', period: 'week', include_old: true }, en()) as {
      filter: Record<string, unknown>; items: Array<Record<string, unknown>>; note: string; data_note: string;
    };
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedIds: ['f3'] });
    expect(result.filter).toMatchObject({ category: 'Uncategorized', period: 'Last 7 days' });
    expect(result.items[0]).toMatchObject({ category: 'AI科技', status: 'Unseen' });
    expect(result.items[1].status).toBe('Saved · Harness');
    expect(result.note).toMatch(/^Listing does not change status/);
    expect(result.data_note).toMatch(/not running/);

    await expect(checkFeeds({ action: 'list', category: 'AI 科技' }, en()))
      .rejects.toThrow(/No category named "AI 科技"\. Similar names: AI科技\. Ask the user which one they mean[^.]*\. Existing categories: 投资, AI科技, 空分类, Uncategorized\./);
    await expect(checkFeeds({ action: 'list', period: 'last week' }, en())).rejects.toThrow(/^Unrecognized period "last week"/);
    await expect(checkFeeds({ action: 'list', feed: 'Latent', status: 'nope' }, en()))
      .rejects.toThrow(/^Unrecognized status "nope"\. Accepted values: unseen \(default\)/);
  });

  it('category 不命中 → 给相近的分类名与现有分类，并说照着候选问用户', async () => {
    await expect(checkFeeds({ action: 'list', category: 'AI 科技' }, listing()))
      .rejects.toThrow(/没有叫「AI 科技」的分类，相近的有：AI科技。照着候选问用户是哪一个，不要自己挑一个接着做。现有分类：投资、AI科技、空分类、未分类/);
  });

  it('category 与 feed 叠加：源不在这个分类里就说它在哪', async () => {
    await expect(checkFeeds({ action: 'list', category: '投资', feed: 'Latent' }, listing()))
      .rejects.toThrow(/「Latent Space」不在分类「投资」里，它在「AI科技」/);
    const listFeedItems = vi.fn().mockResolvedValue([]);
    await checkFeeds({ action: 'list', category: 'AI科技', feed: 'Latent' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedId: 'f1' });
  });

  it('detailed 才给原文链接', async () => {
    const result = await checkFeeds({ action: 'list', feed: 'Latent Space', format: 'detailed' }, listing()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(result.items[1].link).toBe('https://x.com/a');
  });

  it('feed 模糊匹配命中一个就按它筛', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    await checkFeeds({ action: 'list', feed: 'latent' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedId: 'f1', statuses: ['unseen'] });
  });

  it('feed 命中多个 → 列候选让用户挑，不自己选一个', async () => {
    const listFeedItems = vi.fn();
    await expect(checkFeeds({ action: 'list', feed: 'anthropic' }, listing({ listFeedItems })))
      .rejects.toThrow(/匹配到多个来源：Anthropic 新闻、Anthropic 工程博客/);
    expect(listFeedItems).not.toHaveBeenCalled();
  });

  it('feed 一个都不像 → 给相近的来源名，并说照着候选问用户；匹配到多个那句不重复补', async () => {
    await expect(checkFeeds({ action: 'list', feed: 'Latent Spice 周刊' }, listing()))
      .rejects.toThrow(/没有叫「Latent Spice 周刊」的来源，相近的有：Latent Space[^。]*。照着候选问用户是哪一个/);
    const ambiguous = await checkFeeds({ action: 'list', feed: 'anthropic' }, listing()).catch((e: Error) => e.message);
    expect(ambiguous).not.toContain('照着候选问用户');
  });

  it('筛完一条没有：默认只看未看时提示传 status=all；放宽过状态的只说范围里没有', async () => {
    const empty = listing({ listFeedItems: async () => [] });
    const unseen = await checkFeeds({ action: 'list', feed: 'Latent Space' }, empty) as { count: number; note: string };
    expect(unseen.count).toBe(0);
    expect(unseen.note).toMatch(/^没有未看的条目[\s\S]*status=all/);
    const ranged = await checkFeeds({ action: 'list', feed: 'Latent Space', period: 'today' }, empty) as { note: string };
    expect(ranged.note).toMatch(/^这个范围里没有条目/);
    expect(ranged.note).not.toContain('status=all');
  });

  it('清单提示不点名对方没有的工具：导入不写工具名，标已看指向本工具的 mark', async () => {
    for (const uiLanguage of [async () => 'zh' as const, async () => 'en' as const]) {
      const result = await checkFeeds({ action: 'list', feed: 'Latent Space' }, listing({ uiLanguage })) as { note: string };
      expect(result.note).not.toMatch(/manage_files|manage_feeds|browse_topics|import_file/);
      expect(result.note).toContain('action=mark');
    }
  });

  it('传了 period 没传 status → 自动放宽成 all（按时间查是奔着回看去的）', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    const result = await checkFeeds({ action: 'list', period: 'today' }, listing({ listFeedItems })) as {
      filter: Record<string, unknown>;
    };

    expect(listFeedItems.mock.calls[0][0].statuses).toBeUndefined();
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ since: expect.any(Number), until: expect.any(Number) });
    expect(result.filter).toMatchObject({ period: '今天', status: 'all' });
  });

  it('只传 query 时 status 放宽到全部（「我记得有一篇」是在回想）', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    const result = await checkFeeds({ action: 'list', query: 'harness' }, listing({ listFeedItems })) as { filter: { status: string } };
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ query: 'harness' });
    expect(listFeedItems.mock.calls[0][0]).not.toHaveProperty('statuses');
    expect(result.filter.status).toBe('all');
  });

  it('按 period 列时，新关注源补拉的老文章默认不列、不算数，只说略过了几条', async () => {
    const since = new Date(2026, 9, 15, 13, 47).getTime();
    const listFeedItems = vi.fn().mockResolvedValue([
      feedItem({ id: 'new00001', fetchedAt: since + 1000, publishedAt: since - 3_600_000 }),
      feedItem({ id: 'old00001', fetchedAt: since + 1000, publishedAt: Date.UTC(2025, 10, 19) }),
    ]);
    const result = await checkFeeds({ action: 'list', period: '2026-10-15 13:47..2026-10-17 19:02' }, listing({ listFeedItems })) as {
      count: number; items: Array<{ item: string }>; old_skipped: string;
    };
    expect(result.count).toBe(1);
    expect(result.items.map(row => row.item)).toEqual(['new00001']);
    expect(result.old_skipped).toMatch(/^另有 1 条是新关注源补拉的旧文章/);
  });

  it('include_old: true 才列老文章，带 old 标记（速递不收）', async () => {
    const since = new Date(2026, 9, 15, 13, 47).getTime();
    const listFeedItems = vi.fn().mockResolvedValue([
      feedItem({ id: 'new00001', fetchedAt: since + 1000, publishedAt: since - 3_600_000 }),
      feedItem({ id: 'old00001', fetchedAt: since + 1000, publishedAt: Date.UTC(2025, 10, 19) }),
    ]);
    const result = await checkFeeds({ action: 'list', period: '2026-10-15 13:47..2026-10-17 19:02', include_old: true }, listing({ listFeedItems })) as {
      count: number; items: Array<{ item: string; old?: string }>; old_skipped?: string; note: string;
    };
    expect(result.count).toBe(2);
    expect(result.old_skipped).toBeUndefined();
    expect(result.items.find(row => row.item === 'new00001')?.old).toBeUndefined();
    expect(result.items.find(row => row.item === 'old00001')?.old).toBe('发布于 2025-11-19，新关注源时补拉进来的老文章，速递不收');
    expect(result.note).not.toContain('忽略');
  });

  it('按时间看超过 30 条：精简清单带分类分布；offset 翻页按完整行带摘要每页 30 条（写速递拿素材）', async () => {
    const many = [
      ...Array.from({ length: 25 }, (_, i) => feedItem({ id: `a${String(i).padStart(7, '0')}`, feedId: 'f1', fetchedAt: NOW - i })),
      ...Array.from({ length: 10 }, (_, i) => feedItem({ id: `b${String(i).padStart(7, '0')}`, feedId: 'f2', fetchedAt: NOW - 100 - i })),
    ];
    const first = await checkFeeds({ action: 'list', period: 'week' }, listing({ listFeedItems: async () => many })) as {
      count: number; mode: string; items: Array<Record<string, unknown>>; by_category: Array<{ category: string; count: number }>;
    };
    expect(first.count).toBe(35);
    expect(first.mode).toBe('compact');
    expect(first.items).toHaveLength(35);
    expect(first.items[0]).not.toHaveProperty('summary');
    expect(first.by_category.reduce((sum, row) => sum + row.count, 0)).toBe(35);

    const page1 = await checkFeeds({ action: 'list', period: 'week', offset: 0 }, listing({ listFeedItems: async () => many })) as {
      count: number; offset: number; next_offset?: number; mode?: string; items: Array<Record<string, unknown>>;
    };
    expect(page1).toMatchObject({ count: 35, offset: 0, next_offset: 30 });
    expect(page1.mode).toBeUndefined();
    expect(page1.items).toHaveLength(30);
    expect(page1.items[0]).toHaveProperty('category'); // 完整行（精简行不带分类、摘要）

    const page2 = await checkFeeds({ action: 'list', period: 'week', offset: 30 }, listing({ listFeedItems: async () => many })) as {
      items: unknown[]; next_offset?: number;
    };
    expect(page2.items).toHaveLength(5);
    expect(page2.next_offset).toBeUndefined();
  });

  it('精简清单只报分类分布，不报来源分布', async () => {
    const many = Array.from({ length: 31 }, (_, i) => feedItem({ id: `a${String(i).padStart(7, '0')}`, feedId: 'f1', fetchedAt: NOW - i }));
    const result = await checkFeeds({ action: 'list', feed: 'Latent Space', status: 'all' }, listing({ listFeedItems: async () => many })) as {
      by_feed?: unknown; by_category?: unknown;
    };
    expect(result.by_feed).toBeUndefined();
    expect(result.by_category).toBeDefined();
  });

  it('带 query 搜不到 → 提示换说法再搜、去主题里找，不要直接回「没有」', async () => {
    const result = await checkFeeds({ action: 'list', query: 'The AI expectation gap' }, listing({
      listFeedItems: async () => [],
    })) as { count: number; note: string };
    expect(result.count).toBe(0);
    expect(result.note).toContain('没找到「The AI expectation gap」');
    expect(result.note).toContain('去主题里找');
    expect(result.note).not.toContain('browse_topics');
  });

  it('status 写错 → 列出接受的写法', async () => {
    await expect(checkFeeds({ action: 'list', query: 'a', status: 'new' }, listing()))
      .rejects.toThrow(/unseen（默认）、seen、saved、all/);
  });

  it('period 写错 → 列出接受的写法，不去查库', async () => {
    const listFeedItems = vi.fn();
    await expect(checkFeeds({ action: 'list', period: '上周' }, listing({ listFeedItems })))
      .rejects.toThrow(/接受的写法/);
    expect(listFeedItems).not.toHaveBeenCalled();
  });


  it('列清单一个字都不改：不标已看', async () => {
    const setFeedItemStatus = vi.fn();
    await checkFeeds({ action: 'list', feed: 'Latent Space' }, listing({ setFeedItemStatus }));
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('没有已收录的条目时不去碰书与主题那两张表', async () => {
    const listBooks = vi.fn();
    await checkFeeds({ action: 'list', query: 'x' }, listing({
      listFeedItems: async () => [items[0]],
      listBooks,
    }));
    expect(listBooks).not.toHaveBeenCalled();
  });
});

describe('check_feeds · list 按命中数分三档、翻页、多分类', () => {
  /** 某个源的 n 条（最新在前） */
  const batch = (feedId: string, n: number, patch = {}) =>
    Array.from({ length: n }, (_, i) => feedItem({
      id: `${feedId}-${String(i).padStart(4, '0')}`, feedId, title: `${feedId} 第 ${i} 篇`,
      summary: '一行摘要', link: `https://x.com/${feedId}/${i}`, fetchedAt: NOW - i * 1000, ...patch,
    }));
  /** 30 个额外的 AI科技 源，凑出「源很多」的场景 */
  const extraFeeds = Array.from({ length: 30 }, (_, i) => feed({ id: `x${String(i).padStart(2, '0')}`, title: `源 ${i}`, folderId: 'd1' }));
  const allFeeds = [...feeds, ...extraFeeds];
  const tiers = (items: ReturnType<typeof batch>, patch = {}) => deps({
    listFeeds: async () => allFeeds,
    listFeedFolders: async () => folders,
    listFeedItems: feedItemSource(items),
    ...patch,
  });
  type Listed = {
    count: number; mode?: string; count_capped?: boolean; items?: Array<Record<string, unknown>>;
    by_category?: Array<{ category: string; count: number }>; next_offset?: number; offset?: number;
    groups?: Array<{ category: string; count: number; feeds: Array<{ feed: string; count: number; latest?: Array<{ item: string; title: string }> }> }>;
    expand?: string; truncated?: string; note: string; filter: Record<string, unknown>;
  };

  it('≤30 条平铺，每条带摘要，不加 mode', async () => {
    const result = await checkFeeds({ action: 'list', feed: 'Latent' }, tiers(batch('f1', 5))) as Listed;
    expect(result.count).toBe(5);
    expect(result.mode).toBeUndefined();
    expect(result.items).toHaveLength(5);
    expect(result.items![0]).toMatchObject({ summary: '一行摘要', category: 'AI科技' });
  });

  it('31–100 条给精简行：不带摘要 / 链接 / 分类，开头附分类分布（降序），全部列出不截断', async () => {
    const items = [...batch('f4', 15), ...batch('f1', 30), ...batch('f3', 5)];
    const result = await checkFeeds({ action: 'list', status: 'all', format: 'detailed' }, tiers(items)) as Listed;
    expect(result.mode).toBe('compact');
    expect(result.count).toBe(50);
    expect(result.items).toHaveLength(50);
    expect(Object.keys(result.items![0]).sort()).toEqual(['arrived_at', 'feed', 'item', 'status', 'title']);
    expect(result.items![0]).not.toHaveProperty('summary');
    expect(result.items![0]).not.toHaveProperty('link');
    expect(result.items![0]).not.toHaveProperty('category');
    expect(result.by_category).toEqual([
      { category: 'AI科技', count: 30 }, { category: '投资', count: 15 }, { category: '未分类', count: 5 },
    ]);
    expect(result.truncated).toBeUndefined();
    expect(result.next_offset).toBeUndefined();
  });

  it('>100 条给分组概况：分类、源都按条数降序，每源最新 ≤3 条，全部 latest ≤60，展开调用带上本次筛选', async () => {
    const items = [...batch('f4', 20), ...extraFeeds.flatMap((item, i) => batch(item.id, 8 + (i === 5 ? 4 : 0)))];
    const result = await checkFeeds({ action: 'list', status: 'unseen', period: 'week' }, tiers(items, {
      listFeedItems: feedItemSource(items),
    })) as Listed;
    expect(result.mode).toBe('summary');
    expect(result.count).toBe(264);
    expect(result.items).toBeUndefined();
    expect(result.groups!.map(group => [group.category, group.count])).toEqual([['AI科技', 244], ['投资', 20]]);
    const ai = result.groups![0];
    expect(ai.feeds[0]).toMatchObject({ feed: '源 5', count: 12 });
    const counts = ai.feeds.map(row => row.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
    expect(ai.feeds[0].latest).toEqual([
      { item: 'x05-0000', title: 'x05 第 0 篇' }, { item: 'x05-0001', title: 'x05 第 1 篇' }, { item: 'x05-0002', title: 'x05 第 2 篇' },
    ]);
    const all = result.groups!.flatMap(group => group.feeds);
    expect(all.every(row => (row.latest?.length ?? 0) <= 3)).toBe(true);
    expect(all.reduce((sum, row) => sum + (row.latest?.length ?? 0), 0)).toBe(60);
    // 配额用完后的源只剩计数
    expect(result.groups![1].feeds[0]).toEqual({ feed: '雪球', count: 20 });
    expect(result.expand).toContain('{"action":"list","status":"unseen","period":"week","category":"<分类名>"}');
    expect(result.expand).toContain('offset');
    expect(result.truncated).toBeUndefined();
  });

  it('只剩一个分类时按源展开', async () => {
    const items = extraFeeds.flatMap(item => batch(item.id, 4));
    const result = await checkFeeds({ action: 'list', category: 'AI科技' }, tiers(items)) as Listed;
    expect(result.mode).toBe('summary');
    expect(result.expand).toContain('{"action":"list","feed":"<源名>"}');
  });

  it('offset 翻页：每页 30 条完整行带摘要，next_offset 给下一页，最后一页没有；count 仍是总数；非法 offset 按 0', async () => {
    const items = batch('f1', 75);
    const first = await checkFeeds({ action: 'list', feed: 'Latent', offset: 0 }, tiers(items)) as Listed;
    expect(first).toMatchObject({ count: 75, offset: 0, next_offset: 30 });
    expect(first.mode).toBeUndefined();
    expect(first.items).toHaveLength(30);
    expect(first.groups).toBeUndefined();

    const second = await checkFeeds({ action: 'list', feed: 'Latent', offset: 30 }, tiers(items)) as Listed;
    expect(second.items![0].item).toBe('f1-0030');
    expect(second.next_offset).toBe(60);

    const last = await checkFeeds({ action: 'list', feed: 'Latent', offset: '60' }, tiers(items)) as Listed;
    expect(last.items).toHaveLength(15);
    expect(last.next_offset).toBeUndefined();

    for (const bad of [-5, 'abc']) {
      const page = await checkFeeds({ action: 'list', feed: 'Latent', offset: bad }, tiers(items)) as Listed;
      expect(page.offset).toBe(0);
      expect(page.items![0].item).toBe('f1-0000');
    }
  });

  it('categories / feeds 一次看几个，与 category / feed 取并集；名字不命中照样报错', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    const many = await checkFeeds({ action: 'list', categories: ['AI科技', '投资'] }, tiers([], { listFeedItems })) as Listed;
    expect(listFeedItems.mock.calls[0][0].feedIds.sort()).toEqual(['f1', 'f2', 'f4', ...extraFeeds.map(item => item.id)].sort());
    expect(listFeedItems.mock.calls[0][0].feedId).toBeUndefined();
    expect(many.filter.categories).toEqual(['AI科技', '投资']);

    await checkFeeds({ action: 'list', feeds: ['Latent', '雪球'], category: '未分类' }, tiers([], { listFeedItems }));
    expect(listFeedItems.mock.calls[1][0].feedIds).toEqual(['f3', 'f1', 'f4']);

    // 多个时不查「源不在分类里」的冲突，直接并集
    await checkFeeds({ action: 'list', categories: ['投资', '未分类'], feed: 'Latent' }, tiers([], { listFeedItems }));
    expect(listFeedItems.mock.calls[2][0].feedIds).toEqual(['f4', 'f3', 'f1']);

    await expect(checkFeeds({ action: 'list', categories: ['AI科技', 'AI 科技'] }, tiers([])))
      .rejects.toThrow(/没有叫「AI 科技」的分类/);
  });

  it('只传 status=unseen 与什么都不传同形：都给未看概况，每源附最新 ≤3 条、全部 ≤60 条', async () => {
    const items = [...batch('f2', 5), ...batch('f2', 2, { status: 'seen' as const }).map(item => ({ ...item, id: `${item.id}s` })),
      ...extraFeeds.flatMap(item => batch(item.id, 4))];
    const counts = [{ feedId: 'f2', unseen: 5, today: 0 }, ...extraFeeds.map(item => ({ feedId: item.id, unseen: 4, today: 0 }))];
    const make = () => tiers(items, { countFeedUpdates: async () => counts });
    const bare = await checkFeeds({ action: 'list' }, make()) as {
      categories: Array<{ category: string; feeds: Array<{ feed: string; unseen: number; latest?: Array<{ item: string; title: string }> }> }>;
      total_unseen: number; total_feeds: number;
    };
    const unseen = await checkFeeds({ action: 'list', status: 'unseen' }, make());
    expect(unseen).toEqual(bare);
    expect(bare.total_feeds).toBe(34);
    expect(bare.total_unseen).toBe(125);
    const rows = bare.categories.flatMap(group => group.feeds);
    expect(rows[0]).toMatchObject({ feed: 'Anthropic 工程博客', unseen: 5 });
    expect(rows[0].latest).toEqual([
      { item: 'f2-0000', title: 'f2 第 0 篇' }, { item: 'f2-0001', title: 'f2 第 1 篇' }, { item: 'f2-0002', title: 'f2 第 2 篇' },
    ]);
    expect(rows.every(row => (row.latest?.length ?? 0) <= 3)).toBe(true);
    expect(rows.reduce((sum, row) => sum + (row.latest?.length ?? 0), 0)).toBe(60);
    // 没未看也没失败的源（Latent Space、雪球）不出
    expect(rows.map(row => row.feed)).not.toContain('Latent Space');
    expect(rows.map(row => row.feed)).not.toContain('雪球');
  });

  it('取回的条数顶到上限：count 报上限并带 count_capped，文案说「至少」', async () => {
    const items = batch('f1', LIST_CAP + 10);
    const result = await checkFeeds({ action: 'list', status: 'all' }, tiers(items)) as Listed;
    expect(LIST_CAP).toBe(2000);
    expect(result).toMatchObject({ count: 2000, count_capped: true, mode: 'summary' });
    expect(result.note).toContain('至少 2000 条');

    const under = await checkFeeds({ action: 'list', status: 'all' }, tiers(batch('f1', 150))) as Listed;
    expect(under.count_capped).toBeUndefined();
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
    const result = await checkFeeds({ action: 'read', item: 'cccc3333' }, reading({ setFeedItemStatus })) as {
      title: string; feed: string; link: string; text: string; status_note: string;
    };

    expect(result).toMatchObject({ title: '讲 harness 的那篇', feed: 'Latent Space', link: 'https://x.com/h' });
    expect(result.text).toBe('第一段\n\n第二段');
    expect(setFeedItemStatus).toHaveBeenCalledWith('cccc3333-3', 'seen');
    expect(result.status_note).toContain('已标为已看');
  });

  it('英文界面：状态、标已看、只有摘要的说明、翻页与找不到条目的报错都是英文', async () => {
    const en = (patch = {}) => reading({ uiLanguage: async () => 'en', setFeedItemStatus: vi.fn(), ...patch });
    const read = await checkFeeds({ action: 'read', item: 'cccc3333', max_chars: 3 }, en()) as Record<string, string>;
    expect(read).toMatchObject({ status: 'Unseen', status_note: 'This item has been marked as seen.' });
    expect(read.note).toMatch(/^Not finished yet; pass next_offset=3/);

    const bare = { ...article, contentHtml: undefined };
    const summaryOnly = await checkFeeds({ action: 'read', item: 'cccc3333' }, en({ findFeedItemsByIdPrefix: async () => [bare] })) as Record<string, string>;
    expect(summaryOnly.content_note).toMatch(/^The app is not running, so the full text was not fetched/);

    await expect(checkFeeds({ action: 'read', item: 'zzzz' }, en({ findFeedItemsByIdPrefix: async () => [] })))
      .rejects.toThrow(/^No item has the short ID "zzzz"/);
  });

  it('mark_seen: false 只读不改状态（写速递时细看一篇）', async () => {
    const setFeedItemStatus = vi.fn();
    const result = await checkFeeds({ action: 'read', item: 'cccc3333', mark_seen: false }, reading({ setFeedItemStatus })) as {
      text: string; status_note?: string;
    };
    expect(result.text).toBe('第一段\n\n第二段');
    expect(setFeedItemStatus).not.toHaveBeenCalled();
    expect(result.status_note).toBeUndefined();
  });

  it('已经看过的不重复写状态', async () => {
    const setFeedItemStatus = vi.fn();
    await checkFeeds({ action: 'read', item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, status: 'seen' as const }],
      setFeedItemStatus,
    }));
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('库里没有全文 → 让 app 现抓一次并回写，下次直接命中', async () => {
    const fetchFullContent = vi.fn().mockResolvedValue('<p>抓回来的正文</p>');
    const updateFeedItemContent = vi.fn();
    const result = await checkFeeds({ action: 'read', item: 'cccc3333' }, reading({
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
    const result = await checkFeeds({ action: 'read', item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: null }],
    })) as { text: string; content_note: string };

    expect(result.text).toBe('一句摘要');
    expect(result.content_note).toContain('app 未运行，全文未抓取');
  });

  it('抓了也没抓下来 → 摘要 + 说明是摘要', async () => {
    const result = await checkFeeds({ action: 'read', item: 'cccc3333' }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: null }],
      fetchFullContent: async () => null,
    })) as { text: string; content_note: string };

    expect(result.text).toBe('一句摘要');
    expect(result.content_note).toContain('只给了摘要');
  });

  it('正文超长按 max_chars 截断，尾行给下一段 offset', async () => {
    const long = `<p>${'字'.repeat(500)}</p>`;
    const result = await checkFeeds({ action: 'read', item: 'cccc3333', max_chars: 100 }, reading({
      findFeedItemsByIdPrefix: async () => [{ ...article, contentHtml: long }],
    })) as { returned_chars: number; has_more: boolean; next_offset: number; note: string };

    expect(result.returned_chars).toBe(100);
    expect(result.has_more).toBe(true);
    expect(result.next_offset).toBe(100);
    expect(result.note).toContain('next_offset=100');
  });

  it('短 ID 不存在 → 提示用 status=all 重新列', async () => {
    await expect(checkFeeds({ action: 'read', item: 'dead0000' }, reading({ findFeedItemsByIdPrefix: async () => [] })))
      .rejects.toThrow(/已经归档或不存在[\s\S]*status=all/);
  });

  it('短 ID 前缀匹配到多条 → 给候选，不挑一条读', async () => {
    const setFeedItemStatus = vi.fn();
    await expect(checkFeeds({ action: 'read', item: 'cccc' }, reading({
      findFeedItemsByIdPrefix: async () => [article, feedItem({ id: 'cccc9999-9', title: '另一篇' })],
      setFeedItemStatus,
    }))).rejects.toThrow(/匹配到多条/);
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('读一篇这一档不拉新：不该为读旧文章去敲人家的站', async () => {
    const refreshDueFeeds = vi.fn();
    await checkFeeds({ action: 'read', item: 'cccc3333' }, reading({ refreshDueFeeds }));
    expect(refreshDueFeeds).not.toHaveBeenCalled();
  });
});

describe('check_feeds · read 读速递', () => {
  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const now = Date.now();
  const latest = now - HOUR;
  const pad = (n: number) => String(n).padStart(2, '0');
  const dayOf = (ms: number) => {
    const date = new Date(ms);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  };
  const minuteOf = (ms: number) => {
    const date = new Date(ms);
    return `${dayOf(ms)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const today = dayOf(now);
  const previous: McpDigestEntry = {
    date: '2000-01-01',
    meta: {
      date: '2000-01-01', windowStart: null, windowEnd: latest - 10 * HOUR, generatedAt: Date.UTC(2000, 0, 1, 8),
      generator: 'claude-scheduled', editedByUser: false,
    },
  };
  const windowed = [
    feedItem({ id: 'aaaa1111-x', feedId: 'f2', title: 'AI 新闻', fetchedAt: latest - 2 * HOUR }),
    feedItem({ id: 'dddd4444-x', feedId: 'f1', title: '删掉的', fetchedAt: latest - HOUR, status: 'ignored' }),
  ];
  const digestDeps = (patch = {}) => deps({
    listFeeds: async () => feeds,
    listFeedFolders: async () => folders,
    listDigests: async () => [previous],
    readDigest: async date => (date === '2000-01-01'
      ? '---\nkind: digest\n---\n昨天的总结[[feed:zzzz]]。\n\n## AI科技\n头一句。第二句。\n'
      : null),
    latestFeedItemFetchedAt: async () => latest,
    listFeedItemsFetchedBetween: async () => windowed,
    ...patch,
  });
  type DigestRead = {
    date: string;
    exists: boolean;
    body?: string;
    edited_by_user?: boolean;
    written_at?: string;
    material: { period: string; item_count: number };
    previous: { date: string; summary: string; sections: unknown[] } | string;
    past_digests: Array<{ date: string; written_at?: string }>;
    note: string;
  };

  it('那天还没有速递：如实说没有，素材时间范围（到分钟）、上一份要点、往期清单照样给，不改条目状态', async () => {
    const setFeedItemStatus = vi.fn();
    const listFeedItemsFetchedBetween = vi.fn().mockResolvedValue(windowed);
    const result = await checkFeeds({ action: 'read', digest: today }, digestDeps({ setFeedItemStatus, listFeedItemsFetchedBetween })) as DigestRead;

    expect(result).toMatchObject({ date: today, exists: false });
    expect(result).not.toHaveProperty('body');
    const start = Math.floor((latest - 10 * HOUR + 1) / MINUTE) * MINUTE;
    expect(result.material).toEqual({ period: `${minuteOf(start)}..${minuteOf(latest)}`, item_count: 1 });
    expect(listFeedItemsFetchedBetween).toHaveBeenCalledWith(start, Math.floor(latest / MINUTE) * MINUTE + MINUTE - 1);
    expect(result.previous).toEqual({
      date: '2000-01-01', summary: '昨天的总结。', sections: [{ heading: 'AI科技', first: '头一句。' }],
    });
    expect(result.past_digests).toEqual([{ date: '2000-01-01', written_at: new Date(Date.UTC(2000, 0, 1, 8)).toISOString() }]);
    expect(result.note).toContain(`还没有速递`);
    expect(result.note).toContain(`period="${result.material.period}"`);
    expect(setFeedItemStatus).not.toHaveBeenCalled();
  });

  it('素材时间范围原样填进 list 的 period，拿到的就是同一段时间', async () => {
    const result = await checkFeeds({ action: 'read', digest: today }, digestDeps()) as DigestRead;
    const [from, to] = result.material.period.split('..');
    const range = parsePeriod(result.material.period);
    expect(range.since).toBe(Math.floor((latest - 10 * HOUR + 1) / MINUTE) * MINUTE);
    expect(range.until).toBe(Math.floor(latest / MINUTE) * MINUTE + MINUTE - 1);
    expect(range.label).toBe(`${from} 至 ${to}`);
  });

  it('用户改过的那天：给正文与标记，note 说照样能写、改动会出批注', async () => {
    const edited: McpDigestEntry = { date: today, meta: { ...previous.meta, date: today, editedByUser: true } };
    const result = await checkFeeds({ action: 'read', digest: 'latest' }, digestDeps({
      listDigests: async () => [previous, edited],
      readDigest: async (date: string) => (date === today
        ? '---\nkind: digest\nedited_by_user: true\n---\n今天的正文。\n'
        : '---\nkind: digest\n---\n昨天的总结。\n'),
    })) as DigestRead;
    expect(result).toMatchObject({ date: today, exists: true, edited_by_user: true, body: '今天的正文。' });
    expect(result.note).toMatch(/重写照样可以写[\s\S]*批注/);
  });

  it('空窗口：note 说正文只写一句；首份没有上一份时说清楚', async () => {
    const result = await checkFeeds({ action: 'read', digest: today }, digestDeps({
      listDigests: async () => [],
      latestFeedItemFetchedAt: async () => null,
    })) as DigestRead;
    expect(result.material.item_count).toBe(0);
    expect(result.note).toMatch(/只写一句「今天没有新的动态」/);
    expect(result.previous).toMatch(/第一份速递/);
  });

  it('补写往期：结束时间不超过那一天的 23:59', async () => {
    const result = await checkFeeds({ action: 'read', digest: '2000-01-02' }, digestDeps({
      listDigests: async () => [{ ...previous, meta: { ...previous.meta, windowEnd: new Date(2000, 0, 1, 8, 30).getTime() } }],
    })) as DigestRead;
    expect(result.material.period).toBe('2000-01-01 08:30..2000-01-02 23:59');
  });

  it('日期写错列出写法；英文界面的 note 与兜底是英文', async () => {
    await expect(checkFeeds({ action: 'read', digest: '昨天' }, digestDeps())).rejects.toThrow(/YYYY-MM-DD/);
    const result = await checkFeeds({ action: 'read', digest: today }, digestDeps({
      uiLanguage: async () => 'en',
      listDigests: async () => [],
      latestFeedItemFetchedAt: async () => null,
    })) as DigestRead;
    expect(result.note).toMatch(/There is no briefing for/);
    expect(result.note).toMatch(/"No new updates today"/);
    expect(result.previous).toMatch(/first briefing/);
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
