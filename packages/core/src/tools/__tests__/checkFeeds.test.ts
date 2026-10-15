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

import { checkFeeds, feedCategories, parsePeriod } from '../checkFeeds.js';
import { McpToolError, type McpDigestEntry, type McpFeedFolder } from '../types.js';
import { book, deps, feed, feedItem, topic } from './stubs.js';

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
  it('缺 action 或写错：报错并列出全部 action 与各自要传什么，不猜', async () => {
    await expect(checkFeeds({ feed: 'Latent' }, deps()))
      .rejects.toThrow(/check_feeds 缺少 action 参数（必传）[\s\S]*overview[\s\S]*list（条目清单，category \/ feed \/ period \/ query \/ status 至少传一个[\s\S]*read[\s\S]*digest_material/);
    await expect(checkFeeds({ digest: true }, deps())).rejects.toThrow(/缺少 action 参数/);
    await expect(checkFeeds({ action: 'mode2' }, deps())).rejects.toThrow(/action「mode2」认不出来/);
    await expect(checkFeeds({}, deps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/^check_feeds is missing the action parameter \(required\); options: overview/);
  });

  it('list 没给筛选条件、read 没给 item：说清要传什么', async () => {
    await expect(checkFeeds({ action: 'list' }, deps()))
      .rejects.toThrow(/action=list 至少要传 category \/ feed \/ period \/ query \/ status/);
    // 只传 status 也算筛选条件：「有哪些已收录的」这种问法要能列出来
    const saved = await checkFeeds({ action: 'list', status: 'saved' }, deps()) as { filter: { status: string } };
    expect(saved.filter.status).toBe('saved');
    await expect(checkFeeds({ action: 'read' }, deps())).rejects.toThrow(/action=read 要传 item/);
  });

  it('overview 用不上的参数照常忽略，返回里注明', async () => {
    const result = await checkFeeds({ action: 'overview', feed: 'Latent', mark_seen: false }, deps({
      listFeeds: async () => [],
    })) as { ignored: string };
    expect(result.ignored).toBe('action=overview 用不上这些参数，这次忽略了：feed、mark_seen。');
  });
});

describe('check_feeds · 第 1 档（不传参）', () => {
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

  it('按分类分组（侧栏顺序、未分类最后、空分类不出），分类里有未看的排前面，给未看总数与源总数', async () => {
    const result = await checkFeeds({ action: 'overview' }, deps({
      listFeeds: async () => feeds,
      listFeedFolders: async () => folders,
      countFeedUpdates: async () => counts,
    })) as Overview;

    expect(result.categories.map(group => [group.category, group.feeds.map(row => row.feed)])).toEqual([
      ['投资', ['雪球']],
      ['AI科技', ['Anthropic 工程博客', 'Latent Space']],
      ['未分类', ['Anthropic 新闻']],
    ]);
    expect(result.categories[1].feeds[0]).toMatchObject({ unseen: 3, today_new: 2 });
    expect(result.total_feeds).toBe(4);
    expect(result.total_unseen).toBe(4);
  });

  it('拉取失败的源带失败标记，数据截至时间取最近一次拉取', async () => {
    const result = await checkFeeds({ action: 'overview' }, deps({
      listFeeds: async () => feeds,
      listFeedFolders: async () => folders,
      countFeedUpdates: async () => counts,
    })) as Overview;

    expect(result.categories[2].feeds[0].failing).toContain('HTTP 503');
    expect(result.data_as_of).toBe(new Date(1_700_000_000_000).toISOString());
  });

  it('一个分类都没有时全部算未分类', async () => {
    const result = await checkFeeds({ action: 'overview' }, deps({ listFeeds: async () => feeds })) as Overview;
    expect(result.categories.map(group => group.category)).toEqual(['未分类']);
  });

  it('app 没开（依赖里没有拉新这件事）→ 注明数据截至上次拉取', async () => {
    const result = await checkFeeds({ action: 'overview' }, deps({ listFeeds: async () => feeds })) as { data_note: string };
    expect(result.data_note).toContain('未在运行');
    expect(result.data_note).toContain('数据截至上次拉取');
  });

  it('app 在跑 → 先让调度器拉一遍（限时 10 秒），不再说「截至上次拉取」', async () => {
    const refreshDueFeeds = vi.fn().mockResolvedValue(undefined);
    const result = await checkFeeds({ action: 'overview' }, deps({
      listFeeds: async () => feeds,
      refreshDueFeeds,
    })) as Record<string, unknown>;

    expect(refreshDueFeeds).toHaveBeenCalledWith(10_000);
    expect(result.data_note).toBeUndefined();
  });

  it('拉新失败不算故障：照常返回库里的，只补一句数据截至上次拉取', async () => {
    const result = await checkFeeds({ action: 'overview' }, deps({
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
    const result = await checkFeeds({ action: 'list', category: 'uncategorized', period: 'week' }, en()) as {
      filter: Record<string, unknown>; items: Array<Record<string, unknown>>; note: string; data_note: string;
    };
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ feedIds: ['f3'] });
    expect(result.filter).toMatchObject({ category: 'Uncategorized', period: 'Last 7 days' });
    expect(result.items[0]).toMatchObject({ category: 'AI科技', status: 'Unseen' });
    expect(result.items[1].status).toBe('Saved · Harness');
    expect(result.note).toMatch(/^Listing does not change status/);
    expect(result.data_note).toMatch(/not running/);

    await expect(checkFeeds({ action: 'list', category: 'AI 科技' }, en()))
      .rejects.toThrow(/No category named "AI 科技"\. Similar names: AI科技\. Existing categories: 投资, AI科技, 空分类, Uncategorized\./);
    await expect(checkFeeds({ action: 'list', period: 'last week' }, en())).rejects.toThrow(/^Unrecognized period "last week"/);
    await expect(checkFeeds({ action: 'list', feed: 'Latent', status: 'nope' }, en()))
      .rejects.toThrow(/^Unrecognized status "nope"\. Accepted values: unseen \(default\)/);
  });

  it('category 不命中 → 给相近的分类名与现有分类', async () => {
    await expect(checkFeeds({ action: 'list', category: 'AI 科技' }, listing()))
      .rejects.toThrow(/没有叫「AI 科技」的分类，相近的有：AI科技[\s\S]*现有分类：投资、AI科技、空分类、未分类/);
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

  it('feed 一个都不像 → 给相近的来源名', async () => {
    await expect(checkFeeds({ action: 'list', feed: 'Latent Spice 周刊' }, listing()))
      .rejects.toThrow(/没有叫「Latent Spice 周刊」的来源，相近的有：Latent Space/);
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

  it('只传 query 时 status 仍是默认的 unseen', async () => {
    const listFeedItems = vi.fn().mockResolvedValue([]);
    await checkFeeds({ action: 'list', query: 'harness' }, listing({ listFeedItems }));
    expect(listFeedItems.mock.calls[0][0]).toMatchObject({ query: 'harness', statuses: ['unseen'] });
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

  it('超过 30 条截断，尾行说还有多少条、怎么缩小范围', async () => {
    const many = Array.from({ length: 42 }, (_, i) => feedItem({ id: `i${i}`.padEnd(8, '0'), feedId: 'f1' }));
    const result = await checkFeeds({ action: 'list', query: 'x' }, listing({ listFeedItems: async () => many })) as {
      items: unknown[]; count: number; truncated: string;
    };

    expect(result.items).toHaveLength(30);
    expect(result.count).toBe(42);
    expect(result.truncated).toContain('还有 12 条');
    expect(result.truncated).toContain('加 feed 或 period 缩小范围');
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

describe('check_feeds · 第 4 档（digest）', () => {
  const HOUR = 60 * 60 * 1000;
  const now = Date.now();
  const latest = now - HOUR;
  const today = (() => {
    const date = new Date(now);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  })();
  const yesterday: McpDigestEntry = {
    date: '2000-01-01',
    meta: {
      date: '2000-01-01', windowStart: null, windowEnd: latest - 10 * HOUR, generatedAt: null,
      generator: 'claude-scheduled', editedByUser: false,
    },
  };
  const windowed = [
    feedItem({
      id: 'aaaa1111-x', feedId: 'f2', title: 'AI 新闻', fetchedAt: latest - 2 * HOUR, publishedAt: latest - 3 * HOUR,
      contentHtml: `<p>${'长'.repeat(2000)}</p>`,
    }),
    feedItem({ id: 'bbbb2222-x', feedId: 'f4', title: '投资周报', fetchedAt: latest, summary: '一句摘要' }),
    feedItem({ id: 'cccc3333-x', feedId: 'f3', title: '未分类那篇', fetchedAt: latest - HOUR }),
    feedItem({ id: 'dddd4444-x', feedId: 'f1', title: '删掉的', fetchedAt: latest - HOUR, status: 'ignored' }),
    feedItem({ id: 'eeee5555-x', feedId: 'f1', title: '补抓的旧文', fetchedAt: latest - HOUR, publishedAt: latest - 100 * HOUR }),
  ];
  const material = (patch = {}) => deps({
    listFeeds: async () => feeds,
    listFeedFolders: async () => folders,
    listDigests: async () => [yesterday],
    readDigest: async date => (date === '2000-01-01'
      ? '---\nkind: digest\n---\n昨天的总结[[feed:zzzz]]。\n\n## AI科技\n头一句。第二句。\n'
      : null),
    readTopicIntro: async () => '# 主题介绍\n- [[美债]]：利率\n',
    latestFeedItemFetchedAt: async () => latest,
    listFeedItemsFetchedBetween: async () => windowed,
    ...patch,
  });
  type Material = {
    date: string;
    window: { start: string; end: string };
    item_count: number;
    groups: Array<{ category: string; items: Array<Record<string, string>> }>;
    topic_intro: string;
    previous: { date: string; summary: string; sections: unknown[] } | string;
    today_exists: { exists: boolean; edited_by_user: boolean };
    rules: string[];
    note: string;
  };

  it('窗口内条目按分类分组（侧栏顺序、未分类最后、空组不出），排除已删除与历史补抓', async () => {
    const listFeedItemsFetchedBetween = vi.fn().mockResolvedValue(windowed);
    const result = await checkFeeds({ action: 'digest_material' }, material({ listFeedItemsFetchedBetween })) as Material;

    expect(listFeedItemsFetchedBetween).toHaveBeenCalledWith(latest - 10 * HOUR, latest);
    expect(result.date).toBe(today);
    expect(result.window).toEqual({
      start: new Date(latest - 10 * HOUR).toISOString(), end: new Date(latest).toISOString(),
    });
    expect(result.groups.map(group => [group.category, group.items.map(item => item.item)])).toEqual([
      ['投资', ['bbbb2222']],
      ['AI科技', ['aaaa1111']],
      ['未分类', ['cccc3333']],
    ]);
    expect(result.item_count).toBe(3);
    expect(result.groups[1].items[0]).toMatchObject({ title: 'AI 新闻', feed: 'Anthropic 工程博客' });
    expect(result.groups[1].items[0].published_at).toBe(new Date(latest - 3 * HOUR).toISOString());
    expect([...result.groups[1].items[0].excerpt]).toHaveLength(1501);
    expect(result.groups[0].items[0].excerpt).toBe('一句摘要');
  });

  it('附主题介绍、上一份的提要（去角标）、今天是否已有、写作规则', async () => {
    const result = await checkFeeds({ action: 'digest_material' }, material()) as Material;
    expect(result.topic_intro).toContain('[[美债]]');
    expect(result.previous).toEqual({
      date: '2000-01-01', summary: '昨天的总结。', sections: [{ heading: 'AI科技', first: '头一句。' }],
    });
    expect(result.today_exists).toEqual({ exists: false, edited_by_user: false });
    expect(result.rules.join('')).toMatch(/\[\[feed:短ID\]\]/);
    expect(result.note).toMatch(/edit_page\(action=create, kind=速递, body=…\)/);
  });

  it('不改任何条目的状态，app 在跑时先拉新', async () => {
    const setFeedItemStatus = vi.fn();
    const refreshDueFeeds = vi.fn().mockResolvedValue(undefined);
    await checkFeeds({ action: 'digest_material' }, material({ setFeedItemStatus, refreshDueFeeds }));
    expect(setFeedItemStatus).not.toHaveBeenCalled();
    expect(refreshDueFeeds).toHaveBeenCalledWith(10_000);
  });

  it('今天的速递用户编辑过 → note 里直说不要再写', async () => {
    const edited: McpDigestEntry = { date: today, meta: { ...yesterday.meta, date: today, editedByUser: true } };
    const result = await checkFeeds({ action: 'digest_material' }, material({ listDigests: async () => [yesterday, edited] })) as Material;
    expect(result.today_exists).toEqual({ exists: true, edited_by_user: true });
    expect(result.note).toMatch(/用户已编辑过今天的速递，不要再写/);
  });

  it('空窗口 → groups 为空，note 说只写一句', async () => {
    const result = await checkFeeds({ action: 'digest_material' }, material({
      latestFeedItemFetchedAt: async () => latest - 20 * HOUR,
    })) as Material;
    expect(result.groups).toEqual([]);
    expect(result.note).toMatch(/只写一句「今天没有新的动态」/);
  });

  it('首份没有上一份，也没有主题介绍时说清楚', async () => {
    const result = await checkFeeds({ action: 'digest_material' }, material({
      listDigests: async () => [],
      readTopicIntro: async () => null,
    })) as Material;
    expect(result.previous).toMatch(/第一份速递/);
    expect(result.topic_intro).toMatch(/还没有主题介绍/);
  });

  it('超过 80 条按到达时间取最新的 80 条并注明', async () => {
    const many = Array.from({ length: 90 }, (_, i) =>
      feedItem({ id: `m${String(i).padStart(7, '0')}`, feedId: 'f2', fetchedAt: latest - (90 - i) * 1000 }));
    const result = await checkFeeds({ action: 'digest_material' }, material({ listFeedItemsFetchedBetween: async () => many })) as Material;
    expect(result.item_count).toBe(80);
    expect(result.groups[0].items.some(item => item.item === 'm0000000')).toBe(false);
    expect(result.note).toMatch(/窗口里有 90 条，按到达时间只给了最新的 80 条/);
  });

  it('与其它参数互斥：传了的注明忽略', async () => {
    const result = await checkFeeds({ action: 'digest_material', feed: 'Latent', item: 'aaaa' }, material()) as Material;
    expect(result.note).toMatch(/忽略了：feed、item/);
  });

  it('英文界面：rules、note 与兜底文字都是英文，空窗口句是英文那句', async () => {
    const result = await checkFeeds({ action: 'digest_material' }, material({
      uiLanguage: async () => 'en',
      listDigests: async () => [],
      readTopicIntro: async () => null,
      latestFeedItemFetchedAt: async () => latest - 20 * HOUR,
    })) as Material;
    expect(result.rules).toHaveLength(10);
    expect(result.rules.join('\n')).not.toMatch(/[\u4e00-\u9fff]/);
    expect(result.rules.join('\n')).toMatch(/"Worth a look" and "Everything else"/);
    expect(result.rules.join('\n')).toMatch(/\(covered by several feeds\), \(related to \[\[research topic\]\]\), \(not in your wiki yet\)/);
    expect(result.note).toMatch(/write just the sentence "No new updates today" with edit_page\(action=create, kind="速递"/);
    // kind 是中文固定值，照原样写给模型；除此之外不夹中文
    expect(result.note.replaceAll('速递', '')).not.toMatch(/[\u4e00-\u9fff]/);
    expect(result.previous).toMatch(/first briefing/);
    expect(result.topic_intro).toMatch(/no topic intro file yet/);
  });

  it('英文界面：未分类组叫 Uncategorized，rules 按 words 限长', async () => {
    const result = await checkFeeds({ action: 'digest_material' }, material({ uiLanguage: async () => 'en' })) as Material & {
      data_note: string;
    };
    expect(result.groups.map(group => group.category)).toEqual(['投资', 'AI科技', 'Uncategorized']);
    expect(result.rules.join('\n')).toMatch(/within 300 words/);
    expect(result.data_note).toMatch(/^The Reading app is not running/);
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
