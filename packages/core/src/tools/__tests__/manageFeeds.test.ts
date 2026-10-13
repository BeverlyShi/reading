/**
 * manage_feeds：订阅源的四个动作（目录 / 已关注 / 关注 / 取消关注）。
 *
 * 覆盖：directory 按分类分组并标出已关注、关键词筛与零命中的下一步、list 按 origin 分家、
 * follow 的四种 target（目录名 / 站点链接 / RSS 直链 / rsshub://）与「已关注不重复添加」、
 * 站点没有 RSS 时的 rsshub 提示、unfollow 说清删了几条、保留几份已收录资料。
 */

import { describe, it, expect, vi } from 'vitest';

import { manageFeeds } from '../manageFeeds.js';
import { deps, feed } from './stubs.js';

const directory = [
  { category: 'AI', title: 'Latent Space', url: 'https://latent.space/feed', desc: 'AI 工程播客' },
  { category: 'AI', title: 'Anthropic News', url: 'https://anthropic.com/rss', desc: '官方动态' },
  { category: '投资', title: 'SemiAnalysis', url: 'https://semianalysis.com/feed', desc: '半导体与投资分析' },
];

const feeds = [
  feed({ id: 'f1', title: 'Latent Space', url: 'https://latent.space/feed', siteUrl: 'https://latent.space' }),
  feed({ id: 'f2', title: '我自己加的', url: 'rsshub://twitter/user/x', lastError: 'HTTP 503' }),
];

const managing = (patch = {}) => deps({
  listFeeds: async () => feeds,
  listFeedDirectory: async () => directory,
  ...patch,
});

describe('manage_feeds · directory', () => {
  it('不传关键词按分类分组全列，已关注的打标记', async () => {
    const result = await manageFeeds({ action: 'directory' }, managing()) as {
      count: number; categories: Array<{ category: string; feeds: Array<Record<string, unknown>> }>;
    };

    expect(result.count).toBe(3);
    expect(result.categories.map(group => group.category)).toEqual(['AI', '投资']);
    expect(result.categories[0].feeds[0]).toMatchObject({ title: 'Latent Space', followed: true });
    expect(result.categories[0].feeds[1].followed).toBeUndefined();
  });

  it('传关键词在标题与简介里筛', async () => {
    const result = await manageFeeds({ action: 'directory', query: '投资' }, managing()) as {
      count: number; categories: Array<{ category: string }>;
    };
    expect(result.count).toBe(1);
    expect(result.categories[0].category).toBe('投资');
  });

  it('零命中时给下一步：换个词，或者直接把地址交给 follow', async () => {
    const result = await manageFeeds({ action: 'directory', query: '没有这种源' }, managing()) as {
      count: number; note: string;
    };
    expect(result.count).toBe(0);
    expect(result.note).toContain('follow');
  });
});

describe('manage_feeds · list', () => {
  it('列已关注的源，带站点、类型、来源与失败原因', async () => {
    const result = await manageFeeds({ action: 'list' }, managing()) as {
      count: number; feeds: Array<Record<string, unknown>>;
    };

    expect(result.count).toBe(2);
    expect(result.feeds[0]).toMatchObject({
      feed: 'Latent Space', site: 'https://latent.space', type: 'RSS', origin: 'builtin',
    });
    expect(result.feeds[1]).toMatchObject({ type: 'RSSHub 路由', origin: 'custom', last_error: 'HTTP 503' });
  });

  it('origin=custom 只给用户自己加的那些', async () => {
    const result = await manageFeeds({ action: 'list', origin: 'custom' }, managing()) as {
      count: number; feeds: Array<Record<string, unknown>>;
    };
    expect(result.count).toBe(1);
    expect(result.feeds[0].feed).toBe('我自己加的');
  });

  it('origin 写错 → 列出接受的写法', async () => {
    await expect(manageFeeds({ action: 'list', origin: '内置' }, managing()))
      .rejects.toThrow(/builtin（来自内置目录）、custom/);
  });
});

describe('manage_feeds · follow', () => {
  const followed = { feedId: 'f9', title: 'SemiAnalysis', siteUrl: 'https://semianalysis.com', itemCount: 30 };

  it('传目录里的名字就能关注，不必要求用户给地址', async () => {
    const followFeed = vi.fn().mockResolvedValue(followed);
    const result = await manageFeeds({ action: 'follow', target: 'semianalysis' }, managing({ followFeed })) as {
      status: string; feed: string; first_fetch_items: number; note: string;
    };

    expect(followFeed).toHaveBeenCalledWith('https://semianalysis.com/feed');
    expect(result).toMatchObject({ status: 'followed', feed: 'SemiAnalysis', first_fetch_items: 30 });
    // 不说这句，模型会紧接着告诉用户「订阅成功但没有更新」
    expect(result.note).toContain('按已看处理、不算更新');
  });

  it('站点链接走发现流程', async () => {
    const discoverFeed = vi.fn().mockResolvedValue({ feedUrl: 'https://eng.anthropic.com/rss.xml' });
    const followFeed = vi.fn().mockResolvedValue({ ...followed, title: 'Anthropic Engineering' });
    await manageFeeds(
      { action: 'follow', target: 'https://eng.anthropic.com' },
      managing({ discoverFeed, followFeed }),
    );

    expect(discoverFeed).toHaveBeenCalledWith('https://eng.anthropic.com');
    expect(followFeed).toHaveBeenCalledWith('https://eng.anthropic.com/rss.xml');
  });

  it('rsshub:// 路由直接用，不走发现', async () => {
    const discoverFeed = vi.fn();
    const followFeed = vi.fn().mockResolvedValue({ ...followed, title: '某个路由' });
    await manageFeeds(
      { action: 'follow', target: 'rsshub://twitter/user/y' },
      managing({ discoverFeed, followFeed }),
    );

    expect(discoverFeed).not.toHaveBeenCalled();
    expect(followFeed).toHaveBeenCalledWith('rsshub://twitter/user/y');
  });

  it('已关注过 → 直接说已关注，不重复添加', async () => {
    const followFeed = vi.fn();
    const result = await manageFeeds({ action: 'follow', target: 'latent space' }, managing({ followFeed })) as {
      status: string; note: string;
    };

    expect(followFeed).not.toHaveBeenCalled();
    expect(result.status).toBe('exists');
    expect(result.note).toContain('已关注，叫「Latent Space」');
  });

  it('站点打得开但没有 RSS → 建议试 rsshub:// 路由', async () => {
    const followFeed = vi.fn();
    await expect(manageFeeds(
      { action: 'follow', target: 'https://example.com' },
      managing({ discoverFeed: async () => null, followFeed }),
    )).rejects.toThrow(/没有公开 RSS[\s\S]*rsshub:\/\//);
    expect(followFeed).not.toHaveBeenCalled();
  });

  it('目录与已关注里都没有这个名字 → 给相近的，并提示可以直接给地址', async () => {
    await expect(manageFeeds({ action: 'follow', target: 'SemiAnalyst' }, managing({ followFeed: vi.fn() })))
      .rejects.toThrow(/相近的有：SemiAnalysis[\s\S]*直接把地址传给 target/);
  });

  it('缺 target → 报缺参数，不写库', async () => {
    const followFeed = vi.fn();
    await expect(manageFeeds({ action: 'follow' }, managing({ followFeed })))
      .rejects.toThrow('缺少 target 参数');
    expect(followFeed).not.toHaveBeenCalled();
  });
});

describe('manage_feeds · unfollow', () => {
  it('删源连带删条目，返回保留了几份已收录资料', async () => {
    const unfollowFeed = vi.fn();
    const result = await manageFeeds({ action: 'unfollow', feed: 'latent' }, managing({
      unfollowFeed,
      countFeedItems: async () => ({ total: 42, saved: 3 }),
    })) as { feed: string; removed_items: number; kept_books: number; note: string };

    expect(unfollowFeed).toHaveBeenCalledWith('f1');
    expect(result).toMatchObject({ feed: 'Latent Space', removed_items: 42, kept_books: 3 });
    expect(result.note).toContain('保留');
  });

  it('名字不命中 → 给候选，不删任何东西', async () => {
    const unfollowFeed = vi.fn();
    await expect(manageFeeds({ action: 'unfollow', feed: 'Latent Spice 周刊' }, managing({ unfollowFeed })))
      .rejects.toThrow(/相近的有：Latent Space/);
    expect(unfollowFeed).not.toHaveBeenCalled();
  });
});

describe('manage_feeds · action 本身', () => {
  it('缺 action / 写错 action → 列出四个可用动作', async () => {
    await expect(manageFeeds({}, managing())).rejects.toThrow(/缺少 action[\s\S]*directory \/ list \/ follow \/ unfollow/);
    await expect(manageFeeds({ action: 'delete' }, managing()))
      .rejects.toThrow(/directory \/ list \/ follow \/ unfollow/);
  });

  it('app 没开（依赖里没有目录与关注这些能力）→ 说清要 app 在跑', async () => {
    await expect(manageFeeds({ action: 'directory' }, deps()))
      .rejects.toThrow(/由 Reading app 执行[\s\S]*打开 Reading app 后重试/);
  });
});

describe('manage_feeds · 英文界面', () => {
  const en = (patch = {}) => managing({ uiLanguage: async () => 'en', ...patch });

  it('提示、类型与报错都是英文', async () => {
    const empty = await manageFeeds({ action: 'directory', query: '没有这种源' }, en()) as { note: string };
    expect(empty.note).toMatch(/^No matching feeds in the directory/);

    const list = await manageFeeds({ action: 'list' }, en()) as { feeds: Array<Record<string, unknown>>; note: string };
    expect(list.feeds[1].type).toBe('RSSHub route');
    expect(list.note).toMatch(/use check_feeds/);

    const unfollowed = await manageFeeds({ action: 'unfollow', feed: 'latent' }, en({
      unfollowFeed: vi.fn(),
      countFeedItems: async () => ({ total: 42, saved: 3 }),
    })) as { note: string };
    expect(unfollowed.note).toBe('Unfollowed "Latent Space" and deleted its 42 items; the 3 sources already saved into topics were kept untouched.');

    await expect(manageFeeds({ action: 'unfollow', feed: 'Latent Spice 周刊' }, en({ unfollowFeed: vi.fn() })))
      .rejects.toThrow(/No feed named "Latent Spice 周刊"\. Similar names: Latent Space/);
    await expect(manageFeeds({}, en())).rejects.toThrow(/^Missing the action parameter\. Available: directory \/ list/);
    await expect(manageFeeds({ action: 'directory' }, deps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/has to run in the Reading app/);
  });
});
