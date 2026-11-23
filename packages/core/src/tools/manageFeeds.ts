/**
 * tools/manageFeeds.ts — manage_feeds 的工具语义层：订阅的**源**。
 *
 * 四个动作显式传 action（工具面 V3 批 4）：list（内置目录 + 自己导入的源，已关注的带管理信息）、
 * follow（关注，可一次几个、直接放进分类）、unfollow（取消关注，可一次几个或按分类 / 全部；按范围与自己导入的源先提醒、带 confirm 才删）、
 * update（源的设置与分类的增改删）。订阅里有什么更新、某一篇讲了什么在 check_feeds。
 * 批量标已看 / 删除（mark）在 Agent 系统重构第 1 批挪进了 check_feeds，实现仍在本文件（markFeedItems），由 check_feeds 调。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 转发）：发现订阅地址、首次拉取、内置目录、改设置都只有
 * app 有（走 inboxStore，界面跟着变）。动作因此一律要求那几个 `?:` 依赖在场，缺了就是接线出错，如实报出来。
 *
 * 纯函数，取数与写入一律走 deps。
 */

import {
  asString, asStringArray, boolArg, ignoredArgsText, isoTime, missingArgError, readActionArg, unusedArgs,
  withIgnored, type ReadAction,
} from './args.js';
import { parseTerms } from './browseTopics.js';
import { UNCATEGORIZED, feedItemShortId, feedUnmatchedText, isUncategorized, parsePeriod } from './checkFeeds.js';
import { matchByName } from './fuzzy.js';
import { pick } from './lang.js';
import { listTier } from './truncate.js';
import {
  McpToolError,
  type McpDirectoryFeed,
  type McpFeed,
  type McpFeedFolder,
  type McpFeedItem,
  type McpFeedItemStatus,
  type McpFeedPatch,
  type McpToolDeps,
  type McpUiLanguage,
} from './types.js';

/** mark 按源 / 分类批量改时每轮最多取多少条（改过的不再满足状态条件，下一轮自然取到剩下的） */
export const MARK_CAP = 2000;

/** mark 最多取几轮：触顶就如实说还有没改完的 */
const MARK_ROUNDS = 25;

/** list 的分档线：≤full 平铺详情，再多给精简行（缩小过范围时）或分组概况 */
const LIST_TIERS = { full: 30, compact: 100 };
const COMPACT_CAP = LIST_TIERS.compact;

/** 分组概况里每组带几个源名 */
const SUMMARY_SAMPLE = 5;

/** 批量结果超过这么多行时只列前这些行和失败行 */
const RESULT_ROWS = 30;

/** update 的拉取频率 → 分钟 */
const INTERVALS: Record<string, number> = { '15m': 15, '1h': 60, '6h': 360, '1d': 1440 };

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string, lang: McpUiLanguage, tool = 'manage_feeds'): T {
  if (!capability) {
    throw new McpToolError(pick(lang, {
      zh: `${tool} 的 ${action} 要由 Reading app 执行（发现订阅地址、拉取、内置目录与订阅设置都在 app 内）。`
        + '请让用户打开 Reading app 后重试。',
      en: `${tool} ${action} has to run in the Reading app (feed discovery, fetching, the curated directory `
        + 'and feed settings all live in the app). Ask the user to open the Reading app and try again.',
    }));
  }
  return capability;
}

const urlKey = (url: string) => url.trim().toLowerCase();

const isRssHub = (text: string) => /^rsshub:\/\//i.test(text.trim());
const isLink = (text: string) => /^https?:\/\//i.test(text.trim());

/** X 账号订阅存的是账号页（x.com/<handle>，可带 ?reposts=1），app 拉取时走 fxtwitter；与 app 侧 platformFeeds 同一口径 */
const isXAccount = (text: string) => /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/?(?:\?|$)/i.test(text.trim());

/** 来源类型：库里存的地址形态决定它，rsshub:// 是路由不是网址 */
function feedKind(feed: McpFeed, lang: McpUiLanguage): string {
  if (isXAccount(feed.url)) return pick(lang, { zh: 'X 账号', en: 'X account' });
  return isRssHub(feed.url) ? pick(lang, { zh: 'RSSHub 路由', en: 'RSSHub route' }) : 'RSS';
}

/** 模糊匹配报错里「源」「分类」的说法 */
const feedNoun = (lang: McpUiLanguage) => pick(lang, { zh: '源', en: 'feed' });
const folderNoun = (lang: McpUiLanguage) => pick(lang, { zh: '分类', en: 'category' });

/** 「未分类」在出参里的说法 */
const uncategorizedLabel = (lang: McpUiLanguage) => pick(lang, { zh: UNCATEGORIZED, en: 'Uncategorized' });

/** 自己导入的源在 list 里那一组的名字 */
const selfAddedLabel = (lang: McpUiLanguage) => pick(lang, { zh: '自己加的', en: 'Self-added' });

// ── 名字 → 源 / 分类 ────────────────────────────────────────────────────────

function pickFeed(name: string, feeds: readonly McpFeed[], lang: McpUiLanguage): McpFeed {
  const match = matchByName(name, feeds, feed => feed.title);
  if (match.hit) return match.hit;
  throw new McpToolError(feedUnmatchedText(lang, feedNoun(lang), name, match, feed => feed.title));
}

/** 按名字认一个已有分类（模糊匹配，不命中给候选）；「未分类」返回 null */
function pickFolder(name: string, folders: readonly McpFeedFolder[], lang: McpUiLanguage): McpFeedFolder | null {
  if (isUncategorized(name)) return null;
  const match = matchByName(name, folders, folder => folder.name);
  if (match.hit) return match.hit;
  throw new McpToolError(feedUnmatchedText(lang, folderNoun(lang), name, match, folder => folder.name));
}

/**
 * follow / update 要放进的分类：「未分类」= null；名字一模一样（不分大小写）的已有分类就用它，
 * 否则新建一个——模糊匹配在这里不用，「科技」不该被悄悄放进「AI科技」。
 */
async function folderForWrite(
  name: string,
  folders: readonly McpFeedFolder[],
  deps: McpToolDeps,
  action: string,
  lang: McpUiLanguage,
): Promise<{ folder: McpFeedFolder | null; created: boolean }> {
  if (isUncategorized(name)) return { folder: null, created: false };
  const same = folders.find(folder => folder.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (same) return { folder: same, created: false };
  const create = requireApp(deps.createFeedFolder, action, lang);
  return { folder: await create(name.trim()), created: true };
}

/** 一个已关注的源是不是用户自己导入的（不在内置目录里） */
function selfAdded(feed: McpFeed, directory: readonly McpDirectoryFeed[]): boolean {
  return !directory.some(entry => urlKey(entry.url) === urlKey(feed.url));
}

/** 一个已关注的源所在的用户分类名（没分类、分类已不在都算「未分类」） */
function feedCategory(feed: McpFeed | undefined, folders: readonly McpFeedFolder[], lang: McpUiLanguage): string {
  return folders.find(folder => folder.id === feed?.folderId)?.name ?? uncategorizedLabel(lang);
}

/**
 * 范围写法认出的源：点名的源 ∪ 这些分类里的源 ∪（all → 全部已关注的源），按 id 去重、保持先后。
 * 任何一个源名 / 分类名不命中直接抛错（带候选），调用方还什么都没改。
 */
function scopeFeeds(
  feedNames: readonly string[],
  categoryNames: readonly string[],
  all: boolean,
  feeds: readonly McpFeed[],
  folders: readonly McpFeedFolder[],
  lang: McpUiLanguage,
): McpFeed[] {
  const picked = new Map<string, McpFeed>();
  for (const name of feedNames) {
    const feed = pickFeed(name, feeds, lang);
    picked.set(feed.id, feed);
  }
  for (const name of categoryNames) {
    const folder = pickFolder(name, folders, lang);
    const inFolder = folder
      ? feeds.filter(feed => feed.folderId === folder.id)
      : feeds.filter(feed => !feed.folderId || !folders.some(item => item.id === feed.folderId));
    for (const feed of inFolder) picked.set(feed.id, feed);
  }
  if (all) for (const feed of feeds) picked.set(feed.id, feed);
  return [...picked.values()];
}

/** 名单去重（大小写不同算同一个，保持先后） */
function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map(name => name.trim()).filter(name => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 批量结果太长时只列前 RESULT_ROWS 行和失败行（失败的总要让模型看到） */
function capRows<T extends { status: string }>(rows: readonly T[]): { rows: T[]; capped: boolean } {
  if (rows.length <= RESULT_ROWS) return { rows: [...rows], capped: false };
  const head = rows.slice(0, RESULT_ROWS);
  return { rows: [...head, ...rows.slice(RESULT_ROWS).filter(row => row.status === 'failed')], capped: true };
}

/** 结果被截短时 summary 后面补的那句 */
const cappedText = (total: number, lang: McpUiLanguage) => pick(lang, {
  zh: `results 只列了前 ${RESULT_ROWS} 行和失败的，一共 ${total} 行。`,
  en: ` results lists only the first ${RESULT_ROWS} rows plus failures, out of ${total}.`,
});

// ── list：目录 + 自己导入的源 ───────────────────────────────────────────────

async function listFeeds(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const load = requireApp(deps.listFeedDirectory, 'list', lang);
  const [directory, feeds, folders] = await Promise.all([load(), deps.listFeeds(), deps.listFeedFolders()]);
  const folderName = new Map(folders.map(folder => [folder.id, folder.name]));
  const followedByUrl = new Map(feeds.map(feed => [urlKey(feed.url), feed]));

  const query = asString(args.query).trim();
  // 找源是「找一类」：空格分开的几个说法命中任一个就算，命中得多的排前面（check_feeds 找「某一篇」才要求全中）
  const terms = parseTerms(query.toLowerCase());
  const followedArg = args.followed === undefined || args.followed === null || args.followed === ''
    ? null
    : boolArg(args.followed);
  const categoryName = asString(args.category).trim();
  const folder = categoryName ? pickFolder(categoryName, folders, lang) : undefined;

  /** 已关注的源的管理信息 */
  const manage = (feed: McpFeed, isSelf: boolean) => ({
    category: feed.folderId ? folderName.get(feed.folderId) ?? uncategorizedLabel(lang) : uncategorizedLabel(lang),
    ...(feed.siteUrl ? { site: feed.siteUrl } : {}),
    type: feedKind(feed, lang),
    ...(feed.intervalMin ? { interval_min: feed.intervalMin } : {}),
    ...(feed.enabled === false ? { paused: true } : {}),
    ...(isoTime(feed.lastFetchedAt ?? undefined) ? { last_fetched_at: isoTime(feed.lastFetchedAt ?? undefined) } : {}),
    ...(feed.lastError ? { last_error: feed.lastError } : {}),
    ...(isSelf ? { self_added: true } : {}),
  });
  /** 命中几个词；不该列出来返回 0（没传 query 时只要过了筛选就算 1） */
  const score = (feed: McpFeed | undefined, text: string): number => {
    if (followedArg !== null && Boolean(feed) !== followedArg) return 0;
    if (folder !== undefined && (!feed || (feed.folderId ?? null) !== (folder?.id ?? null))) return 0;
    if (terms.length === 0) return 1;
    const haystack = text.toLowerCase();
    return terms.filter(term => haystack.includes(term)).length;
  };

  const groups = new Map<string, Array<{ hits: number; row: Record<string, unknown> }>>();
  const push = (group: string, hits: number, row: Record<string, unknown>) => {
    const rows = groups.get(group) ?? [];
    rows.push({ hits, row });
    groups.set(group, rows);
  };
  for (const entry of directory) {
    const feed = followedByUrl.get(urlKey(entry.url));
    const hits = score(feed, `${entry.category} ${entry.title} ${entry.desc} ${entry.url}`);
    if (!hits) continue;
    push(entry.category, hits, {
      title: entry.title,
      desc: entry.desc,
      ...(feed ? { followed: true, ...manage(feed, false) } : {}),
    });
  }
  for (const feed of feeds.filter(item => selfAdded(item, directory))) {
    const hits = score(feed, `${feed.title} ${feed.url} ${feed.siteUrl ?? ''}`);
    if (!hits) continue;
    push(selfAddedLabel(lang), hits, { title: feed.title, followed: true, ...manage(feed, true) });
  }

  // 命中词多的源排前面、命中词多的组排前面（sort 是稳定的，同分保持目录原顺序）
  const ranked = [...groups]
    .map(([category, rows]) => ({ category, best: Math.max(...rows.map(item => item.hits)), rows: rows.sort((a, b) => b.hits - a.hits) }))
    .sort((a, b) => b.best - a.best);
  const count = ranked.reduce((sum, group) => sum + group.rows.length, 0);
  // 源多时不整份倒出：缩小过范围（query / category）给精简行，没缩小给分组概况
  const narrowed = Boolean(query) || folder !== undefined;
  const tier = listTier(count, LIST_TIERS) === 'full' ? 'full' : narrowed ? 'compact' : 'summary';
  const filter = {
    ...(query ? { query } : {}),
    ...(followedArg !== null ? { followed: followedArg } : {}),
    ...(folder !== undefined ? { category: folder?.name ?? uncategorizedLabel(lang) } : {}),
  };
  // 目录的分组名不是用户的分类：follow 放进哪个分类要从这里挑，免得照抄目录分组名新建一堆分类
  const yourCategories = folders.map(item => item.name);
  const categoryCounts = [
    ...folders.map(item => ({ name: item.name, feeds: feeds.filter(feed => feed.folderId === item.id).length })),
    { name: uncategorizedLabel(lang), feeds: feeds.filter(feed => !feed.folderId || !folderName.has(feed.folderId)).length },
  ];

  if (tier === 'summary') {
    // 只看已关注时按用户自己的分类分组更有意义；否则按目录分组
    const byUser = followedArg === true;
    const buckets = new Map<string, string[]>();
    for (const group of ranked) {
      for (const { row } of group.rows) {
        const key = byUser ? String(row.category ?? uncategorizedLabel(lang)) : group.category;
        const titles = buckets.get(key) ?? [];
        titles.push(String(row.title));
        buckets.set(key, titles);
      }
    }
    const summaryGroups = [...buckets]
      .map(([category, titles]) => ({ category, count: titles.length, feeds: titles.slice(0, SUMMARY_SAMPLE) }))
      .sort((a, b) => b.count - a.count);
    const expand = byUser
      ? '{"action":"list","followed":true,"category":"<分类名>"}'
      : '{"action":"list","query":"<分组名>"}';
    return {
      mode: 'summary',
      filter,
      count,
      groups: summaryGroups,
      your_categories: yourCategories,
      category_counts: categoryCounts,
      note: byUser
        ? pick(lang, {
          zh: `一共 ${count} 个源，太多不逐个列：下面按用户自己的分类给概况（每组前 ${SUMMARY_SAMPLE} 个源名）。`
            + `要看某一组的源，照抄 ${expand} 换上分类名。取消关注、改设置都能直接按分类传（标已看、删除用 check_feeds 的 mark），不用先列清单。`,
          en: `${count} feeds in total — too many to list one by one, so here is an overview by the user's own categories `
            + `(first ${SUMMARY_SAMPLE} feed names per group). To see one group, copy ${expand.replace('<分类名>', '<category name>')} `
            + 'with the category name. Unfollowing and changing settings take categories directly (marking seen and deleting is check_feeds mark) — no need to list first.',
        })
        : pick(lang, {
          zh: `一共 ${count} 个源，太多不逐个列：下面按目录分组给概况（每组前 ${SUMMARY_SAMPLE} 个源名）。`
            + `要看某一组的源，照抄 ${expand} 换上分组名；分组名是目录分组，不是用户的分类，用户的分类看 your_categories。`,
          en: `${count} feeds in total — too many to list one by one, so here is an overview by directory group `
            + `(first ${SUMMARY_SAMPLE} feed names per group). To see one group, copy ${expand.replace('<分组名>', '<group name>')} `
            + 'with the group name. Group names are directory groups, not the user\'s categories; those are in your_categories.',
        }),
    };
  }

  let shown = ranked.map(group => ({ category: group.category, feeds: group.rows.map(item => item.row) }));
  let truncatedNote = '';
  if (tier === 'compact') {
    // 精简行：只留名字、是否关注、用户分类
    let room = COMPACT_CAP;
    shown = shown
      .map(group => {
        const rows = group.feeds.slice(0, Math.max(room, 0)).map(row => ({
          title: row.title,
          ...(row.followed ? { followed: true, category: row.category } : {}),
        }));
        room -= rows.length;
        return { category: group.category, feeds: rows };
      })
      .filter(group => group.feeds.length > 0);
    if (count > COMPACT_CAP) {
      truncatedNote = pick(lang, {
        zh: `只列了前 ${COMPACT_CAP} 个，还有 ${count - COMPACT_CAP} 个；query 换更具体的说法，或加 followed / category 缩小范围。`,
        en: `Showing the first ${COMPACT_CAP}, ${count - COMPACT_CAP} more; use a more specific query, or add followed / category to narrow it down.`,
      });
    }
  }
  return {
    ...(tier === 'compact' ? { mode: 'compact' } : {}),
    filter,
    count,
    groups: shown,
    your_categories: yourCategories,
    category_counts: categoryCounts,
    note: count === 0
      ? pick(lang, {
        zh: '没有匹配的源。query 里可以一次放几个相关说法（空格分开，命中任一个就算），不用一个词一个词地试；'
          + '或者直接把站点链接 / RSS 地址交给 follow。',
        en: 'No matching feeds. Put several related words in one query (space-separated; any one matching counts) '
          + 'instead of trying one word at a time, or pass a site link / RSS URL straight to follow.',
      })
      : `${truncatedNote ? `${truncatedNote} ` : ''}${pick(lang, {
        zh: '要关注，把源名原样放进 follow 的 targets（几个一起关注就一次传几个）；标了 followed 的已经关注过了。'
          + '分组名是目录的分组，不是用户的分类：要放进分类，从 your_categories 里挑。这些源有什么更新用 check_feeds。',
        en: 'To follow, put the names exactly as shown into follow\'s targets (pass several at once to follow several); '
          + 'those marked followed are already followed. Group names are directory groups, not the user\'s categories: '
          + 'to file feeds into a category, pick one from your_categories. For what they have published, use check_feeds.',
      })}`,
  };
}

// ── follow：关注一个源 ────────────────────────────────────────────────────

/** 已关注的那句话：不重复添加，并告诉模型接下来该去哪看它的内容 */
function alreadyFollowed(title: string, lang: McpUiLanguage): unknown {
  return {
    action: 'follow',
    status: 'exists',
    feed: title,
    note: pick(lang, {
      zh: `已关注，叫「${title}」，本次没有重复添加。要看它的更新用 check_feeds。`,
      en: `Already followed as "${title}"; it was not added again. Use check_feeds to see its updates.`,
    }),
  };
}

/** target → 要关注的 feed 地址；站点声明了好几个订阅地址时返回候选，让用户选 */
async function resolveTarget(
  target: string,
  feeds: readonly McpFeed[],
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<{ url: string } | { candidates: Array<{ url: string; title?: string }> }> {
  if (isRssHub(target)) return { url: target.trim() };

  if (isLink(target)) {
    const discover = requireApp(deps.discoverFeed, 'follow', lang);
    const found = await discover(target.trim());
    if (!found) {
      throw new McpToolError(pick(lang, {
        zh: `打得开「${target}」但找不到订阅地址：这个站点没有公开 RSS。`
          + '可以让用户试试 rsshub:// 路由，或者直接给一个 RSS 直链。',
        en: `"${target}" opens, but no feed address was found: the site has no public RSS. `
          + 'The user can try an rsshub:// route, or provide a direct RSS link.',
      }));
    }
    if (found.candidates && found.candidates.length > 1) return { candidates: found.candidates };
    return { url: found.feedUrl };
  }

  // 不是地址就是个名字：先在内置目录里找，再看是不是已关注过的源
  const load = requireApp(deps.listFeedDirectory, 'follow', lang);
  const entries = await load();
  const inDirectory = matchByName(target, entries, entry => entry.title);
  if (inDirectory.hit) return { url: inDirectory.hit.url };

  const followed = matchByName(target, feeds, feed => feed.title);
  if (followed.hit) return { url: followed.hit.url };

  const message = inDirectory.candidates.length > 0
    ? feedUnmatchedText(lang, feedNoun(lang), target, inDirectory, entry => entry.title)
    : feedUnmatchedText(lang, feedNoun(lang), target, followed, feed => feed.title);
  throw new McpToolError(pick(lang, {
    zh: `${message}。如果用户手上有站点链接或 RSS 地址，直接把地址放进 targets。`,
    en: `${message}. If the user has a site link or RSS URL, put that address in targets directly.`,
  }));
}

/** 一次关注几个源时同时拉几个：首次拉取要几秒，全并发会把网络和 app 一起压满 */
const FOLLOW_CONCURRENCY = 3;

/** 单数参数与复数参数合成一张名单（大小写不同算同一个，保持先后） */
function namesArg(args: Record<string, unknown>, many: string, one: string): string[] {
  const seen = new Set<string>();
  return [...asStringArray(args[many]), asString(args[one]).trim()].filter(name => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 按并发上限逐个跑，结果保持入参顺序 */
async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      results[at] = await run(items[at]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

type FollowRow =
  | { target: string; status: 'followed'; feed: string; site?: string; firstFetchItems: number }
  | { target: string; status: 'exists'; feed: string }
  | { target: string; status: 'choose'; candidates: Array<{ url: string; title?: string }> }
  | { target: string; status: 'failed'; reason: string };

/** 首次拉取那句提醒：几个一起关注时只说一遍 */
const firstFetchNote = (lang: McpUiLanguage) => pick(lang, {
  zh: '**首次拉到的按已看处理、不算更新**——别接着说「订阅成功但没有更新」，'
    + '想看这些内容就用 check_feeds（action=list）传 feed 列清单。',
  en: '**Items from the first fetch are treated as seen and do not count as updates**, so don\'t follow up with '
    + '"subscribed, but there are no updates". To see them, call check_feeds with action=list and feed to list them.',
});

async function follow(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const targets = namesArg(args, 'targets', 'target');
  if (!targets.length) {
    throw missingArgError('follow', 'targets', '{"action":"follow","targets":["https://sspai.com"]}', lang);
  }
  const add = requireApp(deps.followFeed, 'follow', lang);
  const [feeds, folders] = await Promise.all([deps.listFeeds(), deps.listFeedFolders()]);

  // 分类等真要放进去时才建（全都失败就不留一个空分类），几个源并发也只建一次
  const categoryName = asString(args.category).trim();
  // 分类不存在时先拦下：模型爱照抄目录分组名新建分类，用户点名要新分类才带 new_category: true
  if (categoryName && !isUncategorized(categoryName) && !boolArg(args.new_category)
    && !folders.some(folder => folder.name.trim().toLowerCase() === categoryName.toLowerCase())) {
    const near = matchByName(categoryName, folders, folder => folder.name);
    const close = near.hit ? [near.hit] : near.candidates;
    const existing = folders.map(folder => folder.name);
    throw new McpToolError(pick(lang, {
      zh: `用户还没有叫「${categoryName}」的分类，本次一个都没有关注。`
        + `${close.length ? `相近的有：${close.map(folder => folder.name).join('、')}。` : ''}`
        + `用户已有的分类：${existing.length ? existing.join('、') : '还没有'}。`
        + '放进已有分类就改填它的名字；用户没说放哪就去掉 category（进「未分类」）；'
        + '用户明确要建这个新分类，才带 new_category: true 再调一次。',
      en: `The user has no category named "${categoryName}"; nothing was followed. `
        + `${close.length ? `Close matches: ${close.map(folder => folder.name).join(', ')}. ` : ''}`
        + `The user's categories: ${existing.length ? existing.join(', ') : 'none yet'}. `
        + 'To use an existing one, pass its name; if the user didn\'t say where, drop category (they go to Uncategorized); '
        + 'only if the user explicitly wants this new category, call again with new_category: true.',
    }));
  }
  type Placed = { folder: McpFeedFolder | null; created: boolean };
  let placing: Promise<Placed> | null = null;
  const place = () => (placing ??= folderForWrite(categoryName, folders, deps, 'follow', lang));
  // 已关注的地址，加上这一批里已经认领的：两个名字指向同一个源时第二个算「已关注」
  const taken = new Map(feeds.map(feed => [urlKey(feed.url), feed.title]));

  const followOne = async (target: string): Promise<FollowRow> => {
    try {
      const resolved = await resolveTarget(target, feeds, deps, lang);
      if ('candidates' in resolved) {
        return {
          target,
          status: 'choose',
          candidates: resolved.candidates.map(item => ({ url: item.url, ...(item.title ? { title: item.title } : {}) })),
        };
      }
      const key = urlKey(resolved.url);
      const existing = taken.get(key);
      if (existing !== undefined) return { target, status: 'exists', feed: existing || target };
      taken.set(key, '');
      const placed = categoryName ? await place() : null;
      const result = await add(resolved.url, placed?.folder?.id ?? null);
      taken.set(key, result.title);
      return {
        target,
        status: 'followed',
        feed: result.title,
        ...(result.siteUrl ? { site: result.siteUrl } : {}),
        firstFetchItems: result.itemCount,
      };
    } catch (e) {
      // 只关注一个时照旧抛给模型；几个一起时记成这一个失败，不拖累其他的
      if (targets.length === 1) throw e;
      return { target, status: 'failed', reason: e instanceof Error ? e.message : String(e) };
    }
  };

  const rows = await mapLimit(targets, FOLLOW_CONCURRENCY, followOne);
  // placing 只在闭包里赋值，TS 收窄不到，这里显式标回类型
  const placed = await (placing as Promise<Placed> | null);
  const where = placed?.folder
    ? pick(lang, {
      zh: `，放进了分类「${placed.folder.name}」${placed.created ? '（新建的）' : ''}`,
      en: `, in category "${placed.folder.name}"${placed.created ? ' (newly created)' : ''}`,
    })
    : '';

  if (targets.length === 1) {
    const row = rows[0];
    if (row.status === 'choose') {
      return {
        action: 'follow',
        status: 'choose',
        candidates: row.candidates,
        note: pick(lang, {
          zh: '这个网站有好几个订阅地址，本次没有关注。把候选念给用户选一个，再把选中的地址传给 targets。',
          en: 'This site has several feed addresses, so nothing was followed. Read the candidates to the user, then pass the chosen address in targets.',
        }),
      };
    }
    if (row.status === 'exists') return alreadyFollowed(row.feed, lang);
    if (row.status === 'followed') {
      return {
        action: 'follow',
        status: 'followed',
        feed: row.feed,
        ...(row.site ? { site: row.site } : {}),
        ...(placed?.folder ? { category: placed.folder.name } : {}),
        first_fetch_items: row.firstFetchItems,
        note: pick(lang, {
          zh: `已关注「${row.feed}」${where}，首次拉到 ${row.firstFetchItems} 条历史文章。`,
          en: `Now following "${row.feed}"${where}; the first fetch pulled ${row.firstFetchItems} past articles. `,
        }) + firstFetchNote(lang),
      };
    }
  }

  const tally = (status: FollowRow['status']) => rows.filter(row => row.status === status).length;
  const followed = tally('followed');
  const hints: string[] = [];
  if (tally('choose')) {
    hints.push(pick(lang, {
      zh: '标 choose 的网站有好几个订阅地址、没有关注：把候选念给用户选，再把选中的地址放进 targets。',
      en: 'Rows marked choose have several feed addresses and were not followed: read the candidates to the user, then put the chosen address in targets.',
    }));
  }
  if (tally('failed')) {
    hints.push(pick(lang, {
      zh: '标 failed 的照 reason 处理，别的不用重做。',
      en: 'Handle rows marked failed according to their reason; the others need no retry.',
    }));
  }
  if (followed) hints.push(firstFetchNote(lang));
  return {
    action: 'follow',
    ...(placed?.folder ? { category: placed.folder.name, ...(placed.created ? { category_created: true } : {}) } : {}),
    results: rows.map(row => {
      if (row.status === 'followed') {
        return { target: row.target, status: row.status, feed: row.feed, ...(row.site ? { site: row.site } : {}), first_fetch_items: row.firstFetchItems };
      }
      return row;
    }),
    summary: pick(lang, {
      zh: `${targets.length} 个里新关注 ${followed} 个${where}；已关注过 ${tally('exists')} 个、要选地址 ${tally('choose')} 个、失败 ${tally('failed')} 个。`,
      en: `Of ${targets.length}: ${followed} newly followed${where}; ${tally('exists')} already followed, `
        + `${tally('choose')} need an address chosen, ${tally('failed')} failed.`,
    }),
    note: hints.join(' '),
  };
}

// ── unfollow：取消关注 ────────────────────────────────────────────────────

/** 自己导入的源那句提醒（一个 / 几个共用） */
const selfAddedReminder = (titles: string[], lang: McpUiLanguage) => pick(lang, {
  zh: `${titles.map(title => `「${title}」`).join('、')}是用户自己导入的源，内置目录里没有${titles.length > 1 ? '它们' : '它'}：取消后想恢复，只能重新贴一次链接。`
    + '这几个本次没有取消。把这句提醒告诉用户，用户确认要取消，再把它们带 confirm: true 调一次。',
  en: `${titles.map(title => `"${title}"`).join(', ')} ${titles.length > 1 ? 'are feeds' : 'is a feed'} the user imported themselves `
    + 'and not in the built-in directory: once unfollowed, getting it back means pasting the link again. These were not '
    + 'unfollowed this time. Pass this reminder on to the user; if they confirm, call again for them with confirm: true.',
});

type UnfollowRow =
  | { feed: string; status: 'unfollowed'; removed_items: number; kept_books: number }
  | { feed: string; status: 'needs_confirm'; self_added: true }
  | { feed: string; status: 'failed'; reason: string };

async function unfollow(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const names = namesArg(args, 'feeds', 'feed');
  const categoryNames = namesArg(args, 'categories', 'category');
  const all = boolArg(args.all);
  const ranged = categoryNames.length > 0 || all;
  if (!names.length && !ranged) {
    throw missingArgError(
      'unfollow', pick(lang, { zh: 'feeds（或 categories / all）', en: 'feeds (or categories / all)' }),
      '{"action":"unfollow","feeds":["少数派"]}', lang,
    );
  }
  const remove = requireApp(deps.unfollowFeed, 'unfollow', lang);
  const load = requireApp(deps.listFeedDirectory, 'unfollow', lang);
  const [feeds, directory] = await Promise.all([deps.listFeeds(), load()]);
  const confirm = boolArg(args.confirm);

  /** 取消一个：先数清会删几条、保留几份，再删 */
  const removeOne = async (hit: McpFeed): Promise<UnfollowRow> => {
    const counted = await deps.countFeedItems(hit.id);
    await remove(hit.id);
    return { feed: hit.title, status: 'unfollowed', removed_items: counted.total, kept_books: counted.saved };
  };

  // 按分类 / 全部取消：影响面大，没带 confirm 先只给预览，一个都不取消
  if (ranged) {
    const folders = await deps.listFeedFolders();
    const targets = scopeFeeds(names, categoryNames, all, feeds, folders, lang);
    if (!targets.length) {
      return {
        action: 'unfollow',
        feeds: [],
        feed_count: 0,
        note: pick(lang, {
          zh: '这个范围里没有已关注的源，没有可取消的。',
          en: 'There are no followed feeds in this scope; nothing to unfollow.',
        }),
      };
    }
    if (!confirm) {
      const counts = await Promise.all(targets.map(feed => deps.countFeedItems(feed.id)));
      const removedItems = counts.reduce((sum, item) => sum + item.total, 0);
      const keptBooks = counts.reduce((sum, item) => sum + item.saved, 0);
      const titles = targets.map(feed => feed.title);
      const more = titles.length - RESULT_ROWS;
      return {
        action: 'unfollow',
        needs_confirm: true,
        feeds: titles.slice(0, RESULT_ROWS),
        feed_count: titles.length,
        removed_items: removedItems,
        kept_books: keptBooks,
        note: pick(lang, {
          zh: `这会取消关注 ${titles.length} 个源${more > 0 ? `（feeds 只列了前 ${RESULT_ROWS} 个，还有 ${more} 个）` : ''}，`
            + `连带删掉 ${removedItems} 条条目；已经收录进主题的 ${keptBooks} 份资料保留。本次一个都没有取消。`
            + '把影响面告诉用户，用户确认后原样带 confirm: true 再调一次。分类本身不会删，要删分类用 category 动作带 delete_category。',
          en: `This would unfollow ${titles.length} feed(s)${more > 0 ? ` (feeds lists the first ${RESULT_ROWS}; ${more} more)` : ''} `
            + `and delete their ${removedItems} items; the ${keptBooks} sources already saved into topics would be kept. Nothing was unfollowed this time. `
            + 'Tell the user the impact; once they confirm, call again with the same arguments plus confirm: true. '
            + 'Categories themselves are not deleted; to delete a category use the category action with delete_category.',
        }),
      };
    }
    const rows: UnfollowRow[] = [];
    for (const hit of targets) rows.push(await removeOne(hit));
    return unfollowResults(rows, targets.length, lang);
  }

  const done = new Set<string>();
  const rows: UnfollowRow[] = [];
  for (const name of names) {
    let hit: McpFeed;
    try {
      hit = pickFeed(name, feeds, lang);
    } catch (e) {
      // 只取消一个时照旧抛给模型（带候选）；几个一起时记成这一个失败，不拖累其他的
      if (names.length === 1) throw e;
      rows.push({ feed: name, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (done.has(hit.id)) continue;
    done.add(hit.id);
    // 自己导入的源目录里没有：第一次只提醒、不删，用户确认后带 confirm: true 再来
    if (selfAdded(hit, directory) && !confirm) {
      rows.push({ feed: hit.title, status: 'needs_confirm', self_added: true });
      continue;
    }
    rows.push(await removeOne(hit));
  }

  if (names.length === 1) {
    const row = rows[0];
    if (row.status === 'needs_confirm') {
      return { action: 'unfollow', ...row, note: selfAddedReminder([row.feed], lang) };
    }
    if (row.status === 'unfollowed') {
      return {
        action: 'unfollow',
        ...row,
        note: pick(lang, {
          zh: `已取消关注「${row.feed}」，连带删掉它的 ${row.removed_items} 条条目；`
            + `已经收录进主题的 ${row.kept_books} 份资料保留，没有动。`,
          en: `Unfollowed "${row.feed}" and deleted its ${row.removed_items} items; `
            + `the ${row.kept_books} sources already saved into topics were kept untouched.`,
        }),
      };
    }
  }
  return unfollowResults(rows, names.length, lang);
}

/** 取消几个时的逐个结果与合计 */
function unfollowResults(rows: UnfollowRow[], total: number, lang: McpUiLanguage): unknown {
  const removed = rows.filter((row): row is Extract<UnfollowRow, { status: 'unfollowed' }> => row.status === 'unfollowed');
  const pending = rows.filter(row => row.status === 'needs_confirm').map(row => row.feed);
  const failed = rows.filter(row => row.status === 'failed').length;
  const hints: string[] = [];
  if (removed.length) {
    hints.push(pick(lang, {
      zh: `取消的源连带删掉了它们的条目，已经收录进主题的资料保留没动。`,
      en: 'Unfollowed feeds had their items deleted; sources already saved into topics were kept untouched.',
    }));
  }
  if (pending.length) hints.push(selfAddedReminder(pending, lang));
  if (failed) {
    hints.push(pick(lang, {
      zh: '标 failed 的没找到，reason 里有相近的名字，照着问用户。',
      en: 'Rows marked failed were not found; their reason lists close names — ask the user.',
    }));
  }
  const shown = capRows(rows);
  return {
    action: 'unfollow',
    results: shown.rows,
    summary: pick(lang, {
      zh: `${total} 个里取消了 ${removed.length} 个（删掉 ${removed.reduce((sum, row) => sum + row.removed_items, 0)} 条条目）；`
        + `等用户确认 ${pending.length} 个、失败 ${failed} 个。`,
      en: `Of ${total}: ${removed.length} unfollowed (${removed.reduce((sum, row) => sum + row.removed_items, 0)} items deleted); `
        + `${pending.length} waiting for the user to confirm, ${failed} failed.`,
    }) + (shown.capped ? cappedText(rows.length, lang) : ''),
    note: hints.join(' '),
  };
}

// ── update：源的设置、分类本身 ─────────────────────────────────────────────

async function updateFeeds(
  scope: { names: string[]; categories: string[]; all: boolean },
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const apply = requireApp(deps.updateFeeds, 'update', lang);
  const [feeds, folders] = await Promise.all([deps.listFeeds(), deps.listFeedFolders()]);
  const targets = scopeFeeds(scope.names, scope.categories, scope.all, feeds, folders, lang);
  if (!targets.length) {
    return {
      action: 'update',
      feeds: [],
      changed: [],
      note: pick(lang, {
        zh: '这个范围里没有已关注的源，没有改任何东西。',
        en: 'There are no followed feeds in this scope; nothing was changed.',
      }),
    };
  }

  const patch: McpFeedPatch = {};
  const changed: string[] = [];
  const say = (zh: string, en: string) => changed.push(pick(lang, { zh, en }));
  if (args.paused !== undefined && args.paused !== null && args.paused !== '') {
    patch.paused = boolArg(args.paused);
    say(patch.paused ? '暂停拉取' : '恢复拉取', patch.paused ? 'paused fetching' : 'resumed fetching');
  }
  const interval = asString(args.interval).trim().toLowerCase();
  if (interval) {
    if (!(interval in INTERVALS)) {
      throw new McpToolError(pick(lang, {
        zh: `interval「${interval}」认不出来，可选：15m / 1h / 6h / 1d。`,
        en: `Unrecognized interval "${interval}". Options: 15m / 1h / 6h / 1d.`,
      }));
    }
    patch.intervalMin = INTERVALS[interval];
    say(`拉取频率改成 ${interval}`, `fetch interval set to ${interval}`);
  }
  const title = asString(args.title).trim();
  if (title) {
    if (targets.length !== 1) {
      throw new McpToolError(pick(lang, {
        zh: '改显示名称一次只能改一个源：feeds 里只放那一个，不要配 categories / all。本次没有改任何东西。',
        en: 'A display name can only be changed for one feed at a time: put just that one in feeds, without categories / all. Nothing was changed.',
      }));
    }
    patch.title = title;
    say(`显示名称改成「${title}」`, `display name set to "${title}"`);
  }
  const categoryName = asString(args.category).trim();
  if (categoryName) {
    const placed = await folderForWrite(categoryName, folders, deps, 'update', lang);
    patch.folderId = placed.folder?.id ?? null;
    if (placed.folder) {
      say(
        `放进分类「${placed.folder.name}」${placed.created ? '（新建的）' : ''}`,
        `moved into category "${placed.folder.name}"${placed.created ? ' (newly created)' : ''}`,
      );
    } else {
      say('移出分类（未分类）', 'taken out of its category (uncategorized)');
    }
  }
  if (changed.length === 0) {
    throw new McpToolError(pick(lang, {
      zh: 'update 指定了要改的源但没说改什么：paused / interval / category / title 至少传一个。',
      en: 'update names feeds to change but not what to change: pass at least one of paused / interval / category / title.',
    }));
  }

  await apply(targets.map(feed => feed.id), patch);
  return {
    action: 'update',
    feeds: targets.slice(0, RESULT_ROWS).map(feed => feed.title),
    ...(targets.length > RESULT_ROWS ? { feed_count: targets.length } : {}),
    changed,
    note: pick(lang, {
      zh: `已改 ${targets.length} 个源：${changed.join('、')}。已有的文章没有动。`
        + (targets.length > RESULT_ROWS ? `feeds 只列了前 ${RESULT_ROWS} 个。` : ''),
      en: `Updated ${targets.length} feed(s): ${changed.join('; ')}. Existing articles were left untouched.`
        + (targets.length > RESULT_ROWS ? ` feeds lists only the first ${RESULT_ROWS}.` : ''),
    }),
  };
}

async function updateFolder(
  name: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const folders = await deps.listFeedFolders();
  if (isUncategorized(name)) {
    throw new McpToolError(pick(lang, {
      zh: '「未分类」不是一个真的分类，不能改名、删除或新建。',
      en: '"Uncategorized" is not a real category; it cannot be renamed, deleted or created.',
    }));
  }

  if (boolArg(args.delete_category)) {
    const folder = pickFolder(name, folders, lang)!;
    await requireApp(deps.deleteFeedFolder, 'update', lang)(folder.id);
    return {
      action: 'update',
      category: folder.name,
      status: 'deleted',
      note: pick(lang, {
        zh: `已删除分类「${folder.name}」。只删了分组，里面的源都变成未分类，仍然关注着。`,
        en: `Deleted category "${folder.name}". Only the grouping was removed; its feeds are now uncategorized and still followed.`,
      }),
    };
  }

  const newName = asString(args.new_name).trim();
  if (newName) {
    const folder = pickFolder(name, folders, lang)!;
    const taken = folders.find(item => item.id !== folder.id && item.name.trim().toLowerCase() === newName.toLowerCase());
    if (taken) {
      throw new McpToolError(pick(lang, {
        zh: `已经有一个叫「${taken.name}」的分类了，换个名字。本次没有改。`,
        en: `A category named "${taken.name}" already exists; choose another name. Nothing was changed.`,
      }));
    }
    await requireApp(deps.renameFeedFolder, 'update', lang)(folder.id, newName);
    return {
      action: 'update',
      category: newName,
      status: 'renamed',
      note: pick(lang, {
        zh: `分类「${folder.name}」已改名为「${newName}」。`,
        en: `Category "${folder.name}" was renamed to "${newName}".`,
      }),
    };
  }

  const same = folders.find(folder => folder.name.trim().toLowerCase() === name.toLowerCase());
  if (same) {
    return {
      action: 'update',
      category: same.name,
      status: 'exists',
      note: pick(lang, {
        zh: `已经有分类「${same.name}」了，没有重复新建。要改名带 new_name，要删带 delete_category: true。`,
        en: `Category "${same.name}" already exists; nothing was created. To rename it pass new_name; to delete it pass delete_category: true.`,
      }),
    };
  }
  const created = await requireApp(deps.createFeedFolder, 'update', lang)(name);
  return {
    action: 'update',
    category: created.name,
    status: 'created',
    note: pick(lang, {
      zh: `已新建分类「${created.name}」，现在还是空的。要把源放进来，用 update 传 feeds 和 category。`,
      en: `Created category "${created.name}"; it is empty for now. To put feeds in it, call update with feeds and category.`,
    }),
  };
}

/** 一次删几个分类：逐个给结果，一个不命中不影响其他的 */
async function deleteFolders(names: string[], deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const remove = requireApp(deps.deleteFeedFolder, 'update', lang);
  const folders = await deps.listFeedFolders();
  const done = new Set<string>();
  type Row = { category: string; status: 'deleted' } | { category: string; status: 'failed'; reason: string };
  const rows: Row[] = [];
  for (const name of names) {
    let folder: McpFeedFolder | null;
    try {
      folder = pickFolder(name, folders, lang);
    } catch (e) {
      rows.push({ category: name, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    if (!folder) {
      rows.push({
        category: name,
        status: 'failed',
        reason: pick(lang, { zh: '「未分类」不是一个真的分类，不能删除。', en: '"Uncategorized" is not a real category and cannot be deleted.' }),
      });
      continue;
    }
    if (done.has(folder.id)) continue;
    done.add(folder.id);
    await remove(folder.id);
    rows.push({ category: folder.name, status: 'deleted' });
  }
  const deleted = rows.filter(row => row.status === 'deleted').length;
  const failed = rows.length - deleted;
  const shown = capRows(rows);
  return {
    action: 'update',
    results: shown.rows,
    summary: pick(lang, {
      zh: `${names.length} 个分类里删了 ${deleted} 个、失败 ${failed} 个。`,
      en: `Of ${names.length} categories: ${deleted} deleted, ${failed} failed.`,
    }) + (shown.capped ? cappedText(rows.length, lang) : ''),
    note: pick(lang, {
      zh: '只删了分组，里面的源都变成未分类，仍然关注着。' + (failed ? '标 failed 的照 reason 问用户。' : ''),
      en: 'Only the groupings were removed; their feeds are now uncategorized and still followed.'
        + (failed ? ' For rows marked failed, ask the user according to their reason.' : ''),
    }),
  };
}

/** update 里有没有改源设置的项（paused / interval / title） */
function hasFeedSetting(args: Record<string, unknown>): boolean {
  return ['paused', 'interval', 'title'].some(name => args[name] !== undefined && args[name] !== null && args[name] !== '');
}

async function update(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const names = asStringArray(args.feeds);
  const categories = uniqueNames(asStringArray(args.categories));
  const all = boolArg(args.all);
  const category = asString(args.category).trim();
  // delete_category 配 categories（不改源设置）= 一次删几个分类；category 也带了就一起删
  if (boolArg(args.delete_category) && categories.length && !names.length && !all && !hasFeedSetting(args)) {
    const targets = uniqueNames([...categories, category]);
    if (targets.length === 1) return updateFolder(targets[0], args, deps, lang);
    return deleteFolders(targets, deps, lang);
  }
  // 目标源用 feeds / categories / all 指定（取并集）；category 在这里是「放进哪个分类」
  if (names.length > 0 || categories.length > 0 || all) return updateFeeds({ names, categories, all }, args, deps, lang);
  if (!category) {
    throw missingArgError(
      'update', pick(lang, {
        zh: 'feeds 或 category（要改的源也可以用 categories / all 指定）',
        en: 'feeds or category (the feeds to change can also be given by categories / all)',
      }),
      '{"action":"update","feeds":["少数派"],"paused":true}', lang,
    );
  }
  return updateFolder(category, args, deps, lang);
}

/**
 * category：分类本身的新建、改名、删除（以前塞在 update 里「不带源时改分类」，那条老路照旧认）。
 * categories + delete_category 一次删几个；其余一次只管一个分类。
 */
async function manageCategory(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const targets = uniqueNames([...asStringArray(args.categories), asString(args.category)]);
  if (targets.length === 0) {
    throw missingArgError('category', 'category', '{"action":"category","category":"投资","new_name":"财经"}', lang);
  }
  if (targets.length > 1) {
    if (!boolArg(args.delete_category)) {
      throw new McpToolError(pick(lang, {
        zh: '一次只能新建或改名一个分类：category 只放一个名字。一次处理几个分类只支持删除（categories + delete_category）。本次没有改任何东西。',
        en: 'Only one category can be created or renamed at a time: put one name in category. Several categories at once only works for deleting (categories + delete_category). Nothing was changed.',
      }));
    }
    return deleteFolders(targets, deps, lang);
  }
  return updateFolder(targets[0], args, deps, lang);
}

// ── mark：改文章状态（check_feeds 的 mark 调这里） ─────────────────────────

export async function markFeedItems(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const status = asString(args.status).trim().toLowerCase();
  if (status !== 'seen' && status !== 'deleted') {
    throw status
      ? new McpToolError(pick(lang, {
        zh: `status「${status}」认不出来，只能是 seen（标已看）或 deleted（删除）。`,
        en: `Unrecognized status "${status}"; it must be seen (mark as seen) or deleted (delete).`,
      }))
      : missingArgError('mark', 'status', '{"action":"mark","status":"seen","categories":["AI科技","投资"]}', lang);
  }
  const apply = requireApp(deps.setFeedItemsStatus, 'mark', lang, 'check_feeds');
  const shortIds = asStringArray(args.items);
  const feedNames = namesArg(args, 'feeds', 'feed');
  const categoryNames = namesArg(args, 'categories', 'category');
  const all = boolArg(args.all);
  const period = asString(args.period).trim();
  const scoped = feedNames.length > 0 || categoryNames.length > 0 || all;
  if (!shortIds.length && !scoped) {
    throw new McpToolError(pick(lang, {
      zh: 'mark 要说改哪些：items（条目短 ID）、feed / feeds（整个源）、category / categories（整个分类）、all（订阅里全部）至少传一个。本次没有改任何东西。',
      en: 'mark needs to know which: pass at least one of items (item short IDs), feed / feeds (whole feeds), '
        + 'category / categories (whole categories), all (everything in the feeds). Nothing was changed.',
    }));
  }

  const picked = new Map<string, McpFeedItem>();
  for (const shortId of shortIds) {
    const matched = await deps.findFeedItemsByIdPrefix(shortId.toLowerCase());
    if (matched.length !== 1) {
      throw new McpToolError(pick(lang, {
        zh: matched.length ? `短 ID「${shortId}」匹配到多条，照清单里的完整短 ID 再传。本次没有改任何东西。`
          : `没有短 ID 为「${shortId}」的条目，用 check_feeds 的 list 重新列一次再抄。本次没有改任何东西。`,
        en: matched.length ? `The short ID "${shortId}" matches several items; pass the full short ID from the list. Nothing was changed.`
          : `No item has the short ID "${shortId}"; list again with check_feeds list and copy it. Nothing was changed.`,
      }));
    }
    picked.set(matched[0].id, matched[0]);
  }

  // 标已看只动未看的（已收录的不能被降成已看）；删除不碰已收录的，资料与「已收录」记录都留着
  const eligible = (item: McpFeedItem) =>
    status === 'seen' ? item.status === 'unseen' : item.status !== 'saved' && item.status !== 'ignored';
  const statuses: McpFeedItemStatus[] = status === 'seen' ? ['unseen'] : ['unseen', 'seen'];
  const written = status === 'seen' ? 'seen' : 'ignored';

  // 范围先全部认出来：一个名字不命中就整批不改
  let feedIds: string[] = [];
  let feedById = new Map<string, McpFeed>();
  let folders: McpFeedFolder[] = [];
  let range: { since: number; until: number } | null = null;
  if (scoped) {
    const [feeds, loaded] = await Promise.all([deps.listFeeds(), deps.listFeedFolders()]);
    folders = loaded;
    feedById = new Map(feeds.map(feed => [feed.id, feed]));
    feedIds = scopeFeeds(feedNames, categoryNames, all, feeds, folders, lang).map(feed => feed.id);
    range = period ? parsePeriod(period, Date.now(), lang) : null;
  }
  const query = (limit: number) => ({
    feedIds,
    statuses,
    ...(range ? { since: range.since, until: range.until } : {}),
    limit,
  });

  /** 按分类合计改了几条，按条数降序、只列改了的 */
  const tally = new Map<string, number>();
  const count = (items: readonly McpFeedItem[]) => {
    for (const item of items) {
      const key = feedCategory(feedById.get(item.feedId), folders, lang);
      tally.set(key, (tally.get(key) ?? 0) + 1);
    }
  };
  const byCategory = () => [...tally]
    .map(([category, changed]) => ({ category, changed }))
    .filter(row => row.changed > 0)
    .sort((a, b) => b.changed - a.changed);

  // 整个订阅一起删：第一次只数不删，用户确认后带 confirm 再来
  if (all && status === 'deleted' && !boolArg(args.confirm)) {
    const listed = feedIds.length ? await deps.listFeedItems(query(MARK_CAP * MARK_ROUNDS)) : [];
    const would = new Map<string, McpFeedItem>();
    for (const item of [...picked.values(), ...listed]) if (eligible(item)) would.set(item.id, item);
    count([...would.values()]);
    const atLeast = listed.length >= MARK_CAP * MARK_ROUNDS;
    return {
      action: 'mark',
      status,
      needs_confirm: true,
      would_change: would.size,
      by_category: byCategory(),
      note: pick(lang, {
        zh: `这会把订阅里${atLeast ? '至少 ' : ' '}${would.size} 条文章都删掉（已收录进主题的不动），本次没有删。`
          + '把数量告诉用户，用户确认后带 confirm: true 再调一次。',
        en: `This would delete ${atLeast ? 'at least ' : ''}${would.size} articles across the feeds (items saved into topics are untouched); nothing was deleted this time. `
          + 'Tell the user the number; once they confirm, call again with confirm: true.',
      }),
    };
  }

  const done = new Set<string>();
  const direct = [...picked.values()].filter(eligible);
  if (direct.length) {
    await apply(direct.map(item => item.id), written);
    for (const item of direct) done.add(item.id);
    if (scoped) count(direct);
  }
  // 按源取：只取还要改的状态，每轮改完下一轮自然取到剩下的；轮数有上限
  let unfinished = false;
  if (feedIds.length) {
    for (let round = 0; ; round++) {
      if (round >= MARK_ROUNDS) {
        unfinished = true;
        break;
      }
      const batch = await deps.listFeedItems(query(MARK_CAP));
      const fresh = batch.filter(item => eligible(item) && !done.has(item.id));
      if (fresh.length) {
        await apply(fresh.map(item => item.id), written);
        for (const item of fresh) done.add(item.id);
        count(fresh);
      }
      // 不足一轮 = 取完了；取到的全是改过的（取数侧没按状态筛）也别空转
      if (batch.length < MARK_CAP || !fresh.length) break;
    }
  }

  const changed = done.size;
  const rest = unfinished
    ? pick(lang, {
      zh: '还有没改完的（一次最多改这么多），原样再调一次。',
      en: 'Some are still left (this is the most one call changes); call again with the same arguments.',
    })
    : '';
  return {
    action: 'mark',
    status,
    changed,
    ...(scoped ? { by_category: byCategory() } : {}),
    ...(shortIds.length ? { items: shortIds.map(id => feedItemShortId(id)) } : {}),
    note: ((status === 'seen'
      ? pick(lang, {
        zh: `已把 ${changed} 条标成已看（本来就看过或已收录的不动）。`,
        en: `Marked ${changed} item(s) as seen (ones already seen or saved were left alone). `,
      })
      : pick(lang, {
        zh: `已删除 ${changed} 条，它们不会再出现在订阅里；已收录进主题的不受影响。`,
        en: `Deleted ${changed} item(s); they will no longer show up in the feeds. Items saved into topics were not affected. `,
      })) + rest).trim(),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 五个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  { action: 'list', usage: { zh: '看源，followed / query / category 可选', en: 'list feeds; followed / query / category optional' } },
  { action: 'follow', usage: { zh: '关注，必传 targets（一个或几个），category 可选（新分类要带 new_category）', en: 'follow; targets (one or several) required, category optional (new_category for a new one)' } },
  {
    action: 'unfollow',
    usage: {
      zh: '取消关注，feeds（一个或几个）或 categories / all 指定范围；按范围取消、自己导入的源都要确认后带 confirm',
      en: 'unfollow; feeds (one or several) or categories / all for a scope; confirm needed for scopes and self-imported feeds',
    },
  },
  {
    action: 'update',
    usage: {
      zh: '改源的设置：feeds / categories / all 指定哪些源，paused / interval / category / title 至少一项',
      en: 'change feed settings: feeds / categories / all pick the feeds; at least one of paused / interval / category / title',
    },
  },
  {
    action: 'category',
    usage: {
      zh: '管分类本身：category + new_name 改名、+ delete_category 删除、都不带新建；categories + delete_category 一次删几个',
      en: 'manage a category itself: category + new_name renames, + delete_category deletes, neither creates; categories + delete_category deletes several',
    },
  },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明 */
const ACTION_ARGS: Record<string, readonly string[]> = {
  list: ['query', 'followed', 'category'],
  follow: ['targets', 'target', 'category', 'new_category'],
  unfollow: ['feeds', 'feed', 'category', 'categories', 'all', 'confirm'],
  update: ['feeds', 'paused', 'interval', 'category', 'title', 'new_name', 'delete_category', 'categories', 'all'],
  category: ['category', 'categories', 'new_name', 'delete_category'],
};

export async function manageFeeds(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  if (asString(args.action).trim().toLowerCase() === 'mark') {
    throw new McpToolError(pick(lang, {
      zh: '标已看、删除文章已经挪到 check_feeds：调 check_feeds，action 传 mark，其余参数不变。本次没有改任何东西。',
      en: 'Marking articles seen or deleting them has moved to check_feeds: call check_feeds with action mark and the same other arguments. Nothing was changed.',
    }));
  }
  const action = readActionArg('manage_feeds', args, ACTIONS, lang);
  const note = ignoredArgsText(action, unusedArgs(args, ACTION_ARGS[action]), lang);
  switch (action) {
    case 'follow': return withIgnored(follow(args, deps, lang), note);
    case 'unfollow': return withIgnored(unfollow(args, deps, lang), note);
    case 'update': return withIgnored(update(args, deps, lang), note);
    case 'category': return withIgnored(manageCategory(args, deps, lang), note);
    default: return withIgnored(listFeeds(args, deps, lang), note);
  }
}
