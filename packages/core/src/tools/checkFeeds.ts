/**
 * tools/checkFeeds.ts — check_feeds 的工具语义层：订阅里的**内容**。
 *
 * 四档一件，action 必传：overview = 按分类的更新概览、list（category/feed/period/query）= 条目清单、
 * read（item）= 读这一篇、digest_material = 信息速递的素材（窗口内全部条目按分类分组，交给
 * edit_page(action=create, kind=速递) 去写）。源本身的增删与内置目录归 manage_feeds，资料库的原文归 browse_topics。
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
  asString, boolArg, clip, ignoredArgsText, isoTime, readActionArg, unusedArgs, withIgnored, type ReadAction,
} from './args.js';
import {
  DIGEST_WORDING,
  DIGEST_WRITING_RULES,
  digestDateArg,
  digestOutline,
  loadDigestWindow,
  parseDigestFile,
} from './digest.js';
import { formatArg } from './format.js';
import { matchByName } from './fuzzy.js';
import { pick, type Bilingual } from './lang.js';
import { unmatchedText } from './pickNamed.js';
import { toPlainText } from './plainText.js';
import { paginateText, truncateList } from './truncate.js';
import {
  McpToolError,
  type McpFeed,
  type McpFeedFolder,
  type McpFeedItem,
  type McpFeedItemStatus,
  type McpToolDeps,
  type McpUiLanguage,
} from './types.js';

/** 第 2 档单次最多列几条（PRD：默认 30 条，超出尾行说怎么缩小范围） */
const LIST_LIMIT = 30;
/** 取数上限：14 天的流水正常远小于它，兜住畸形源把整张表拖回来 */
const LIST_CAP = 500;
/** 第 3 档单次返回的正文上限：一篇文章通常几千字，一页装得下 */
const BODY_DEFAULT_CHARS = 8_000;
const BODY_MAX_CHARS = 20_000;
/** 让 app 拉一遍到期源的等待窗口（PRD：限时 10 秒，拉不完照常返回库里的） */
const REFRESH_TIMEOUT_MS = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 第 4 档最多给几条：一天正常 5–30 条，兜住新关注一批源的那一天 */
const DIGEST_ITEM_CAP = 80;
/** 第 4 档每条摘录的字数上限：给足摘录，模型就不必逐篇再读全文 */
const DIGEST_EXCERPT_CHARS = 1500;

// ── period 解析 ─────────────────────────────────────────────────────────────

export interface PeriodRange {
  /** 两端都含，按本机时区的自然日边界 */
  since: number;
  until: number;
  /** 给模型看的说法，原样回在出参的 filter 里 */
  label: string;
}

/** period 格式错时列出来的写法（报错要说下一步） */
const PERIOD_FORMS = {
  zh: 'today、yesterday、week、7d、30d（N 天写成 Nd），或 2026-09-01..2026-09-20 这样的区间'
    + '（单写一个 2026-09-01 就是那一天）',
  en: 'today, yesterday, week, 7d, 30d (N days as Nd), or a range like 2026-09-01..2026-09-20'
    + ' (a single 2026-09-01 means that day)',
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

/**
 * period → 时间窗。按**发布时间**与本机时区的自然日算：「最近 7 天」是含今天在内的 7 个
 * 自然日，不是「此刻往前 168 小时」——用户说「上周发了什么」想的是日历上的那几天。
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

/** category 入参 → 那个分类；「未分类」是特殊值（Uncategorized 也认），不命中把候选还给模型 */
function pickCategory(name: string, categories: readonly FeedCategory[], lang: McpUiLanguage): FeedCategory {
  if (isUncategorized(name)) {
    return categories.find(category => category.name === UNCATEGORIZED) ?? { name: UNCATEGORIZED, feeds: [] };
  }
  const match = matchByName(name, categories, category => category.name);
  if (match.hit) return match.hit;
  const names = categories.map(category => categoryLabel(category.name, lang));
  const message = unmatchedText(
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

interface ItemView {
  item: string;
  title: string;
  feed: string;
  category: string;
  published_at?: string;
  summary?: string;
  status: string;
  link?: string;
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
): ItemView {
  const topic = item.status === 'saved' && item.savedBookId ? topicOf(item.savedBookId) : undefined;
  return {
    item: feedItemShortId(item.id),
    title: item.title,
    feed: feedName(item.feedId),
    category: categoryLabel(categoryOf(item.feedId), lang),
    ...(isoTime(itemTime(item)) ? { published_at: isoTime(itemTime(item)) } : {}),
    ...(item.summary ? { summary: item.summary } : {}),
    status: topic ? `${pick(lang, STATUS_LABEL.saved)} · ${topic}` : pick(lang, STATUS_LABEL[item.status]),
    ...(detailed && item.link ? { link: item.link } : {}),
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
  const [feeds, folders, counts] = await Promise.all([
    deps.listFeeds(),
    deps.listFeedFolders(),
    deps.countFeedUpdates(today.since, today.until),
  ]);
  const countOf = new Map(counts.map(row => [row.feedId, row]));

  // 分类按侧栏顺序，分类里有未看的源排前面
  const categories = feedCategories(folders, feeds).map(category => ({
    category: categoryLabel(category.name, lang),
    feeds: category.feeds
      .map(feed => {
        const count = countOf.get(feed.id);
        return {
          feed: feed.title,
          unseen: count?.unseen ?? 0,
          today_new: count?.today ?? 0,
          ...(feed.lastError
            ? { failing: pick(lang, { zh: `最近一次拉取失败：${feed.lastError}`, en: `Last fetch failed: ${feed.lastError}` }) }
            : {}),
        };
      })
      .sort((a, b) => b.unseen - a.unseen || b.today_new - a.today_new || a.feed.localeCompare(b.feed)),
  }));

  const lastFetched = feeds.reduce((max, feed) => Math.max(max, feed.lastFetchedAt ?? 0), 0);
  return {
    categories,
    total_feeds: feeds.length,
    total_unseen: categories.reduce(
      (sum, category) => sum + category.feeds.reduce((inner, row) => inner + row.unseen, 0), 0),
    ...(isoTime(lastFetched) ? { data_as_of: isoTime(lastFetched) } : {}),
    ...(staleNote ? { data_note: staleNote } : {}),
    note: pick(lang, {
      zh: '要看某个分类更新了什么用 action=list 传 category，某个源传 feed，某段时间传 period。'
        + '站点、拉取间隔、是否暂停这些管理信息在 manage_feeds。',
      en: 'To see what a category has, use action=list with category; for one feed, pass feed; for a time span, pass period. '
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
    unmatchedText(lang, pick(lang, { zh: '来源', en: 'feed' }), name, match, feed => feed.title),
  );
}

async function listItems(
  args: Record<string, unknown>,
  deps: McpToolDeps,
  input: { category: string; feed: string; period: string; query: string },
  lang: McpUiLanguage,
): Promise<unknown> {
  const staleNote = await pullDueFeeds(deps, lang);
  const [feeds, folders] = await Promise.all([deps.listFeeds(), deps.listFeedFolders()]);
  const categories = feedCategories(folders, feeds, true);
  const categoryOf = categoryLookup(categories);
  const category = input.category ? pickCategory(input.category, categories, lang) : null;
  const feed = input.feed ? pickFeed(input.feed, feeds, lang) : null;
  if (feed && category && categoryOf(feed.id) !== category.name) {
    const wanted = categoryLabel(category.name, lang);
    const actual = categoryLabel(categoryOf(feed.id), lang);
    throw new McpToolError(pick(lang, {
      zh: `来源「${feed.title}」不在分类「${wanted}」里，它在「${actual}」。只传其中一个，或换成对的分类。`,
      en: `Feed "${feed.title}" is not in category "${wanted}"; it is in "${actual}". Pass only one of them, or use the right category.`,
    }));
  }
  const range = input.period ? parsePeriod(input.period, Date.now(), lang) : null;
  const status = statusesArg(asString(args.status), Boolean(input.period), lang);

  const items = await deps.listFeedItems({
    ...(feed ? { feedId: feed.id } : {}),
    ...(category && !feed ? { feedIds: category.feeds.map(member => member.id) } : {}),
    ...(status.statuses ? { statuses: status.statuses } : {}),
    ...(range ? { since: range.since, until: range.until } : {}),
    ...(input.query ? { query: input.query } : {}),
    limit: LIST_CAP,
  });

  const detailed = formatArg(args) === 'detailed';
  const feedName = new Map(feeds.map(item => [item.id, item.title]));
  const topicOf = await topicLookup(items, deps);
  const unknownFeed = pick(lang, { zh: '未知来源', en: 'Unknown feed' });
  const views = items.map(item =>
    itemView(item, id => feedName.get(id) ?? unknownFeed, categoryOf, topicOf, detailed, lang));
  const page = truncateList(
    views,
    LIST_LIMIT,
    pick(lang, { zh: '加 feed 或 period 缩小范围', en: 'add feed or period to narrow it down' }),
    lang,
  );

  return {
    filter: {
      ...(category ? { category: categoryLabel(category.name, lang) } : {}),
      ...(feed ? { feed: feed.title } : {}),
      ...(range ? { period: range.label } : {}),
      ...(input.query ? { query: input.query } : {}),
      status: status.label,
    },
    count: page.total,
    items: page.items,
    ...(page.note ? { truncated: page.note } : {}),
    ...(staleNote ? { data_note: staleNote } : {}),
    note: pick(lang, {
      zh: '列清单不改状态。要读某一篇的全文，把它的 item 短 ID 传回 check_feeds（action=read）；'
        + '要把它收进主题，把短 ID 交给 manage_topics 的 move。',
      en: 'Listing does not change status. To read one in full, pass its item short ID back to check_feeds (action=read); '
        + 'to save it into a topic, give the short ID to manage_topics move.',
    }),
  };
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

// ── 第 4 档：信息速递的素材 ─────────────────────────────────────────────────


/** 一条条目的摘录：正文（没有就摘要）去 HTML，最多 1500 字 */
function excerptOf(item: McpFeedItem): string {
  return clip(toPlainText(item.contentHtml || item.summary || ''), DIGEST_EXCERPT_CHARS);
}

/**
 * 素材档：这次窗口里的全部条目按分类分好组（顺序同第 1 档，「未分类」最后，空组不出），附主题介绍、
 * 上一份速递的提要、今天是否已有速递、写作规则。**不改任何条目的状态。**
 */
async function digestMaterial(
  args: Record<string, unknown>,
  ignored: readonly string[],
  deps: McpToolDeps,
  lang: McpUiLanguage,
  now: number = Date.now(),
): Promise<unknown> {
  const date = digestDateArg(args.date, now, lang);
  const staleNote = await pullDueFeeds(deps, lang);
  const [digests, feeds, folders, intro] = await Promise.all([
    deps.listDigests(),
    deps.listFeeds(),
    deps.listFeedFolders(),
    deps.readTopicIntro(),
  ]);
  const { prev, window, items } = await loadDigestWindow(date, digests, deps, now);
  const today = digests.find(entry => entry.date === date);

  // 超出上限按到达时间取最新的那些
  const kept = items.length > DIGEST_ITEM_CAP
    ? [...items].sort((a, b) => b.fetchedAt - a.fetchedAt).slice(0, DIGEST_ITEM_CAP)
    : items;
  const feedName = new Map(feeds.map(feed => [feed.id, feed.title]));
  const groups = feedCategories(folders, feeds)
    .map(category => {
      const members = new Set(category.feeds.map(feed => feed.id));
      return {
        category: categoryLabel(category.name, lang),
        items: kept
          .filter(item => members.has(item.feedId))
          .sort((a, b) => itemTime(b) - itemTime(a))
          .map(item => ({
            item: feedItemShortId(item.id),
            title: item.title,
            feed: feedName.get(item.feedId) ?? pick(lang, { zh: '未知来源', en: 'Unknown feed' }),
            ...(isoTime(item.publishedAt ?? undefined) ? { published_at: isoTime(item.publishedAt ?? undefined) } : {}),
            excerpt: excerptOf(item),
          })),
      };
    })
    .filter(group => group.items.length > 0);

  const previousText = prev ? await deps.readDigest(prev.date) : null;
  const outline = previousText !== null && prev ? digestOutline(parseDigestFile(previousText, prev.date).body) : null;

  const notes: string[] = [];
  const say = (zh: string, en: string) => notes.push(pick(lang, { zh, en }));
  const empty = DIGEST_WORDING[lang].emptyText;
  if (today?.meta.editedByUser) {
    say(
      '用户已编辑过今天的速递，不要再写，告诉用户今天的速递他已经改过了。',
      'The user has already edited today\'s briefing. Do not write it again; tell the user they have already edited today\'s briefing. ',
    );
  }
  if (items.length === 0) {
    say(
      `这次窗口里没有新的条目：只写一句「${empty}」，用 edit_page(action=create, kind=速递, body=…) 写入。`,
      `There are no new items in this window: write just the sentence "${empty}" with edit_page(action=create, kind="速递", body=…). `,
    );
  } else if (kept.length < items.length) {
    say(
      `窗口里有 ${items.length} 条，按到达时间只给了最新的 ${DIGEST_ITEM_CAP} 条。`,
      `The window has ${items.length} items; only the latest ${DIGEST_ITEM_CAP} by arrival time are included. `,
    );
  }
  if (ignored.length > 0) {
    say(
      `digest_material 不看其它参数，这次忽略了：${ignored.join('、')}。`,
      `digest_material ignores other parameters; ignored this time: ${ignored.join(', ')}. `,
    );
  }
  say(
    '照 rules 写好正文，用 edit_page(action=create, kind=速递, body=…) 写入（不传 date 就是今天）。这一档不改任何条目的状态；'
    + '要细看某一篇，用 check_feeds 的 action=read 传 item 并传 mark_seen: false。',
    'Write the body following rules and save it with edit_page(action=create, kind="速递", body=…) (omit date for today). '
    + 'This mode does not change any item\'s status; to read one item in full, call check_feeds with action=read, item '
    + 'and mark_seen: false.',
  );

  return {
    date,
    window: { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString() },
    item_count: kept.length,
    groups,
    topic_intro: intro?.trim() || pick(lang, {
      zh: '还没有主题介绍文档（wiki 根的「主题介绍.md」），关联研究主题时只能凭主题名判断。',
      en: 'There is no topic intro file yet (「主题介绍.md」 at the wiki root), so judge related research topics by their names alone.',
    }),
    previous: outline && prev
      ? { date: prev.date, summary: outline.summary, sections: outline.sections }
      : pick(lang, {
        zh: '这是第一份速递，没有上一份可对照。',
        en: 'This is the first briefing; there is no previous one to compare with.',
      }),
    today_exists: {
      exists: Boolean(today),
      edited_by_user: Boolean(today?.meta.editedByUser),
    },
    rules: DIGEST_WRITING_RULES[lang],
    ...(staleNote ? { data_note: staleNote } : {}),
    note: notes.join(''),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 四个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  { action: 'overview', usage: { zh: '更新概览，不用别的参数', en: 'update overview, no other parameters' } },
  {
    action: 'list',
    usage: {
      zh: '条目清单，category / feed / period / query / status 至少传一个',
      en: 'item list; pass at least one of category / feed / period / query / status',
    },
  },
  {
    action: 'read',
    usage: {
      zh: '读一篇，必传 item，offset / max_chars / mark_seen 可选',
      en: 'read one item; item required, offset / max_chars / mark_seen optional',
    },
  },
  {
    action: 'digest_material',
    usage: { zh: '信息速递的素材，date 可选', en: 'material for the briefing; date optional' },
  },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明（camelCase 是模型偶尔抄错的写法，照收） */
const ACTION_ARGS: Record<string, readonly string[]> = {
  overview: [],
  list: ['category', 'feed', 'period', 'query', 'status'],
  read: ['item', 'offset', 'max_chars', 'maxChars', 'mark_seen', 'markSeen'],
  digest_material: ['date'],
};

/**
 * 订阅内容的四档：更新概览 → 条目清单 → 读一篇，外加速递素材，action 必传、不猜。
 * 这个 action 用不上的参数传了就忽略，并在返回里注明忽略了谁。
 */
export async function checkFeeds(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const action = readActionArg('check_feeds', args, ACTIONS, lang);
  const ignored = unusedArgs(args, ACTION_ARGS[action]);
  if (action === 'digest_material') return digestMaterial(args, ignored, deps, lang);
  const note = ignoredArgsText(action, ignored, lang);

  if (action === 'read') {
    const item = asString(args.item).trim();
    if (!item) {
      throw new McpToolError(pick(lang, {
        zh: 'action=read 要传 item：条目短 ID，原样抄自 list 或 digest_material 的清单。',
        en: 'action=read needs item: the item short ID, copied exactly from the list or digest_material results.',
      }));
    }
    return withIgnored(readItem(item, args, deps, lang), note);
  }

  if (action === 'list') {
    const input = {
      category: asString(args.category).trim(),
      feed: asString(args.feed).trim(),
      period: asString(args.period).trim(),
      query: asString(args.query).trim(),
    };
    if (!input.category && !input.feed && !input.period && !input.query && !asString(args.status).trim()) {
      throw new McpToolError(pick(lang, {
        zh: 'action=list 至少要传 category / feed / period / query / status 其中一个。'
          + '只想看各分类、各源有多少未看，用 action=overview。',
        en: 'action=list needs at least one of category / feed / period / query / status. '
          + 'To see how many unseen items each category and feed has, use action=overview.',
      }));
    }
    return withIgnored(listItems(args, deps, input, lang), note);
  }

  return withIgnored(overview(deps, lang), note);
}
