/**
 * tools/checkFeeds.ts — check_feeds 的工具语义层：订阅里的**内容**。
 *
 * 三档一件，action 必传（工具面 V3 批 4；Agent 系统重构第 1 批加 mark）：list = 有什么更新（什么都不传或只传 status=unseen = 未看概况；
 * category(categories) / feed(feeds) / period / query / status 筛条目清单，按命中数分三档：≤30 平铺带摘要、
 * ≤100 精简行带分类分布、更多给分组概况；offset 按精简行翻页；不传 feed 时末尾附拉取失败的源），read = 读一篇（item）或读一份速递（digest，
 * 一次给齐正文、是否被用户改过、这一天的素材时间范围、上一份要点、往期清单），mark = 标已看 / 删除（实现在 manageFeeds.ts）。
 * 时间窗一律按条目拉到本机的时间（fetched_at）算，period 认到分钟的区间，和速递的素材窗口同一个口径。
 * 源本身的增删归 manage_feeds，资料库的原文归 browse_topics，写速递归 edit_page。
 *
 * 「分类」是订阅侧的源分组（feed_folders），和研究主题是两回事；没归进分类的源一律算「未分类」，
 * 排在最后。分类名不唯一，同名的几个当成一个。
 *
 * 两个宿主同一份实现：app 在跑时依赖里带着「让调度器拉一遍」「现抓全文」这两件 app 独有的
 * 能力（McpToolDeps 里那几个 `?:` 字段），无头侧接不上就降级成直读库并在返回里说明——
 * 降级是正常路径，不是错误。
 *
 * 纯函数，取数一律走 deps。
 */

import {
  asString, asStringArray, boolArg, ignoredArgsText, isoTime, missingArgError, readActionArg, spanArg, unusedArgs, withIgnored,
  type ReadAction,
} from './args.js';
import {
  DIGEST_WORDING,
  digestDateArg,
  digestOutline,
  isBackfill,
  loadDigestWindow,
  localDate,
  parseDigestFile,
  windowIsEmpty,
  windowPeriod,
} from './digest.js';
import { formatArg } from './format.js';
import { matchByName, type FuzzyMatch } from './fuzzy.js';
import { pick, type Bilingual } from './lang.js';
import { markFeedItems } from './manageFeeds.js';
import { isAmbiguous, unmatchedText } from './pickNamed.js';
import { toPlainText } from './plainText.js';
import { listTier, paginateText } from './truncate.js';
import {
  McpToolError,
  type McpFeed,
  type McpFeedFolder,
  type McpFeedItem,
  type McpFeedItemStatus,
  type McpToolDeps,
  type McpUiLanguage,
} from './types.js';

/** 清单三档的分界：≤30 平铺带摘要，≤100 精简行，更多给分组概况；翻页一页也是 100 条 */
const LIST_FULL = 30;
const LIST_COMPACT = 100;
/** 取数上限：取回的条数顶到它就说「至少这么多」，不假装精确 */
export const LIST_CAP = 2000;
/** 分组概况里每个源附几条最新标题，全部加起来最多几条 */
const LATEST_PER_FEED = 3;
const LATEST_TOTAL = 60;
/** 第 3 档单次返回的正文上限：一篇文章通常几千字，一页装得下 */
const BODY_DEFAULT_CHARS = 8_000;
const BODY_MAX_CHARS = 20_000;
/** 让 app 拉一遍到期源的等待窗口（PRD：限时 10 秒，拉不完照常返回库里的） */
const REFRESH_TIMEOUT_MS = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 读速递时附的往期清单最多几份 */
const PAST_DIGEST_LIMIT = 30;

// ── period 解析 ─────────────────────────────────────────────────────────────

export interface PeriodRange {
  /** 两端都含，按本机时区的自然日边界（到分钟的区间按分钟边界） */
  since: number;
  until: number;
  /** 给模型看的说法，原样回在出参的 filter 里 */
  label: string;
}

/** period 格式错时列出来的写法（报错要说下一步） */
const PERIOD_FORMS = {
  zh: 'today、yesterday、week、7d、30d（N 天写成 Nd），2026-09-01..2026-09-20 这样的区间'
    + '（单写一个 2026-09-01 就是那一天），或到分钟的 2026-10-16 08:30..2026-10-17 08:30',
  en: 'today, yesterday, week, 7d, 30d (N days as Nd), a range like 2026-09-01..2026-09-20'
    + ' (a single 2026-09-01 means that day), or a minute range like 2026-10-16 08:30..2026-10-17 08:30',
};

/** 本机时区当天零点（同前端 itemTime.startOfDay 的口径） */
export function startOfDay(ts: number): number {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

const endOfDay = (ts: number) => startOfDay(ts) + DAY_MS - 1;

/** YYYY-MM-DD → 那天的本机零点；不是这个形状返回 null */
function parseDay(text: string): number | null {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!matched) return null;
  const [, year, month, day] = matched;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  if (Number.isNaN(date.getTime()) || date.getMonth() !== Number(month) - 1) return null;
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** YYYY-MM-DD HH:mm → 那一分钟的开头（本机时区）；不是这个形状返回 null */
function parseMinute(text: string): number | null {
  const matched = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!matched) return null;
  const day = parseDay(matched[1]);
  const hour = Number(matched[2]);
  const minute = Number(matched[3]);
  if (day === null || hour > 23 || minute > 59) return null;
  return new Date(day).setHours(hour, minute, 0, 0);
}

/**
 * period → 时间窗。按条目**拉到本机的时间**（fetched_at）与本机时区的自然日算：「最近 7 天」是含今天在内的 7 个
 * 自然日，不是「此刻往前 168 小时」——用户说「上周发了什么」想的是日历上的那几天。
 * 到分钟的区间两端都含（结束那一分钟算满），check_feeds 读速递给的素材时间范围就是这个写法。
 */
export function parsePeriod(raw: string, now: number = Date.now(), lang: McpUiLanguage = 'zh'): PeriodRange {
  const text = raw.trim().toLowerCase();
  const recentDays = (days: number, label: string): PeriodRange => ({
    since: startOfDay(now - (days - 1) * DAY_MS),
    until: endOfDay(now),
    label,
  });

  const lastDays = (count: number) => pick(lang, { zh: `最近 ${count} 天`, en: `Last ${count} days` });

  if (text === 'today') return { since: startOfDay(now), until: endOfDay(now), label: pick(lang, { zh: '今天', en: 'Today' }) };
  if (text === 'yesterday') {
    const yesterday = now - DAY_MS;
    return { since: startOfDay(yesterday), until: endOfDay(yesterday), label: pick(lang, { zh: '昨天', en: 'Yesterday' }) };
  }
  if (text === 'week') return recentDays(7, lastDays(7));
  if (text === 'month') return recentDays(30, lastDays(30));

  const days = /^(\d{1,3})d$/.exec(text);
  if (days) {
    const count = Number(days[1]);
    if (count >= 1) return recentDays(count, lastDays(count));
  }

  if (text.includes('..')) {
    const [from, to] = text.split('..');
    const startMinute = parseMinute(from ?? '');
    const endMinute = parseMinute(to ?? '');
    if (startMinute !== null && endMinute !== null) {
      const [low, high] = startMinute <= endMinute ? [startMinute, endMinute] : [endMinute, startMinute];
      return {
        since: low,
        until: high + 60_000 - 1,
        label: pick(lang, { zh: `${from.trim()} 至 ${to.trim()}`, en: `${from.trim()} to ${to.trim()}` }),
      };
    }
    const start = parseDay(from ?? '');
    const end = parseDay(to ?? '');
    if (start !== null && end !== null) {
      const [low, high] = start <= end ? [start, end] : [end, start];
      return {
        since: low,
        until: endOfDay(high),
        label: pick(lang, { zh: `${from.trim()} 至 ${to.trim()}`, en: `${from.trim()} to ${to.trim()}` }),
      };
    }
  }

  const single = parseDay(text);
  if (single !== null) return { since: single, until: endOfDay(single), label: text };

  throw new McpToolError(pick(lang, {
    zh: `period「${raw}」认不出来。接受的写法：${PERIOD_FORMS.zh}。`,
    en: `Unrecognized period "${raw}". Accepted forms: ${PERIOD_FORMS.en}.`,
  }));
}

// ── 状态与短 ID ─────────────────────────────────────────────────────────────

const ALL_STATUSES: McpFeedItemStatus[] = ['unseen', 'seen', 'saved', 'ignored', 'archived'];

const STATUS_LABEL: Record<McpFeedItemStatus, Bilingual> = {
  unseen: { zh: '未看', en: 'Unseen' },
  seen: { zh: '已看', en: 'Seen' },
  saved: { zh: '已收录', en: 'Saved' },
  ignored: { zh: '已忽略', en: 'Ignored' },
  archived: { zh: '已归档', en: 'Archived' },
};

/**
 * status 入参 → 要查的状态集合。`all` 与不传 period 的默认值 `unseen` 之外，
 * 五个状态本身也都收（模型偶尔会直接传 archived 找旧条目）。
 */
function statusesArg(
  raw: string,
  hasPeriod: boolean,
  lang: McpUiLanguage,
): { statuses?: McpFeedItemStatus[]; label: string } {
  const text = raw.trim().toLowerCase();
  // PRD：传了 period 未传 status 时默认 all——按时间查是奔着回看去的
  if (!text) return hasPeriod ? { label: 'all' } : { statuses: ['unseen'], label: 'unseen' };
  if (text === 'all') return { label: 'all' };
  if ((ALL_STATUSES as string[]).includes(text)) {
    return { statuses: [text as McpFeedItemStatus], label: text };
  }
  throw new McpToolError(pick(lang, {
    zh: `status「${raw}」认不出来。接受的写法：unseen（默认）、seen、saved、all（含已归档）。`,
    en: `Unrecognized status "${raw}". Accepted values: unseen (default), seen, saved, all (includes archived).`,
  }));
}

/** 条目短 ID：取 id 的前 8 位，模型抄一遍不容易抄错，前缀唯一就够定位 */
export function feedItemShortId(id: string): string {
  return id.slice(0, 8);
}

// ── 分类 ────────────────────────────────────────────────────────────────────

/** 没归进任何分类的源（也是 category 参数的特殊值） */
export const UNCATEGORIZED = '未分类';
/** 「未分类」的英文显示名：英文界面下出参这么写，category 入参也认它（不分大小写） */
export const UNCATEGORIZED_EN = 'Uncategorized';

/** 是不是「未分类」：中文原值与英文显示名都认 */
export function isUncategorized(name: string): boolean {
  const text = name.trim();
  return text === UNCATEGORIZED || text.toLowerCase() === UNCATEGORIZED_EN.toLowerCase();
}

/** 分类的显示名：内部一律用中文值，只有「未分类」按界面语言换说法 */
export function categoryLabel(name: string, lang: McpUiLanguage): string {
  return name === UNCATEGORIZED ? pick(lang, { zh: UNCATEGORIZED, en: UNCATEGORIZED_EN }) : name;
}

export interface FeedCategory {
  name: string;
  feeds: McpFeed[];
}

/**
 * 源按分类分组：分类按侧栏顺序，同名的并成一个，「未分类」排最后；一个源都没有的分类默认不出
 * （按名字认分类时要带上它们，传 keepEmpty）。源的 folderId 指向已经不在的分类（被删了）也算未分类。
 */
export function feedCategories(
  folders: readonly McpFeedFolder[],
  feeds: readonly McpFeed[],
  keepEmpty = false,
): FeedCategory[] {
  const ordered = [...folders].sort((a, b) => a.position - b.position);
  const nameOf = new Map(ordered.map(folder => [folder.id, folder.name]));
  const groups = new Map<string, McpFeed[]>(ordered.map(folder => [folder.name, []]));
  groups.set(UNCATEGORIZED, []);
  for (const feed of feeds) {
    const name = (feed.folderId && nameOf.get(feed.folderId)) || UNCATEGORIZED;
    groups.get(name)!.push(feed);
  }
  const uncategorized = groups.get(UNCATEGORIZED)!;
  groups.delete(UNCATEGORIZED);
  groups.set(UNCATEGORIZED, uncategorized);
  return [...groups.entries()]
    .filter(([name, members]) => members.length > 0 || (keepEmpty && name !== UNCATEGORIZED))
    .map(([name, members]) => ({ name, feeds: members }));
}

/** 源 id → 分类名 */
function categoryLookup(categories: readonly FeedCategory[]): (feedId: string) => string {
  const byFeed = new Map(categories.flatMap(category => category.feeds.map(feed => [feed.id, category.name])));
  return feedId => byFeed.get(feedId) ?? UNCATEGORIZED;
}

/**
 * 源名 / 分类名不命中时的那句话：只是长得像（不是「匹配到多个」）也要说下一步——照着候选问用户，
 * 「匹配到多个」那句本来就让问用户，不重复。订阅两件共用。
 */
export function feedUnmatchedText<T>(
  lang: McpUiLanguage,
  kind: string,
  query: string,
  match: FuzzyMatch<T>,
  nameOf: (item: T) => string,
  labelOf: (item: T) => string = nameOf,
): string {
  const text = unmatchedText(lang, kind, query, match, nameOf, labelOf);
  if (!match.candidates.length || isAmbiguous(query, match, nameOf)) return text;
  return text + pick(lang, {
    zh: '。照着候选问用户是哪一个，不要自己挑一个接着做',
    en: '. Ask the user which one they mean; don\'t pick one yourself and carry on',
  });
}

/** category 入参 → 那个分类；「未分类」是特殊值（Uncategorized 也认），不命中把候选还给模型 */
function pickCategory(name: string, categories: readonly FeedCategory[], lang: McpUiLanguage): FeedCategory {
  if (isUncategorized(name)) {
    return categories.find(category => category.name === UNCATEGORIZED) ?? { name: UNCATEGORIZED, feeds: [] };
  }
  const match = matchByName(name, categories, category => category.name);
  if (match.hit) return match.hit;
  const names = categories.map(category => categoryLabel(category.name, lang));
  const message = feedUnmatchedText(
    lang, pick(lang, { zh: '分类', en: 'category' }), name, match,
    category => category.name, category => categoryLabel(category.name, lang),
  );
  throw new McpToolError(pick(lang, {
    zh: `${message}。现有分类：${names.join('、') || '还没有'}。`,
    en: `${message}. Existing categories: ${names.join(', ') || 'none yet'}.`,
  }));
}

// ── 出参视图 ────────────────────────────────────────────────────────────────

const itemTime = (item: McpFeedItem) => item.publishedAt ?? item.fetchedAt;
/** 拉到本机的时间：清单里的「到达时间」，与 period 同一把尺子 */
const arrivedAt = (item: McpFeedItem) => item.fetchedAt;

interface ItemView {
  item: string;
  title: string;
  feed: string;
  category: string;
  arrived_at?: string;
  summary?: string;
  status: string;
  link?: string;
  /** 按时间筛时，发布得比时间范围早两天以上的老文章（新关注源时补拉的）：速递不收 */
  old?: string;
}

/**
 * 一条条目的清单视图。已收录的那些把主题名写进状态里（「已收录 · 投资」），
 * 模型才知道这条已经进库、收到哪儿了，不会再收一遍。
 */
function itemView(
  item: McpFeedItem,
  feedName: (feedId: string) => string,
  categoryOf: (feedId: string) => string,
  topicOf: (bookId: string) => string | undefined,
  detailed: boolean,
  lang: McpUiLanguage,
  range?: { since: number; until: number },
): ItemView {
  const old = range && isBackfill(item, { start: range.since, end: range.until })
    ? new Date(item.publishedAt!).toISOString().slice(0, 10)
    : null;
  const topic = item.status === 'saved' && item.savedBookId ? topicOf(item.savedBookId) : undefined;
  return {
    item: feedItemShortId(item.id),
    title: item.title,
    feed: feedName(item.feedId),
    category: categoryLabel(categoryOf(item.feedId), lang),
    ...(isoTime(arrivedAt(item)) ? { arrived_at: isoTime(arrivedAt(item)) } : {}),
    ...(item.summary ? { summary: item.summary } : {}),
    status: topic ? `${pick(lang, STATUS_LABEL.saved)} · ${topic}` : pick(lang, STATUS_LABEL[item.status]),
    ...(detailed && item.link ? { link: item.link } : {}),
    ...(old ? {
      old: pick(lang, {
        zh: `发布于 ${old}，新关注源时补拉进来的老文章，速递不收`,
        en: `published ${old}; an old article pulled in when the feed was newly followed, briefings skip it`,
      }),
    } : {}),
  };
}

/** 已收录条目 → 它落在哪个主题；一条都没有就不去碰书与主题那两张表 */
async function topicLookup(
  items: readonly McpFeedItem[],
  deps: McpToolDeps,
): Promise<(bookId: string) => string | undefined> {
  if (!items.some(item => item.status === 'saved' && item.savedBookId)) return () => undefined;
  const [books, topics] = await Promise.all([deps.listBooks(), deps.listTopics()]);
  const topicName = new Map(topics.map(topic => [topic.id, topic.name]));
  const bookTopic = new Map(books.map(book => [book.id, book.topicId ?? '']));
  return bookId => topicName.get(bookTopic.get(bookId) ?? '');
}

/** 精简行（31–100 条与翻页）：只留认得出这一条、决定下一步要用的几项，不带摘要与链接 */
function compactView(view: ItemView): Omit<ItemView, 'category' | 'summary' | 'link'> {
  const { category: _category, summary: _summary, link: _link, ...rest } = view;
  return rest;
}

interface LatestTitle {
  item: string;
  title: string;
}

/**
 * 「每源最新几条标题」的配额：按调用顺序（分类、源的先后）每源最多 LATEST_PER_FEED 条，
 * 全局用完 LATEST_TOTAL 就不再给——排在后面的源只剩计数。items 已是最新在前。
 */
function latestAllocator(): (items: readonly McpFeedItem[]) => LatestTitle[] {
  let left = LATEST_TOTAL;
  return items => {
    const taken = items.slice(0, Math.min(LATEST_PER_FEED, left));
    left -= taken.length;
    return taken.map(item => ({ item: feedItemShortId(item.id), title: item.title }));
  };
}

/** 条目按源分组，组内保持原顺序（最新在前） */
function groupByFeed(items: readonly McpFeedItem[]): Map<string, McpFeedItem[]> {
  const groups = new Map<string, McpFeedItem[]>();
  for (const item of items) {
    const list = groups.get(item.feedId);
    if (list) list.push(item);
    else groups.set(item.feedId, [item]);
  }
  return groups;
}

// ── 拉新 ────────────────────────────────────────────────────────────────────

/**
 * 第 1、2、4 档先让 app 把到期的源拉一遍（限时 10 秒）。app 没开就直接读库，返回一句
 * 「数据截至上次拉取」——不说这句，模型会把库里的旧数据当成「刚刚查过的最新情况」。
 */
async function pullDueFeeds(deps: McpToolDeps, lang: McpUiLanguage): Promise<string | undefined> {
  if (!deps.refreshDueFeeds) {
    return pick(lang, {
      zh: 'Reading app 未在运行，本次没有拉新，数据截至上次拉取。',
      en: 'The Reading app is not running, so nothing new was fetched; data is as of the last fetch.',
    });
  }
  try {
    await deps.refreshDueFeeds(REFRESH_TIMEOUT_MS);
    return undefined;
  } catch {
    return pick(lang, {
      zh: '这一次没能拉新（拉取超时或出错），数据截至上次拉取。',
      en: 'Could not fetch new items this time (timed out or failed); data is as of the last fetch.',
    });
  }
}

// ── 第 1 档：更新概览 ───────────────────────────────────────────────────────

async function overview(deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const staleNote = await pullDueFeeds(deps, lang);
  // 「今天」与 period=today 同一个时间窗，概览里的数按 today 查出来对得上
  const today = parsePeriod('today', Date.now(), lang);
  const [feeds, folders, counts, unseenItems] = await Promise.all([
    deps.listFeeds(),
    deps.listFeedFolders(),
    deps.countFeedUpdates(today.since, today.until),
    deps.listFeedItems({ statuses: ['unseen'], limit: LIST_CAP }),
  ]);
  const countOf = new Map(counts.map(row => [row.feedId, row]));
  const unseenOf = groupByFeed(unseenItems);
  const latest = latestAllocator();

  // 分类按侧栏顺序，分类里有未看的源排前面；没有未看也没拉取失败的源不出（只是噪音），一个源都不剩的分类也不出
  const categories = feedCategories(folders, feeds)
    .map(category => ({
      category: categoryLabel(category.name, lang),
      feeds: category.feeds
        .map(feed => {
          const count = countOf.get(feed.id);
          return {
            feed,
            unseen: count?.unseen ?? 0,
            today_new: count?.today ?? 0,
          };
        })
        .filter(row => row.unseen > 0 || row.feed.lastError)
        .sort((a, b) => b.unseen - a.unseen || b.today_new - a.today_new || a.feed.title.localeCompare(b.feed.title))
        .map(row => {
          const titles = row.unseen > 0 ? latest(unseenOf.get(row.feed.id) ?? []) : [];
          return {
            feed: row.feed.title,
            unseen: row.unseen,
            today_new: row.today_new,
            ...(titles.length ? { latest: titles } : {}),
            ...(row.feed.lastError
              ? { failing: pick(lang, { zh: `最近一次拉取失败：${row.feed.lastError}`, en: `Last fetch failed: ${row.feed.lastError}` }) }
              : {}),
          };
        }),
    }))
    .filter(category => category.feeds.length > 0);

  const lastFetched = feeds.reduce((max, feed) => Math.max(max, feed.lastFetchedAt ?? 0), 0);
  return {
    categories,
    total_feeds: feeds.length,
    total_unseen: categories.reduce(
      (sum, category) => sum + category.feeds.reduce((inner, row) => inner + row.unseen, 0), 0),
    ...(isoTime(lastFetched) ? { data_as_of: isoTime(lastFetched) } : {}),
    ...(staleNote ? { data_note: staleNote } : {}),
    note: pick(lang, {
      zh: '没有未看也没拉取失败的源这里不列（total_feeds 是全部源数）；latest 是每个源最新几条未看的标题，全部最多 60 条。'
        + '要看某个分类更新了什么，action=list 传 category（几个一起看传 categories），某个源传 feed（几个传 feeds），某段时间传 period。'
        + '站点、拉取间隔、是否暂停这些管理信息在 manage_feeds。',
      en: 'Feeds with nothing unseen and no fetch failure are left out here (total_feeds counts every feed); latest is the newest few unseen '
        + 'titles per feed, at most 60 in all. To see what a category has, use action=list with category (several: categories); '
        + 'for one feed, pass feed (several: feeds); for a time span, pass period. '
        + 'Management details such as site, fetch interval and paused state are in manage_feeds.',
    }),
  };
}

// ── 第 2 档：条目清单 ───────────────────────────────────────────────────────

/** feed 入参 → 那个源；不命中就把候选还给模型，不自己挑一个 */
function pickFeed(name: string, feeds: readonly McpFeed[], lang: McpUiLanguage): McpFeed {
  const match = matchByName(name, feeds, feed => feed.title);
  if (match.hit) return match.hit;
  throw new McpToolError(
    feedUnmatchedText(lang, pick(lang, { zh: '来源', en: 'feed' }), name, match, feed => feed.title),
  );
}

/** 单个与多个的写法合成一张名单（大小写不同算同一个，保持先后） */
function namesOf(one: string, many: unknown): string[] {
  const seen = new Set<string>();
  return [one, ...asStringArray(many)].map(name => name.trim()).filter(name => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 有没有传 offset（翻页）：传了就按精简行一页页给，不走分组概况 */
function hasOffset(args: Record<string, unknown>): boolean {
  return typeof args.offset === 'number' || asString(args.offset).trim() !== '';
}

interface ListInput {
  category: string;
  feed: string;
  categories: unknown;
  feeds: unknown;
  period: string;
  query: string;
}

async function listItems(
  args: Record<string, unknown>,
  deps: McpToolDeps,
  input: ListInput,
  lang: McpUiLanguage,
): Promise<unknown> {
  const staleNote = await pullDueFeeds(deps, lang);
  const [feeds, folders] = await Promise.all([deps.listFeeds(), deps.listFeedFolders()]);
  const categories = feedCategories(folders, feeds, true);
  const categoryOf = categoryLookup(categories);
  const pickedCategories = namesOf(input.category, input.categories).map(name => pickCategory(name, categories, lang));
  const pickedFeeds = namesOf(input.feed, input.feeds).map(name => pickFeed(name, feeds, lang));
  // 单个分类 + 单个源：源不在这个分类里多半是认错了，说出它在哪；多个时取并集，不查冲突
  if (pickedCategories.length === 1 && pickedFeeds.length === 1) {
    const [category] = pickedCategories;
    const [feed] = pickedFeeds;
    if (categoryOf(feed.id) !== category.name) {
      const wanted = categoryLabel(category.name, lang);
      const actual = categoryLabel(categoryOf(feed.id), lang);
      throw new McpToolError(pick(lang, {
        zh: `来源「${feed.title}」不在分类「${wanted}」里，它在「${actual}」。只传其中一个，或换成对的分类。`,
        en: `Feed "${feed.title}" is not in category "${wanted}"; it is in "${actual}". Pass only one of them, or use the right category.`,
      }));
    }
  }
  const range = input.period ? parsePeriod(input.period, Date.now(), lang) : null;
  // 按时间回看、按关键词回想，都奔着「我记得有一篇」去，没传 status 就放宽到全部
  const status = statusesArg(asString(args.status), Boolean(input.period || input.query), lang);

  // 范围：一个源（单分类单源时源已在分类里，等于只看这个源）走 feedId；否则分类里的源 ∪ 点名的源
  const singleFeed = pickedFeeds.length === 1 && pickedCategories.length <= 1 ? pickedFeeds[0] : null;
  const scopeIds = singleFeed || (!pickedFeeds.length && !pickedCategories.length) ? null : [...new Set([
    ...pickedCategories.flatMap(category => category.feeds.map(member => member.id)),
    ...pickedFeeds.map(feed => feed.id),
  ])];

  const fetched = await deps.listFeedItems({
    ...(singleFeed ? { feedId: singleFeed.id } : {}),
    ...(scopeIds ? { feedIds: scopeIds } : {}),
    ...(status.statuses ? { statuses: status.statuses } : {}),
    ...(range ? { since: range.since, until: range.until } : {}),
    ...(input.query ? { query: input.query } : {}),
    limit: LIST_CAP,
  });
  const capped = fetched.length >= LIST_CAP;
  // 按时间看时，新关注源补拉的旧文章默认不列、不算数：它们发布得早，只是刚拉到本机，速递也不收；
  // 混在里面会挤满清单（写速递时一个源 20 条里 19 条是旧的）
  const includeOld = boolArg(args.include_old ?? args.includeOld);
  const items = range && !includeOld
    ? fetched.filter(item => !isBackfill(item, { start: range.since, end: range.until }))
    : fetched;
  const oldSkipped = fetched.length - items.length;
  const total = items.length;

  const feedName = new Map(feeds.map(item => [item.id, item.title]));
  const unknownFeed = pick(lang, { zh: '未知来源', en: 'Unknown feed' });
  const nameOfFeed = (id: string) => feedName.get(id) ?? unknownFeed;
  // 翻页按完整行走（带摘要，每页 LIST_FULL 条）：逐条过完、写速递拿素材都要看摘要
  const paging = hasOffset(args);
  const tier = paging ? 'full' : listTier(total, { full: LIST_FULL, compact: LIST_COMPACT });

  // 只点了源、没点分类时不附拉取失败的源；否则只报范围里的
  const failing = pickedFeeds.length && !pickedCategories.length ? [] : feeds
    .filter(item => item.lastError && (!scopeIds || scopeIds.includes(item.id)))
    .map(item => ({ feed: item.title, reason: item.lastError! }));

  const filter = {
    ...(pickedCategories.length === 1 ? { category: categoryLabel(pickedCategories[0].name, lang) } : {}),
    ...(pickedCategories.length > 1 ? { categories: pickedCategories.map(category => categoryLabel(category.name, lang)) } : {}),
    ...(pickedFeeds.length === 1 ? { feed: pickedFeeds[0].title } : {}),
    ...(pickedFeeds.length > 1 ? { feeds: pickedFeeds.map(feed => feed.title) } : {}),
    ...(range ? { period: range.label } : {}),
    ...(input.query ? { query: input.query } : {}),
    status: status.label,
  };
  const cappedText = capped ? pick(lang, {
    zh: `命中至少 ${LIST_CAP} 条（只取了最新的 ${LIST_CAP} 条，count 不是精确总数）。`,
    en: `At least ${LIST_CAP} items matched (only the newest ${LIST_CAP} were fetched, so count is not exact). `,
  }) : '';
  // 内置助手与外部 Claude 共用这句：只点名两边都有的工具，导入只说「导入」不点名（两边的导入工具名不同）
  const listNote = pick(lang, {
    zh: '列清单不改状态。只问有什么，照清单答就行；要讲内容，把 item 短 ID 传给 action=read 逐篇读。'
      + '要收进主题，把短 ID 交给导入；要标已看或删除，直接用 action=mark 传范围，不用先列清单。',
    en: 'Listing does not change status. If the user only asks what\'s there, answer from the list; to talk about the content, '
      + 'pass item short IDs to action=read one by one. To save one into a topic, give its short ID to the import tool; '
      + 'to mark seen or delete, use action=mark with the scope — no need to list first.',
  });
  const tail = {
    ...(oldSkipped ? {
      old_skipped: pick(lang, {
        zh: `另有 ${oldSkipped} 条是新关注源补拉的旧文章，没列也没算进条数（速递不收）；确实要看传 include_old: true`,
        en: `${oldSkipped} more are old articles pulled in by newly followed feeds; not listed or counted (briefings skip them). Pass include_old: true if you really need them`,
      }),
    } : {}),
    ...(failing.length ? { failing_feeds: failing } : {}),
    ...(staleNote ? { data_note: staleNote } : {}),
  };

  if (tier === 'summary') {
    const byCategory = new Map<string, Map<string, McpFeedItem[]>>();
    for (const item of items) {
      const name = categoryOf(item.feedId);
      const group = byCategory.get(name) ?? new Map<string, McpFeedItem[]>();
      byCategory.set(name, group);
      const list = group.get(item.feedId);
      if (list) list.push(item);
      else group.set(item.feedId, [item]);
    }
    const latest = latestAllocator();
    const groups = [...byCategory.entries()]
      .map(([name, members]) => ({
        name,
        count: [...members.values()].reduce((sum, list) => sum + list.length, 0),
        feeds: [...members.entries()]
          .map(([feedId, list]) => ({ feedId, list }))
          .sort((a, b) => b.list.length - a.list.length || nameOfFeed(a.feedId).localeCompare(nameOfFeed(b.feedId))),
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .map(group => ({
        category: categoryLabel(group.name, lang),
        count: group.count,
        feeds: group.feeds.map(({ feedId, list }) => {
          const titles = latest(list);
          return { feed: nameOfFeed(feedId), count: list.length, ...(titles.length ? { latest: titles } : {}) };
        }),
      }));

    // 展开的照抄调用：带上本次的 period / query / status；只剩一个分类时按源展开才缩得小
    const carried = {
      ...(asString(args.status).trim() ? { status: status.label } : {}),
      ...(input.period ? { period: input.period } : {}),
      ...(input.query ? { query: input.query } : {}),
    };
    const byFeed = groups.length === 1;
    const call = JSON.stringify({
      action: 'list',
      ...carried,
      ...(byFeed
        ? { feed: pick(lang, { zh: '<源名>', en: '<feed name>' }) }
        : { category: pick(lang, { zh: '<分类名>', en: '<category name>' }) }),
    });
    return {
      filter,
      count: total,
      ...(capped ? { count_capped: true } : {}),
      mode: 'summary',
      groups,
      expand: pick(lang, {
        zh: `条目太多不平铺，这里是按分类 → 源的分布，每个源附最新几条标题（全部最多 ${LATEST_TOTAL} 条）。`
          + `要看某个${byFeed ? '源' : '分类'}的清单照抄 ${call}，换上${byFeed ? '源名' : '分类名'}；`
          + `要逐条过完就按${byFeed ? '源' : '分类'}展开，再用 offset 翻页（每页 ${LIST_FULL} 条，带摘要）。`,
        en: `Too many items to list flat; here is the spread by category → feed, each feed with its newest few titles (at most ${LATEST_TOTAL} in all). `
          + `To list one ${byFeed ? 'feed' : 'category'}, copy ${call} with the ${byFeed ? 'feed' : 'category'} name filled in; `
          + `to go through every item, expand by ${byFeed ? 'feed' : 'category'} and page with offset (${LIST_FULL} per page, with summaries).`,
      }),
      ...tail,
      note: cappedText + pick(lang, {
        zh: '先把分布告诉用户，按用户关心的分类展开。',
        en: 'Tell the user the spread first, then expand the categories they care about. ',
      }) + listNote,
    };
  }

  const detailed = formatArg(args) === 'detailed';
  const offset = paging ? spanArg(args.offset, 0, Number.MAX_SAFE_INTEGER) : 0;
  const shown = paging ? items.slice(offset, offset + LIST_FULL) : items;
  const topicOf = await topicLookup(shown, deps);
  const views = shown.map(item =>
    itemView(item, nameOfFeed, categoryOf, topicOf, detailed && tier === 'full', lang, range ?? undefined));
  const nextOffset = paging && offset + LIST_FULL < total ? offset + LIST_FULL : null;

  if (tier === 'compact') {
    const byCategory = new Map<string, number>();
    for (const item of items) byCategory.set(categoryOf(item.feedId), (byCategory.get(categoryOf(item.feedId)) ?? 0) + 1);
    return {
      filter,
      count: total,
      ...(capped ? { count_capped: true } : {}),
      mode: 'compact',
      by_category: [...byCategory.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, count]) => ({ category: categoryLabel(name, lang), count })),
      items: views.map(compactView),
      ...tail,
      note: cappedText + pick(lang, {
        zh: `精简清单不带摘要和链接；要带摘要逐页看，传 offset（从 0 开始，每页 ${LIST_FULL} 条）。`,
        en: `The compact list carries no summaries or links; to page through with summaries, pass offset (from 0, ${LIST_FULL} per page). `,
      }) + listNote,
    };
  }

  return {
    filter,
    count: total,
    ...(capped ? { count_capped: true } : {}),
    ...(paging ? { offset } : {}),
    items: views,
    ...(nextOffset !== null ? { next_offset: nextOffset } : {}),
    ...tail,
    note: input.query && total === 0 ? pick(lang, {
      zh: `订阅里没找到「${input.query}」（按词匹配：每个词都要出现在标题或摘要里）。换个说法（同义词、更短的词）再搜一次，`
        + '或者去掉 category / feed / period 限定放宽范围；已经收进主题的文章去主题里找。不要直接回用户「没有」。',
      en: `Nothing in feeds matched "${input.query}" (every word must appear in the title or summary). Search again with different `
        + 'wording (synonyms, shorter words), or drop the category / feed / period filter; look for articles already saved '
        + 'into a topic in the topics. Do not just tell the user there is nothing.',
    }) : total === 0 ? emptyText(status.label === 'unseen', lang) + listNote : cappedText + (nextOffset !== null ? pick(lang, {
      zh: `还没列完，把 next_offset=${nextOffset} 填进 offset 接着看。`,
      en: `Not done yet; pass next_offset=${nextOffset} as offset to continue. `,
    }) : '') + listNote,
  };
}

/** 筛完一条没有：默认只看未看时说清怎么连已看的一起看，免得模型直接回「没有更新」 */
function emptyText(unseenOnly: boolean, lang: McpUiLanguage): string {
  return unseenOnly
    ? pick(lang, {
      zh: '没有未看的条目（没传 period / query 时默认只看未看）。要连已看的一起看，传 status=all 再列一次。',
      en: 'No unseen items (without period / query only unseen items are listed). To include seen ones, list again with status=all. ',
    })
    : pick(lang, { zh: '这个范围里没有条目。', en: 'No items in this scope. ' });
}

// ── 第 3 档：读一篇 ─────────────────────────────────────────────────────────

/** 短 ID → 条目：前缀唯一才算命中，多条给候选，一条没有就提示用 status=all 重列 */
async function pickItem(shortId: string, deps: McpToolDeps, lang: McpUiLanguage): Promise<McpFeedItem> {
  const matched = await deps.findFeedItemsByIdPrefix(shortId.trim().toLowerCase());
  if (matched.length === 1) return matched[0];
  if (matched.length === 0) {
    throw new McpToolError(pick(lang, {
      zh: `没有短 ID 为「${shortId}」的条目，它可能已经归档或不存在。`
        + '用 status=all 重新列一次，再从清单里抄短 ID。',
      en: `No item has the short ID "${shortId}"; it may be archived or not exist. `
        + 'List again with status=all and copy the short ID from the list.',
    }));
  }
  throw new McpToolError(pick(lang, {
    zh: `短 ID「${shortId}」匹配到多条：${matched.map(item => `${feedItemShortId(item.id)}（${item.title}）`).join('、')}。`
      + '请照清单里的完整短 ID 再传一次。',
    en: `The short ID "${shortId}" matches several items: `
      + `${matched.map(item => `${feedItemShortId(item.id)} (${item.title})`).join(', ')}. `
      + 'Pass the full short ID from the list again.',
  }));
}

/**
 * 正文：库里有全文就用，没有就让 app 现抓一次并回写（下次直接命中），抓不到退回摘要并注明。
 * app 没开时连抓都抓不了，那句话要说清楚，否则模型会拿一行摘要当全文总结。
 */
async function resolveBody(
  item: McpFeedItem,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<{ text: string; note?: string }> {
  const stored = toPlainText(item.contentHtml ?? '');
  if (stored) return { text: stored };

  if (deps.fetchFullContent && item.link) {
    const html = await deps.fetchFullContent(item.link);
    if (html) {
      await deps.updateFeedItemContent(item.id, html);
      const fetched = toPlainText(html);
      if (fetched) return { text: fetched };
    }
  }

  const summary = toPlainText(item.summary ?? '');
  const note = deps.fetchFullContent
    ? pick(lang, {
      zh: '这个源只给了摘要，现抓全文也没抓下来，下面只有摘要——按摘要回答并说明，别当全文总结。',
      en: 'This feed only provides a summary and fetching the full text failed, so below is just the summary. '
        + 'Answer from the summary and say so; do not present it as a full-text summary.',
    })
    : pick(lang, {
      zh: 'app 未运行，全文未抓取，下面只有源自带的摘要——按摘要回答并说明，别当全文总结。',
      en: 'The app is not running, so the full text was not fetched; below is only the summary the feed provides. '
        + 'Answer from the summary and say so; do not present it as a full-text summary.',
    });
  return { text: summary, note };
}

async function readItem(
  shortId: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const item = await pickItem(shortId, deps, lang);
  const feeds = await deps.listFeeds();
  const body = await resolveBody(item, deps, lang);

  // 读完标已看，与 app 里的未看蓝点同一个口径（列清单那两档一个字都不改）；
  // mark_seen: false 只读不改（定时任务写速递时细看一篇，不该替用户把它标成看过）
  const markSeen = args.mark_seen === undefined && args.markSeen === undefined
    ? true
    : boolArg(args.mark_seen ?? args.markSeen);
  let seenNote: string | undefined;
  if (markSeen && item.status === 'unseen') {
    await deps.setFeedItemStatus(item.id, 'seen');
    seenNote = pick(lang, { zh: '这一条已标为已看。', en: 'This item has been marked as seen.' });
  }

  return {
    item: feedItemShortId(item.id),
    title: item.title,
    feed: feeds.find(feed => feed.id === item.feedId)?.title ?? pick(lang, { zh: '未知来源', en: 'Unknown feed' }),
    ...(isoTime(itemTime(item)) ? { published_at: isoTime(itemTime(item)) } : {}),
    ...(item.link ? { link: item.link } : {}),
    status: pick(lang, STATUS_LABEL[item.status]),
    ...(body.note ? { content_note: body.note } : {}),
    ...paginateText(
      body.text,
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: BODY_DEFAULT_CHARS, cap: BODY_MAX_CHARS },
      lang,
    ),
    ...(seenNote ? { status_note: seenNote } : {}),
  };
}

// ── read digest：读一份速递 ─────────────────────────────────────────────────

/**
 * 读一天的速递，一次给齐写速递要的东西（「速递写作规范」skill 第 1 步读一次就能开写）：
 * 这一天的正文（没有就说没有）、写入时间、是否被用户改过；写这一天该用的素材时间范围（与写入检查同一个
 * resolveDigestWindow，本机时间到分钟，原样填进 list 的 period）；上一份速递的今日总结与各节第一句；往期清单。
 * **不改任何条目的状态。**
 */
async function readDigestDay(
  raw: string,
  deps: McpToolDeps,
  lang: McpUiLanguage,
  now: number = Date.now(),
): Promise<unknown> {
  const staleNote = await pullDueFeeds(deps, lang);
  const digests = await deps.listDigests();
  const latest = [...digests].sort((a, b) => b.date.localeCompare(a.date))[0];
  const date = raw.toLowerCase() === 'latest' ? latest?.date ?? localDate(now) : digestDateArg(raw, now, lang);
  const entry = digests.find(item => item.date === date);
  const text = entry ? await deps.readDigest(date) : null;
  const current = text !== null ? parseDigestFile(text, date) : null;

  const { prev, window, items } = await loadDigestWindow(date, digests, deps, now);
  const previousText = prev ? await deps.readDigest(prev.date) : null;
  const outline = previousText !== null && prev ? digestOutline(parseDigestFile(previousText, prev.date).body) : null;
  const empty = DIGEST_WORDING[lang].emptyText;

  const notes: string[] = [];
  const say = (zh: string, en: string) => notes.push(pick(lang, { zh, en }));
  if (!current) {
    say(`${date} 还没有速递。`, `There is no briefing for ${date} yet. `);
  } else if (current.meta.editedByUser) {
    say(
      '用户在 app 里改过这一天的速递。重写照样可以写，app 会把改动标成批注给用户逐条保留或撤销，写完告诉用户这一点。',
      'The user edited this day\'s briefing in the app. You can still rewrite it; the app marks the changes as annotations '
        + 'the user can keep or undo one by one — tell the user so after writing. ',
    );
  }
  if (windowIsEmpty(window) || items.length === 0) {
    say(
      `这段时间没有新到的条目：写速递时正文只写一句「${empty}」。`,
      `No new items arrived in this time range: when writing the briefing, the body is just the sentence "${empty}". `,
    );
  } else {
    say(
      `写速递的素材：用 list 传 period="${windowPeriod(window)}" 拿（不传 status），细看某一篇用 read 传 item 和 mark_seen: false。`,
      `Material for the briefing: call list with period="${windowPeriod(window)}" (no status); to read one closely, call read with item and mark_seen: false. `,
    );
  }

  return {
    date,
    exists: Boolean(current),
    ...(current
      ? {
        ...(isoTime(current.meta.generatedAt ?? undefined) ? { written_at: isoTime(current.meta.generatedAt ?? undefined) } : {}),
        edited_by_user: current.meta.editedByUser,
        body: current.body.trim(),
      }
      : {}),
    material: {
      period: windowPeriod(window),
      item_count: items.length,
    },
    previous: outline && prev
      ? { date: prev.date, summary: outline.summary, sections: outline.sections }
      : pick(lang, {
        zh: '这是第一份速递，没有上一份可对照。',
        en: 'This is the first briefing; there is no previous one to compare with.',
      }),
    past_digests: [...digests]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, PAST_DIGEST_LIMIT)
      .map(item => ({
        date: item.date,
        ...(isoTime(item.meta.generatedAt ?? undefined) ? { written_at: isoTime(item.meta.generatedAt ?? undefined) } : {}),
      })),
    ...(staleNote ? { data_note: staleNote } : {}),
    note: notes.join(''),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 三个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  {
    action: 'list',
    usage: {
      zh: '有什么更新：什么都不传（或只传 status=unseen）= 未看概况，category(categories) / feed(feeds) / period / query / status 可叠加筛条目，offset 翻页',
      en: 'what\'s new: nothing (or only status=unseen) = overview of unseen updates; category(categories) / feed(feeds) / period / query / status filter items, offset pages',
    },
  },
  {
    action: 'read',
    usage: {
      zh: '读一篇（item）或读一份速递（digest），二选一；offset / max_chars / mark_seen 可选',
      en: 'read one item (item) or one briefing (digest), exactly one of them; offset / max_chars / mark_seen optional',
    },
  },
  {
    action: 'mark',
    usage: {
      zh: '改文章状态，必传 status（seen / deleted），items / feed(s) / category(categories) / all 至少一个',
      en: 'change article status; status (seen / deleted) required, plus items / feed(s) / category(categories) / all',
    },
  },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明（camelCase 是模型偶尔抄错的写法，照收） */
const ACTION_ARGS: Record<string, readonly string[]> = {
  list: ['category', 'categories', 'feed', 'feeds', 'period', 'query', 'status', 'offset', 'include_old', 'includeOld'],
  read: ['item', 'digest', 'offset', 'max_chars', 'maxChars', 'mark_seen', 'markSeen'],
  mark: ['status', 'items', 'feed', 'feeds', 'category', 'categories', 'all', 'period', 'confirm'],
};

/**
 * 日常看订阅的三档：list 看更新（什么都不传就是未看概况）、read 读一篇或一份速递、mark 标已看 / 删除
 * （实现在 manageFeeds.ts 的 markFeedItems，要 app 在跑），action 必传、不猜。
 * 这个 action 用不上的参数传了就忽略，并在返回里注明忽略了谁。
 */
export async function checkFeeds(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const action = readActionArg('check_feeds', args, ACTIONS, lang);
  const note = ignoredArgsText(action, unusedArgs(args, ACTION_ARGS[action]), lang);

  if (action === 'mark') return withIgnored(markFeedItems(args, deps, lang), note);
  if (action === 'read') {
    const item = asString(args.item).trim();
    const digest = asString(args.digest).trim();
    if (item && digest) {
      throw new McpToolError(pick(lang, {
        zh: 'action=read 的 item 和 digest 只能传一个：读一篇传 item，读速递传 digest。',
        en: 'action=read takes either item or digest, not both: item to read an article, digest to read a briefing.',
      }));
    }
    if (digest) return withIgnored(readDigestDay(digest, deps, lang), note);
    if (!item) throw missingArgError('read', 'item', '{"action":"read","item":"3f9a1c2e"}', lang);
    return withIgnored(readItem(item, args, deps, lang), note);
  }

  const input: ListInput = {
    category: asString(args.category).trim(),
    feed: asString(args.feed).trim(),
    categories: args.categories,
    feeds: args.feeds,
    period: asString(args.period).trim(),
    query: asString(args.query).trim(),
  };
  // 什么都不传、只传 status=unseen 是同一个意思，一律给未看的更新概况
  const statusText = asString(args.status).trim().toLowerCase();
  const scoped = input.category || input.feed || asStringArray(input.categories).length || asStringArray(input.feeds).length;
  if (!scoped && !input.period && !input.query && (!statusText || statusText === 'unseen') && !hasOffset(args)) {
    return withIgnored(overview(deps, lang), note);
  }
  return withIgnored(listItems(args, deps, input, lang), note);
}
