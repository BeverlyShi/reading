/**
 * manage_feeds：订阅源的五个动作（list / follow / unfollow / update / mark）。
 *
 * 覆盖：list 合并内置目录与自己导入的源（已关注的带管理信息，按 followed / query / category 筛）；
 * follow 的四种 target（目录名 / 站点链接 / RSS 直链 / rsshub://）、多个订阅地址给候选、放进分类（不存在就新建）、
 * 已关注不重复添加；unfollow 目录源直接删、自己导入的先提醒带 confirm 才删；update 改源设置与分类增改删；
 * mark 批量标已看 / 删除（只动该动的）；英文界面与 app 没开。
 * 范围写法（categories / all）：mark 一次改几个分类并按分类报数、全部删除先确认、按状态循环取不漏标；
 * unfollow 按分类 / 全部先预览、带 confirm 才取消；update 批量改源与一次删几个分类；list 源多时给分组概况。
 */

import { describe, it, expect, vi } from 'vitest';

import { checkFeeds } from '../checkFeeds.js';
import { MARK_CAP, manageFeeds } from '../manageFeeds.js';
import type { McpFeedFolder, McpFeedItem, McpFeedItemQuery } from '../types.js';
import { deps, feed, feedItem } from './stubs.js';

const directory = [
  { category: 'AI', title: 'Latent Space', url: 'https://latent.space/feed', desc: 'AI 工程播客' },
  { category: 'AI', title: 'Anthropic News', url: 'https://anthropic.com/rss', desc: '官方动态' },
  { category: '投资', title: 'SemiAnalysis', url: 'https://semianalysis.com/feed', desc: '半导体与投资分析' },
];

const folders: McpFeedFolder[] = [
  { id: 'd1', name: 'AI科技', position: 0 },
  { id: 'd2', name: '投资', position: 1 },
];

const feeds = [
  feed({ id: 'f1', title: 'Latent Space', url: 'https://latent.space/feed', siteUrl: 'https://latent.space', folderId: 'd1', intervalMin: 60 }),
  feed({ id: 'f2', title: '我自己加的', url: 'rsshub://twitter/user/x', lastError: 'HTTP 503' }),
];

const managing = (patch = {}) => deps({
  listFeeds: async () => feeds,
  listFeedFolders: async () => folders,
  listFeedDirectory: async () => directory,
  ...patch,
});

type Listing = {
  count: number;
  groups: Array<{ category: string; feeds: Array<Record<string, unknown>> }>;
  note: string;
};

describe('manage_feeds · list', () => {
  it('一张清单：目录按分类分组、自己导入的单列一组；已关注的打标记并带管理信息', async () => {
    const result = await manageFeeds({ action: 'list' }, managing()) as Listing;
    expect(result.count).toBe(4);
    expect(result.groups.map(group => group.category)).toEqual(['AI', '投资', '自己加的']);
    expect(result.groups[0].feeds[0]).toMatchObject({
      title: 'Latent Space', followed: true, category: 'AI科技', site: 'https://latent.space', type: 'RSS', interval_min: 60,
    });
    expect(result.groups[0].feeds[1]).not.toHaveProperty('followed');
    expect(result.groups[2].feeds[0]).toMatchObject({
      title: '我自己加的', followed: true, self_added: true, type: 'RSSHub 路由', category: '未分类', last_error: 'HTTP 503',
    });
  });

  it('X 账号订阅（x.com/<handle>，可带 ?reposts=1）的来源类型是「X 账号」', async () => {
    const xFeeds = [
      feed({ id: 'x1', title: '宝玉 (@dotey)', url: 'https://x.com/dotey' }),
      feed({ id: 'x2', title: 'OpenAI (@openai)', url: 'https://x.com/openai?reposts=1' }),
    ];
    const result = await manageFeeds({ action: 'list', followed: true }, managing({ listFeeds: async () => xFeeds })) as Listing;
    const types = result.groups.flatMap(group => group.feeds.map(item => item.type));
    expect(types).toEqual(['X 账号', 'X 账号']);
  });

  it('followed / query / category 筛', async () => {
    const notFollowed = await manageFeeds({ action: 'list', followed: false }, managing()) as Listing;
    expect(notFollowed.groups.flatMap(group => group.feeds.map(row => row.title))).toEqual(['Anthropic News', 'SemiAnalysis']);
    const invest = await manageFeeds({ action: 'list', query: '投资', followed: false }, managing()) as Listing;
    expect(invest.groups.flatMap(group => group.feeds.map(row => row.title))).toEqual(['SemiAnalysis']);
    const inFolder = await manageFeeds({ action: 'list', category: 'AI科技' }, managing()) as Listing;
    expect(inFolder.groups.flatMap(group => group.feeds.map(row => row.title))).toEqual(['Latent Space']);
    const uncategorized = await manageFeeds({ action: 'list', category: '未分类' }, managing()) as Listing;
    expect(uncategorized.groups.flatMap(group => group.feeds.map(row => row.title))).toEqual(['我自己加的']);
  });

  it('query 几个说法一次传：命中任一个就算，命中多的排前面；返回带上用户已有的分类', async () => {
    const result = await manageFeeds({ action: 'list', query: 'AI 工程 半导体' }, managing()) as Listing & { your_categories: string[] };
    expect(result.groups.flatMap(group => group.feeds.map(row => row.title))).toEqual(['Latent Space', 'Anthropic News', 'SemiAnalysis']);
    expect(result.your_categories).toEqual(['AI科技', '投资']);
    const quoted = await manageFeeds({ action: 'list', query: '"工程 半导体"' }, managing()) as Listing;
    expect(quoted.count).toBe(0);
  });

  it('零命中给下一步；分类不命中给候选', async () => {
    const empty = await manageFeeds({ action: 'list', query: '没有这种源' }, managing()) as Listing;
    expect(empty.count).toBe(0);
    expect(empty.note).toContain('follow');
    await expect(manageFeeds({ action: 'list', category: 'AI 科技 周报' }, managing())).rejects.toThrow(/AI科技/);
  });
});

describe('manage_feeds · follow', () => {
  const followed = { feedId: 'f9', title: 'SemiAnalysis', siteUrl: 'https://semianalysis.com', itemCount: 30 };

  it('传目录里的名字就能关注；首次拉到的说清按已看处理', async () => {
    const followFeed = vi.fn().mockResolvedValue(followed);
    const result = await manageFeeds({ action: 'follow', target: 'semianalysis' }, managing({ followFeed })) as {
      status: string; feed: string; first_fetch_items: number; note: string;
    };
    expect(followFeed).toHaveBeenCalledWith('https://semianalysis.com/feed', null);
    expect(result).toMatchObject({ status: 'followed', feed: 'SemiAnalysis', first_fetch_items: 30 });
    expect(result.note).toContain('按已看处理、不算更新');
  });

  it('带 category：已有的同名分类直接放进去，没有就新建（不模糊匹配到别的分类）', async () => {
    const followFeed = vi.fn().mockResolvedValue(followed);
    const createFeedFolder = vi.fn().mockResolvedValue({ id: 'd9', name: '科技', position: 2 });
    await manageFeeds({ action: 'follow', target: 'semianalysis', category: '投资' }, managing({ followFeed, createFeedFolder }));
    expect(followFeed).toHaveBeenLastCalledWith('https://semianalysis.com/feed', 'd2');
    expect(createFeedFolder).not.toHaveBeenCalled();

    const result = await manageFeeds({ action: 'follow', target: 'semianalysis', category: '科技', new_category: true }, managing({ followFeed, createFeedFolder })) as {
      category: string; note: string;
    };
    expect(createFeedFolder).toHaveBeenCalledWith('科技');
    expect(followFeed).toHaveBeenLastCalledWith('https://semianalysis.com/feed', 'd9');
    expect(result.category).toBe('科技');
    expect(result.note).toContain('新建的');
  });

  it('站点链接走发现流程；声明了好几个订阅地址就给候选、不关注', async () => {
    const followFeed = vi.fn().mockResolvedValue({ ...followed, title: 'Anthropic Engineering' });
    const single = vi.fn().mockResolvedValue({ feedUrl: 'https://eng.anthropic.com/rss.xml' });
    await manageFeeds({ action: 'follow', target: 'https://eng.anthropic.com' }, managing({ discoverFeed: single, followFeed }));
    expect(followFeed).toHaveBeenCalledWith('https://eng.anthropic.com/rss.xml', null);

    followFeed.mockClear();
    const several = vi.fn().mockResolvedValue({
      feedUrl: 'https://x.test/posts.xml',
      candidates: [{ url: 'https://x.test/posts.xml', title: '文章' }, { url: 'https://x.test/comments.xml', title: '评论' }],
    });
    const result = await manageFeeds({ action: 'follow', target: 'https://x.test' }, managing({ discoverFeed: several, followFeed })) as {
      status: string; candidates: unknown[]; note: string;
    };
    expect(followFeed).not.toHaveBeenCalled();
    expect(result.status).toBe('choose');
    expect(result.candidates).toEqual([{ url: 'https://x.test/posts.xml', title: '文章' }, { url: 'https://x.test/comments.xml', title: '评论' }]);
  });

  it('rsshub:// 路由直接用；已关注过 → 直接说已关注；没有 RSS → 建议 rsshub', async () => {
    const discoverFeed = vi.fn();
    const followFeed = vi.fn().mockResolvedValue({ ...followed, title: '某个路由' });
    await manageFeeds({ action: 'follow', target: 'rsshub://twitter/user/y' }, managing({ discoverFeed, followFeed }));
    expect(discoverFeed).not.toHaveBeenCalled();
    expect(followFeed).toHaveBeenCalledWith('rsshub://twitter/user/y', null);

    const exists = await manageFeeds({ action: 'follow', target: 'latent space' }, managing({ followFeed })) as { status: string; note: string };
    expect(exists.status).toBe('exists');
    expect(exists.note).toContain('已关注，叫「Latent Space」');

    await expect(manageFeeds({ action: 'follow', target: 'https://example.com' }, managing({ discoverFeed: async () => null, followFeed })))
      .rejects.toThrow(/没有公开 RSS[\s\S]*rsshub:\/\//);
  });

  it('名字都不命中 → 给相近的；缺 target → 说要传什么并附示例', async () => {
    await expect(manageFeeds({ action: 'follow', target: 'SemiAnalyst' }, managing({ followFeed: vi.fn() })))
      .rejects.toThrow(/相近的有：SemiAnalysis[\s\S]*直接把地址放进 targets/);
    await expect(manageFeeds({ action: 'follow' }, managing({ followFeed: vi.fn() })))
      .rejects.toThrow('action=follow 要传 targets，例如 {"action":"follow","targets":["https://sspai.com"]}。');
  });

  it('一次关注几个：逐个给结果，已关注 / 失败不拖累其他的，分类只建一次', async () => {
    const followFeed = vi.fn(async (url: string) => (
      url.includes('anthropic') ? { feedId: 'f8', title: 'Anthropic News', itemCount: 10 } : followed));
    const createFeedFolder = vi.fn().mockResolvedValue({ id: 'd9', name: '科技', position: 2 });
    const result = await manageFeeds({
      action: 'follow', targets: ['semianalysis', 'Anthropic News', 'Latent Space', 'SemiAnalyst 周刊'], category: '科技', new_category: true,
    }, managing({ followFeed, createFeedFolder })) as {
      category: string; category_created: boolean; results: Array<{ target: string; status: string; feed?: string; reason?: string }>;
      summary: string; note: string;
    };
    expect(followFeed).toHaveBeenCalledTimes(2);
    expect(followFeed).toHaveBeenCalledWith('https://semianalysis.com/feed', 'd9');
    expect(createFeedFolder).toHaveBeenCalledTimes(1);
    expect(result.results.map(row => row.status)).toEqual(['followed', 'followed', 'exists', 'failed']);
    expect(result.results[2].feed).toBe('Latent Space');
    expect(result.results[3].reason).toMatch(/相近的有：SemiAnalysis/);
    expect(result).toMatchObject({ category: '科技', category_created: true });
    expect(result.summary).toBe('4 个里新关注 2 个，放进了分类「科技」（新建的）；已关注过 1 个、要选地址 0 个、失败 1 个。');
    expect(result.note).toContain('按已看处理、不算更新');
  });

  it('分类不存在又没带 new_category：一个都不关注，列出已有分类与相近的', async () => {
    const followFeed = vi.fn().mockResolvedValue(followed);
    const createFeedFolder = vi.fn();
    await expect(manageFeeds({ action: 'follow', targets: ['semianalysis'], category: '投资分析' }, managing({ followFeed, createFeedFolder })))
      .rejects.toThrow(/还没有叫「投资分析」的分类，本次一个都没有关注。相近的有：投资。用户已有的分类：AI科技、投资。[\s\S]*new_category: true/);
    expect(followFeed).not.toHaveBeenCalled();
    expect(createFeedFolder).not.toHaveBeenCalled();
    // 「未分类」不算新分类
    await manageFeeds({ action: 'follow', target: 'semianalysis', category: '未分类' }, managing({ followFeed, createFeedFolder }));
    expect(followFeed).toHaveBeenLastCalledWith('https://semianalysis.com/feed', null);
  });

  it('一次关注几个全都没成：不留一个空分类', async () => {
    const createFeedFolder = vi.fn();
    const result = await manageFeeds({ action: 'follow', targets: ['Latent Space', '不存在的源 XYZ'], category: '科技', new_category: true },
      managing({ followFeed: vi.fn(), createFeedFolder })) as { results: Array<{ status: string }> };
    expect(result.results.map(row => row.status)).toEqual(['exists', 'failed']);
    expect(createFeedFolder).not.toHaveBeenCalled();
  });
});

describe('manage_feeds · unfollow', () => {
  it('目录里的源：直接删，连带删条目，说清保留了几份已收录资料', async () => {
    const unfollowFeed = vi.fn();
    const result = await manageFeeds({ action: 'unfollow', feed: 'latent' }, managing({
      unfollowFeed,
      countFeedItems: async () => ({ total: 42, saved: 3 }),
    })) as { status: string; removed_items: number; kept_books: number; note: string };
    expect(unfollowFeed).toHaveBeenCalledWith('f1');
    expect(result).toMatchObject({ status: 'unfollowed', removed_items: 42, kept_books: 3 });
  });

  it('自己导入的源：第一次只提醒、不删；带 confirm: true 才删', async () => {
    const unfollowFeed = vi.fn();
    const counting = { unfollowFeed, countFeedItems: async () => ({ total: 5, saved: 0 }) };
    const first = await manageFeeds({ action: 'unfollow', feed: '我自己加的' }, managing(counting)) as { status: string; note: string };
    expect(first.status).toBe('needs_confirm');
    expect(first.note).toMatch(/内置目录里没有它[\s\S]*重新贴一次链接[\s\S]*confirm: true/);
    expect(unfollowFeed).not.toHaveBeenCalled();

    const second = await manageFeeds({ action: 'unfollow', feed: '我自己加的', confirm: true }, managing(counting)) as { status: string };
    expect(second.status).toBe('unfollowed');
    expect(unfollowFeed).toHaveBeenCalledWith('f2');
  });

  it('一次取消几个：目录源直接删，自己导入的等确认，不命中的单列失败', async () => {
    const unfollowFeed = vi.fn();
    const result = await manageFeeds({ action: 'unfollow', feeds: ['latent', '我自己加的', 'Latent Spice 周刊'] }, managing({
      unfollowFeed,
      countFeedItems: async () => ({ total: 42, saved: 3 }),
    })) as { results: Array<{ feed: string; status: string }>; summary: string; note: string };
    expect(unfollowFeed).toHaveBeenCalledTimes(1);
    expect(unfollowFeed).toHaveBeenCalledWith('f1');
    expect(result.results.map(row => [row.feed, row.status])).toEqual([
      ['Latent Space', 'unfollowed'], ['我自己加的', 'needs_confirm'], ['Latent Spice 周刊', 'failed'],
    ]);
    expect(result.summary).toBe('3 个里取消了 1 个（删掉 42 条条目）；等用户确认 1 个、失败 1 个。');
    expect(result.note).toMatch(/「我自己加的」是用户自己导入的源[\s\S]*confirm: true/);
  });

  it('名字不命中 → 给候选，不删任何东西', async () => {
    const unfollowFeed = vi.fn();
    await expect(manageFeeds({ action: 'unfollow', feed: 'Latent Spice 周刊' }, managing({ unfollowFeed })))
      .rejects.toThrow(/相近的有：Latent Space/);
    expect(unfollowFeed).not.toHaveBeenCalled();
  });
});

describe('manage_feeds · update', () => {
  it('改源：暂停、频率、放进分类（「未分类」= 移出）一次改几个源', async () => {
    const updateFeeds = vi.fn();
    const result = await manageFeeds({
      action: 'update', feeds: ['latent', '我自己加的'], paused: true, interval: '1d', category: '未分类',
    }, managing({ updateFeeds })) as { feeds: string[]; changed: string[] };
    expect(updateFeeds).toHaveBeenCalledWith(['f1', 'f2'], { paused: true, intervalMin: 1440, folderId: null });
    expect(result.feeds).toEqual(['Latent Space', '我自己加的']);
    expect(result.changed).toEqual(['暂停拉取', '拉取频率改成 1d', '移出分类（未分类）']);
  });

  it('改显示名称只能一个源；频率写错、什么都没改都拒', async () => {
    const updateFeeds = vi.fn();
    await manageFeeds({ action: 'update', feeds: ['latent'], title: 'LS' }, managing({ updateFeeds }));
    expect(updateFeeds).toHaveBeenCalledWith(['f1'], { title: 'LS' });
    await expect(manageFeeds({ action: 'update', feeds: ['latent', '我自己加的'], title: 'LS' }, managing({ updateFeeds })))
      .rejects.toThrow(/一次只能改一个源/);
    await expect(manageFeeds({ action: 'update', feeds: ['latent'], interval: '2h' }, managing({ updateFeeds })))
      .rejects.toThrow(/15m \/ 1h \/ 6h \/ 1d/);
    await expect(manageFeeds({ action: 'update', feeds: ['latent'] }, managing({ updateFeeds })))
      .rejects.toThrow(/paused \/ interval \/ category \/ title 至少传一个/);
  });

  it('改分类本身：新建、改名（重名拒）、删除（只删分组）', async () => {
    const createFeedFolder = vi.fn().mockResolvedValue({ id: 'd9', name: '播客', position: 2 });
    const renameFeedFolder = vi.fn();
    const deleteFeedFolder = vi.fn();
    const writes = managing({ createFeedFolder, renameFeedFolder, deleteFeedFolder });

    expect(await manageFeeds({ action: 'update', category: '播客' }, writes)).toMatchObject({ status: 'created', category: '播客' });
    expect(await manageFeeds({ action: 'update', category: '投资' }, writes)).toMatchObject({ status: 'exists' });
    expect(await manageFeeds({ action: 'update', category: 'AI科技', new_name: '人工智能' }, writes)).toMatchObject({ status: 'renamed' });
    expect(renameFeedFolder).toHaveBeenCalledWith('d1', '人工智能');
    await expect(manageFeeds({ action: 'update', category: 'AI科技', new_name: '投资' }, writes)).rejects.toThrow(/已经有一个叫「投资」的分类/);
    const removed = await manageFeeds({ action: 'update', category: '投资', delete_category: true }, writes) as { note: string };
    expect(deleteFeedFolder).toHaveBeenCalledWith('d2');
    expect(removed.note).toMatch(/只删了分组[\s\S]*仍然关注着/);
    await expect(manageFeeds({ action: 'update' }, writes)).rejects.toThrow(/action=update 要传 feeds 或 category/);
  });
});

describe('manage_feeds · category', () => {
  it('category 动作：新建、改名、删除一个分类，和 update 的老路结果一样', async () => {
    const createFeedFolder = vi.fn().mockResolvedValue({ id: 'd9', name: '播客', position: 2 });
    const renameFeedFolder = vi.fn();
    const deleteFeedFolder = vi.fn();
    const writes = managing({ createFeedFolder, renameFeedFolder, deleteFeedFolder });

    expect(await manageFeeds({ action: 'category', category: '播客' }, writes)).toMatchObject({ status: 'created', category: '播客' });
    expect(await manageFeeds({ action: 'category', category: 'AI科技', new_name: '人工智能' }, writes)).toMatchObject({ status: 'renamed' });
    expect(renameFeedFolder).toHaveBeenCalledWith('d1', '人工智能');
    await manageFeeds({ action: 'category', category: '投资', delete_category: true }, writes);
    expect(deleteFeedFolder).toHaveBeenCalledWith('d2');
    await expect(manageFeeds({ action: 'category' }, writes)).rejects.toThrow(/category/);
  });

  it('category 动作：categories + delete_category 一次删几个；几个分类不删时拒绝', async () => {
    const deleteFeedFolder = vi.fn();
    const writes = managing({ deleteFeedFolder });
    const result = await manageFeeds({ action: 'category', categories: ['AI科技', '投资'], delete_category: true }, writes) as { results: Array<{ status: string }> };
    expect(deleteFeedFolder.mock.calls.map(call => call[0])).toEqual(['d1', 'd2']);
    expect(result.results.map(row => row.status)).toEqual(['deleted', 'deleted']);
    await expect(manageFeeds({ action: 'category', categories: ['AI科技', '投资'], new_name: 'x' }, writes)).rejects.toThrow(/一次只能新建或改名一个分类/);
  });
});

describe('manage_feeds · mark', () => {
  const items = [
    feedItem({ id: 'aaaa1111-x', feedId: 'f1', status: 'unseen', fetchedAt: 1 }),
    feedItem({ id: 'bbbb2222-x', feedId: 'f1', status: 'seen', fetchedAt: 2 }),
    feedItem({ id: 'cccc3333-x', feedId: 'f1', status: 'saved', fetchedAt: 3 }),
  ];

  it('按源标已看：只动未看的（已看、已收录的不动）', async () => {
    const setFeedItemsStatus = vi.fn();
    const listFeedItems = vi.fn().mockResolvedValue(items);
    const result = await checkFeeds({ action: 'mark', status: 'seen', feed: 'latent' }, managing({ setFeedItemsStatus, listFeedItems })) as { changed: number };
    expect(listFeedItems).toHaveBeenCalledWith(expect.objectContaining({ feedIds: ['f1'] }));
    expect(setFeedItemsStatus).toHaveBeenCalledWith(['aaaa1111-x'], 'seen');
    expect(result.changed).toBe(1);
  });

  it('按分类删除，可叠加 period；已收录的不删', async () => {
    const setFeedItemsStatus = vi.fn();
    const listFeedItems = vi.fn().mockResolvedValue(items);
    const result = await checkFeeds({ action: 'mark', status: 'deleted', category: 'AI科技', period: 'today' }, managing({ setFeedItemsStatus, listFeedItems })) as {
      changed: number; note: string;
    };
    expect(listFeedItems).toHaveBeenCalledWith(expect.objectContaining({ feedIds: ['f1'], since: expect.any(Number), until: expect.any(Number) }));
    expect(setFeedItemsStatus).toHaveBeenCalledWith(['aaaa1111-x', 'bbbb2222-x'], 'ignored');
    expect(result.note).toMatch(/已收录进主题的不受影响/);
  });

  it('按条目短 ID 改；status 与范围缺了都拒，一条都不改', async () => {
    const setFeedItemsStatus = vi.fn();
    const findFeedItemsByIdPrefix = vi.fn(async (prefix: string) => items.filter(item => item.id.startsWith(prefix)));
    await checkFeeds({ action: 'mark', status: 'seen', items: ['aaaa1111'] }, managing({ setFeedItemsStatus, findFeedItemsByIdPrefix }));
    expect(setFeedItemsStatus).toHaveBeenCalledWith(['aaaa1111-x'], 'seen');
    await expect(checkFeeds({ action: 'mark', items: ['aaaa1111'] }, managing({ setFeedItemsStatus }))).rejects.toThrow(/action=mark 要传 status/);
    await expect(checkFeeds({ action: 'mark', status: 'read', items: ['aaaa1111'] }, managing({ setFeedItemsStatus }))).rejects.toThrow(/seen（标已看）或 deleted/);
    await expect(checkFeeds({ action: 'mark', status: 'seen' }, managing({ setFeedItemsStatus }))).rejects.toThrow(/items（条目短 ID）、feed \/ feeds（整个源）、category \/ categories（整个分类）、all（订阅里全部）至少传一个/);
    await expect(checkFeeds({ action: 'mark', status: 'seen', items: ['zzzz'] }, managing({ setFeedItemsStatus, findFeedItemsByIdPrefix })))
      .rejects.toThrow(/没有短 ID 为「zzzz」的条目/);
    expect(setFeedItemsStatus).toHaveBeenCalledTimes(1);
  });
});

describe('manage_feeds · 范围写法（categories / all）', () => {
  const scopeFeedsList = [
    feed({ id: 'f1', title: 'Latent Space', url: 'https://latent.space/feed', folderId: 'd1' }),
    feed({ id: 'f2', title: '我自己加的', url: 'rsshub://twitter/user/x' }),
    feed({ id: 'f3', title: 'SemiAnalysis', url: 'https://semianalysis.com/feed', folderId: 'd2' }),
  ];
  const ranged = (patch = {}) => managing({ listFeeds: async () => scopeFeedsList, ...patch });
  const pool = [
    feedItem({ id: 'a1', feedId: 'f1', status: 'unseen' }),
    feedItem({ id: 'a2', feedId: 'f1', status: 'unseen' }),
    feedItem({ id: 'a3', feedId: 'f1', status: 'seen' }),
    feedItem({ id: 'b1', feedId: 'f2', status: 'unseen' }),
    feedItem({ id: 'c1', feedId: 'f3', status: 'unseen' }),
    feedItem({ id: 'c2', feedId: 'f3', status: 'saved' }),
  ];
  /** 取数桩按 feedIds / statuses / limit 真筛，setFeedItemsStatus 真改状态 */
  const store = (items: McpFeedItem[]) => {
    const rows = items.map(item => ({ ...item }));
    const listFeedItems = vi.fn(async (q: McpFeedItemQuery) => rows
      .filter(item => !q.feedIds || q.feedIds.includes(item.feedId))
      .filter(item => !q.statuses || q.statuses.includes(item.status))
      .slice(0, q.limit ?? rows.length));
    const setFeedItemsStatus = vi.fn(async (ids: string[], status: McpFeedItem['status']) => {
      for (const row of rows) if (ids.includes(row.id)) row.status = status;
    });
    return { rows, listFeedItems, setFeedItemsStatus };
  };

  it('mark：几个分类一次改完，按分类报数；取数只要未看的', async () => {
    const { listFeedItems, setFeedItemsStatus } = store(pool);
    const result = await checkFeeds({ action: 'mark', status: 'seen', categories: ['AI科技', '未分类'] }, ranged({ listFeedItems, setFeedItemsStatus })) as {
      changed: number; by_category: Array<{ category: string; changed: number }>;
    };
    expect(listFeedItems).toHaveBeenCalledWith(expect.objectContaining({ feedIds: ['f1', 'f2'], statuses: ['unseen'], limit: MARK_CAP }));
    expect(setFeedItemsStatus).toHaveBeenCalledWith(['a1', 'a2', 'b1'], 'seen');
    expect(result.changed).toBe(3);
    expect(result.by_category).toEqual([{ category: 'AI科技', changed: 2 }, { category: '未分类', changed: 1 }]);
  });

  it('mark all 标已看：订阅里全部，不用确认', async () => {
    const { listFeedItems, setFeedItemsStatus } = store(pool);
    const result = await checkFeeds({ action: 'mark', status: 'seen', all: true }, ranged({ listFeedItems, setFeedItemsStatus })) as {
      changed: number; by_category: Array<{ category: string; changed: number }>;
    };
    expect(result.changed).toBe(4);
    expect(result.by_category).toEqual([
      { category: 'AI科技', changed: 2 }, { category: '未分类', changed: 1 }, { category: '投资', changed: 1 },
    ]);
  });

  it('mark all 删除：没带 confirm 只数不删，带了才删（已收录的不动）', async () => {
    const { rows, listFeedItems, setFeedItemsStatus } = store(pool);
    const first = await checkFeeds({ action: 'mark', status: 'deleted', all: true }, ranged({ listFeedItems, setFeedItemsStatus })) as {
      needs_confirm: boolean; would_change: number; by_category: unknown[]; note: string;
    };
    expect(setFeedItemsStatus).not.toHaveBeenCalled();
    expect(first).toMatchObject({ needs_confirm: true, would_change: 5 });
    expect(first.by_category).toHaveLength(3);
    expect(first.note).toMatch(/5 条文章都删掉[\s\S]*本次没有删[\s\S]*confirm: true/);

    const second = await checkFeeds({ action: 'mark', status: 'deleted', all: true, confirm: true }, ranged({ listFeedItems, setFeedItemsStatus })) as { changed: number };
    expect(second.changed).toBe(5);
    expect(rows.find(row => row.id === 'c2')?.status).toBe('saved');
  });

  it('mark 不漏标：已看的旧条目超过一轮上限，未看的照样全标到', async () => {
    const old = Array.from({ length: MARK_CAP + 5 }, (_, i) => feedItem({ id: `old-${i}`, feedId: 'f1', status: 'seen' }));
    const fresh = Array.from({ length: MARK_CAP + 3 }, (_, i) => feedItem({ id: `new-${i}`, feedId: 'f1', status: 'unseen' }));
    const { rows, listFeedItems, setFeedItemsStatus } = store([...old, ...fresh]);
    const result = await checkFeeds({ action: 'mark', status: 'seen', feed: 'latent' }, ranged({ listFeedItems, setFeedItemsStatus })) as { changed: number; note: string };
    expect(result.changed).toBe(MARK_CAP + 3);
    expect(rows.filter(row => row.status === 'unseen')).toHaveLength(0);
    expect(listFeedItems).toHaveBeenCalledTimes(2);
    expect(result.note).not.toMatch(/没改完/);
  });

  it('mark 名字有一个不命中：整批不改，给候选', async () => {
    const { listFeedItems, setFeedItemsStatus } = store(pool);
    await expect(checkFeeds({ action: 'mark', status: 'seen', categories: ['AI科技', '播客 周刊 汇总'] }, ranged({ listFeedItems, setFeedItemsStatus })))
      .rejects.toThrow(/分类/);
    await expect(checkFeeds({ action: 'mark', status: 'seen', feeds: ['latent', 'Latent Spice 周刊'] }, ranged({ listFeedItems, setFeedItemsStatus })))
      .rejects.toThrow(/相近的有：Latent Space/);
    expect(setFeedItemsStatus).not.toHaveBeenCalled();
  });

  it('unfollow 按分类：没带 confirm 只给影响面，带了才逐个取消（自己导入的也直接取消）', async () => {
    const unfollowFeed = vi.fn();
    const counting = { unfollowFeed, countFeedItems: async (id: string) => ({ total: id === 'f1' ? 10 : 4, saved: 1 }) };
    const preview = await manageFeeds({ action: 'unfollow', categories: ['AI科技', '未分类'] }, ranged(counting)) as {
      needs_confirm: boolean; feeds: string[]; feed_count: number; removed_items: number; kept_books: number; note: string;
    };
    expect(unfollowFeed).not.toHaveBeenCalled();
    expect(preview).toMatchObject({ needs_confirm: true, feeds: ['Latent Space', '我自己加的'], feed_count: 2, removed_items: 14, kept_books: 2 });
    expect(preview.note).toMatch(/本次一个都没有取消[\s\S]*confirm: true[\s\S]*delete_category/);

    const done = await manageFeeds({ action: 'unfollow', categories: ['AI科技', '未分类'], confirm: true }, ranged(counting)) as {
      results: Array<{ feed: string; status: string }>; summary: string;
    };
    expect(unfollowFeed.mock.calls.map(call => call[0])).toEqual(['f1', 'f2']);
    expect(done.results.map(row => row.status)).toEqual(['unfollowed', 'unfollowed']);
    expect(done.summary).toBe('2 个里取消了 2 个（删掉 14 条条目）；等用户确认 0 个、失败 0 个。');
  });

  it('unfollow all：预览全部源，一个都不取消', async () => {
    const unfollowFeed = vi.fn();
    const preview = await manageFeeds({ action: 'unfollow', all: true }, ranged({ unfollowFeed, countFeedItems: async () => ({ total: 2, saved: 0 }) })) as {
      needs_confirm: boolean; feed_count: number; removed_items: number;
    };
    expect(preview).toMatchObject({ needs_confirm: true, feed_count: 3, removed_items: 6 });
    expect(unfollowFeed).not.toHaveBeenCalled();
  });

  it('update all：全部源一起暂停；categories 也能指定范围', async () => {
    const updateFeeds = vi.fn();
    const result = await manageFeeds({ action: 'update', all: true, paused: true }, ranged({ updateFeeds })) as { feeds: string[] };
    expect(updateFeeds).toHaveBeenCalledWith(['f1', 'f2', 'f3'], { paused: true });
    expect(result.feeds).toEqual(['Latent Space', '我自己加的', 'SemiAnalysis']);
    await manageFeeds({ action: 'update', categories: ['投资'], interval: '1d' }, ranged({ updateFeeds }));
    expect(updateFeeds).toHaveBeenLastCalledWith(['f3'], { intervalMin: 1440 });
  });

  it('update delete_category + categories：一次删几个分类，一个不命中不影响其他', async () => {
    const deleteFeedFolder = vi.fn();
    const result = await manageFeeds({ action: 'update', categories: ['AI科技', '投资', '播客 周刊 汇总'], delete_category: true }, ranged({ deleteFeedFolder })) as {
      results: Array<{ category: string; status: string }>; summary: string;
    };
    expect(deleteFeedFolder.mock.calls.map(call => call[0])).toEqual(['d1', 'd2']);
    expect(result.results.map(row => row.status)).toEqual(['deleted', 'deleted', 'failed']);
    expect(result.summary).toBe('3 个分类里删了 2 个、失败 1 个。');
  });

  it('list followed=true 源多（>30）：按用户分类给分组概况，附分类源数', async () => {
    const many = Array.from({ length: 40 }, (_, i) => feed({
      id: `m${i}`, title: `源${i}`, url: `https://m${i}.example.com/feed`, folderId: i < 35 ? 'd1' : i < 38 ? 'd2' : undefined,
    }));
    const result = await manageFeeds({ action: 'list', followed: true }, managing({ listFeeds: async () => many })) as {
      mode: string; count: number; groups: Array<{ category: string; count: number; feeds: string[] }>;
      your_categories: string[]; category_counts: Array<{ name: string; feeds: number }>; note: string;
    };
    expect(result.mode).toBe('summary');
    expect(result.count).toBe(40);
    expect(result.groups.map(group => [group.category, group.count])).toEqual([['AI科技', 35], ['投资', 3], ['未分类', 2]]);
    expect(result.groups[0].feeds).toHaveLength(5);
    expect(result.your_categories).toEqual(['AI科技', '投资']);
    expect(result.category_counts).toEqual([{ name: 'AI科技', feeds: 35 }, { name: '投资', feeds: 3 }, { name: '未分类', feeds: 2 }]);
    expect(result.note).toContain('{"action":"list","followed":true,"category":"<分类名>"}');

    // 缩小过范围（category）但还超过 30：精简行，不带简介和管理字段
    const compact = await manageFeeds({ action: 'list', followed: true, category: 'AI科技' }, managing({ listFeeds: async () => many })) as {
      mode: string; groups: Array<{ feeds: Array<Record<string, unknown>> }>;
    };
    expect(compact.mode).toBe('compact');
    expect(compact.groups[0].feeds[0]).toEqual({ title: '源0', followed: true, category: 'AI科技' });
  });
});

describe('manage_feeds · action 本身', () => {
  it('缺 action / 写错 action → 列出四个动作与各自要传什么；用不上的参数注明忽略；mark 指到 check_feeds', async () => {
    await expect(manageFeeds({}, managing())).rejects.toThrow(/manage_feeds 缺少 action 参数（必传）[\s\S]*list[\s\S]*follow[\s\S]*unfollow[\s\S]*update/);
    const setFeedItemsStatus = vi.fn();
    await expect(manageFeeds({ action: 'mark', status: 'seen', all: true }, managing({ setFeedItemsStatus })))
      .rejects.toThrow(/挪到 check_feeds/);
    expect(setFeedItemsStatus).not.toHaveBeenCalled();
    await expect(manageFeeds({ action: 'directory' }, managing())).rejects.toThrow(/action「directory」认不出来/);
    const listed = await manageFeeds({ action: 'list', target: 'x' }, managing()) as { ignored: string };
    expect(listed.ignored).toBe('action=list 用不上这些参数，这次忽略了：target。');
  });

  it('app 没开（依赖里没有目录与关注这些能力）→ 说清要 app 在跑', async () => {
    await expect(manageFeeds({ action: 'list' }, deps())).rejects.toThrow(/由 Reading app 执行[\s\S]*打开 Reading app 后重试/);
  });
});

describe('manage_feeds · 英文界面', () => {
  const en = (patch = {}) => managing({ uiLanguage: async () => 'en', ...patch });

  it('提示、分组名、类型与报错都是英文', async () => {
    const empty = await manageFeeds({ action: 'list', query: '没有这种源' }, en()) as Listing;
    expect(empty.note).toMatch(/^No matching feeds/);
    const list = await manageFeeds({ action: 'list' }, en()) as Listing;
    expect(list.groups[2]).toMatchObject({ category: 'Self-added' });
    expect(list.groups[2].feeds[0]).toMatchObject({ type: 'RSSHub route', category: 'Uncategorized' });

    const reminder = await manageFeeds({ action: 'unfollow', feed: '我自己加的' }, en({ unfollowFeed: vi.fn() })) as { note: string };
    expect(reminder.note).toMatch(/not in the built-in directory[\s\S]*confirm: true/);

    await expect(manageFeeds({ action: 'unfollow', feed: 'Latent Spice 周刊' }, en({ unfollowFeed: vi.fn() })))
      .rejects.toThrow(/No feed named "Latent Spice 周刊"\. Similar names: Latent Space/);
    await expect(manageFeeds({}, en())).rejects.toThrow(/^manage_feeds is missing the action parameter \(required\); options: list/);
    await expect(manageFeeds({ action: 'list' }, deps({ uiLanguage: async () => 'en' }))).rejects.toThrow(/has to run in the Reading app/);
  });
});
