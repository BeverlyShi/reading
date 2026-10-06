/**
 * tools/manageFeeds.ts — manage_feeds 的工具语义层：订阅的**源**。
 *
 * 四个动作显式传 action，不靠参数组合隐式判断：directory（内置精选目录）、list（已关注的源）、
 * follow（关注）、unfollow（取消关注）。订阅里有什么更新、某一篇讲了什么在 check_feeds。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 转发）：发现订阅地址、首次拉取、内置目录都只有
 * app 有。四个动作因此一律要求那几个 `?:` 依赖在场，缺了就是接线出错，如实报出来。
 *
 * 纯函数，取数与写入一律走 deps。
 */

import { asString, isoTime, requiredArg } from './args.js';
import { matchByName, unmatchedMessage } from './fuzzy.js';
import {
  McpToolError,
  type McpDirectoryFeed,
  type McpFeed,
  type McpToolDeps,
} from './types.js';

const ACTIONS = ['directory', 'list', 'follow', 'unfollow'];

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string): T {
  if (!capability) {
    throw new McpToolError(
      `manage_feeds 的 ${action} 要由 Reading app 执行（发现订阅地址、拉取与内置目录都在 app 内）。`
      + '请让用户打开 Reading app 后重试。',
    );
  }
  return capability;
}

const sameUrl = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const isRssHub = (text: string) => /^rsshub:\/\//i.test(text.trim());
const isLink = (text: string) => /^https?:\/\//i.test(text.trim());

/** 来源类型：库里存的地址形态决定它，rsshub:// 是路由不是网址 */
function feedKind(feed: McpFeed): string {
  return isRssHub(feed.url) ? 'RSSHub 路由' : 'RSS';
}

// ── directory：内置精选目录 ────────────────────────────────────────────────

function directoryHit(entry: McpDirectoryFeed, needle: string): boolean {
  const text = `${entry.title} ${entry.desc} ${entry.url}`.toLowerCase();
  return text.includes(needle);
}

async function browseDirectory(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const load = requireApp(deps.listFeedDirectory, 'directory');
  const [entries, feeds] = await Promise.all([load(), deps.listFeeds()]);
  const followed = new Set(feeds.map(feed => feed.url.trim().toLowerCase()));

  const query = asString(args.query).trim();
  const needle = query.toLowerCase();
  const picked = needle ? entries.filter(entry => directoryHit(entry, needle)) : entries;

  const categories = new Map<string, Array<Record<string, unknown>>>();
  for (const entry of picked) {
    const rows = categories.get(entry.category) ?? [];
    rows.push({
      title: entry.title,
      desc: entry.desc,
      ...(followed.has(entry.url.trim().toLowerCase()) ? { followed: true } : {}),
    });
    categories.set(entry.category, rows);
  }

  return {
    ...(query ? { query } : {}),
    count: picked.length,
    categories: [...categories].map(([category, rows]) => ({ category, feeds: rows })),
    note: picked.length === 0
      ? '目录里没有匹配的源。换个说法再搜一次，或者直接把站点链接 / RSS 地址交给 follow。'
      : '要关注其中某个源，把它的名字原样传给 follow 的 target；标了 followed 的已经关注过了。',
  };
}

// ── list：已关注的源 ───────────────────────────────────────────────────────

async function listFollowed(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const load = requireApp(deps.listFeedDirectory, 'list');
  const [entries, feeds] = await Promise.all([load(), deps.listFeeds()]);
  const builtinUrls = new Set(entries.map(entry => entry.url.trim().toLowerCase()));
  const originOf = (feed: McpFeed) =>
    (builtinUrls.has(feed.url.trim().toLowerCase()) ? 'builtin' : 'custom');

  const origin = asString(args.origin).trim().toLowerCase();
  if (origin && origin !== 'builtin' && origin !== 'custom') {
    throw new McpToolError(
      `origin「${origin}」认不出来。接受的写法：builtin（来自内置目录）、custom（用户自己加的）；不传给全部。`,
    );
  }
  const picked = origin ? feeds.filter(feed => originOf(feed) === origin) : feeds;

  return {
    ...(origin ? { origin } : {}),
    count: picked.length,
    feeds: picked.map(feed => ({
      feed: feed.title,
      ...(feed.siteUrl ? { site: feed.siteUrl } : {}),
      type: feedKind(feed),
      origin: originOf(feed),
      ...(feed.intervalMin ? { interval_min: feed.intervalMin } : {}),
      ...(feed.enabled === false ? { paused: true } : {}),
      ...(isoTime(feed.lastFetchedAt ?? undefined)
        ? { last_fetched_at: isoTime(feed.lastFetchedAt ?? undefined) }
        : {}),
      ...(feed.lastError ? { last_error: feed.lastError } : {}),
    })),
    note: '这些源有什么更新、某一篇讲了什么，用 check_feeds。',
  };
}

// ── follow：关注一个源 ────────────────────────────────────────────────────

/** 已关注的那句话：不重复添加，并告诉模型接下来该去哪看它的内容 */
function alreadyFollowed(feed: McpFeed): unknown {
  return {
    action: 'follow',
    status: 'exists',
    feed: feed.title,
    note: `已关注，叫「${feed.title}」，本次没有重复添加。要看它的更新用 check_feeds。`,
  };
}

/** target → 要关注的 feed 地址。目录名、站点链接、RSS 直链、rsshub:// 路由四种写法都收 */
async function resolveTarget(
  target: string,
  feeds: readonly McpFeed[],
  deps: McpToolDeps,
): Promise<string> {
  if (isRssHub(target)) return target.trim();

  if (isLink(target)) {
    const discover = requireApp(deps.discoverFeed, 'follow');
    const found = await discover(target.trim());
    if (!found) {
      throw new McpToolError(
        `打得开「${target}」但找不到订阅地址：这个站点没有公开 RSS。`
        + '可以让用户试试 rsshub:// 路由，或者直接给一个 RSS 直链。',
      );
    }
    return found.feedUrl;
  }

  // 不是地址就是个名字：先在内置目录里找，再看是不是已关注过的源
  const load = requireApp(deps.listFeedDirectory, 'follow');
  const entries = await load();
  const inDirectory = matchByName(target, entries, entry => entry.title);
  if (inDirectory.hit) return inDirectory.hit.url;

  const followed = matchByName(target, feeds, feed => feed.title);
  if (followed.hit) return followed.hit.url;

  const message = inDirectory.candidates.length > 0
    ? unmatchedMessage('源', target, inDirectory, entry => entry.title)
    : unmatchedMessage('源', target, followed, feed => feed.title);
  throw new McpToolError(
    `${message}。如果用户手上有站点链接或 RSS 地址，直接把地址传给 target。`,
  );
}

async function follow(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const target = requiredArg(args, 'target', 'target');
  const add = requireApp(deps.followFeed, 'follow');
  const feeds = await deps.listFeeds();

  const url = await resolveTarget(target, feeds, deps);
  const existing = feeds.find(feed => sameUrl(feed.url, url));
  if (existing) return alreadyFollowed(existing);

  const result = await add(url);
  return {
    action: 'follow',
    status: 'followed',
    feed: result.title,
    ...(result.siteUrl ? { site: result.siteUrl } : {}),
    first_fetch_items: result.itemCount,
    note: `已关注「${result.title}」，首次拉到 ${result.itemCount} 条历史文章。`
      + '**首次拉到的按已看处理、不算更新**——别接着说「订阅成功但没有更新」，'
      + '想看这些内容就用 check_feeds 传 feed 列清单。',
  };
}

// ── unfollow：取消关注 ────────────────────────────────────────────────────

async function unfollow(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const name = requiredArg(args, 'feed', 'feed');
  const remove = requireApp(deps.unfollowFeed, 'unfollow');
  const feeds = await deps.listFeeds();

  const match = matchByName(name, feeds, feed => feed.title);
  const hit = match.hit;
  if (!hit) throw new McpToolError(unmatchedMessage('源', name, match, feed => feed.title));

  const counted = await deps.countFeedItems(hit.id);
  await remove(hit.id);
  return {
    action: 'unfollow',
    status: 'unfollowed',
    feed: hit.title,
    removed_items: counted.total,
    kept_books: counted.saved,
    note: `已取消关注「${hit.title}」，连带删掉它的 ${counted.total} 条条目；`
      + `已经收录进主题的 ${counted.saved} 份资料保留，没有动。`,
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

export async function manageFeeds(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const action = asString(args.action).trim().toLowerCase();
  switch (action) {
    case 'directory': return browseDirectory(args, deps);
    case 'list': return listFollowed(args, deps);
    case 'follow': return follow(args, deps);
    case 'unfollow': return unfollow(args, deps);
    default:
      throw new McpToolError(
        action
          ? `action「${action}」认不出来，可用的是：${ACTIONS.join(' / ')}。`
          : `缺少 action 参数，可用的是：${ACTIONS.join(' / ')}。`,
      );
  }
}
