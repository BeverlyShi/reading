/**
 * tools/checkFeeds.ts — check_feeds 的工具语义层：订阅里的**内容**。
 *
 * 三档一件，靠传哪个参数区分：不传参 = 更新概览、传 feed/period/query = 条目清单、
 * 传 item = 读这一篇。源本身的增删与内置目录归 manage_feeds，资料库的原文归 browse_topics。
 *
 * 两个宿主同一份实现：app 在跑时依赖里带着「让调度器拉一遍」「现抓全文」这两件 app 独有的
 * 能力（McpToolDeps 里那几个 `?:` 字段），无头侧接不上就降级成直读库并在返回里说明——
 * 降级是正常路径，不是错误。
 *
 * 纯函数，取数一律走 deps。
 */

import { asString, isoTime } from './args.js';
import { formatArg } from './format.js';
import { matchByName, unmatchedMessage } from './fuzzy.js';
import { toPlainText } from './plainText.js';
import { paginateText, truncateList } from './truncate.js';
import {
  McpToolError,
  type McpFeed,
  type McpFeedItem,
  type McpFeedItemStatus,
  type McpToolDeps,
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

// ── period 解析 ─────────────────────────────────────────────────────────────

export interface PeriodRange {
  /** 两端都含，按本机时区的自然日边界 */
  since: number;
  until: number;
  /** 给模型看的说法，原样回在出参的 filter 里 */
  label: string;
}

/** period 格式错时列出来的写法（报错要说下一步） */
const PERIOD_FORMS =
  'today、yesterday、week、7d、30d（N 天写成 Nd），或 2026-09-01..2026-09-20 这样的区间'
  + '（单写一个 2026-09-01 就是那一天）';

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
export function parsePeriod(raw: string, now: number = Date.now()): PeriodRange {
  const text = raw.trim().toLowerCase();
  const recentDays = (days: number, label: string): PeriodRange => ({
    since: startOfDay(now - (days - 1) * DAY_MS),
    until: endOfDay(now),
    label,
  });

  if (text === 'today') return { since: startOfDay(now), until: endOfDay(now), label: '今天' };
  if (text === 'yesterday') {
    const yesterday = now - DAY_MS;
    return { since: startOfDay(yesterday), until: endOfDay(yesterday), label: '昨天' };
  }
  if (text === 'week') return recentDays(7, '最近 7 天');
  if (text === 'month') return recentDays(30, '最近 30 天');

  const days = /^(\d{1,3})d$/.exec(text);
  if (days) {
    const count = Number(days[1]);
    if (count >= 1) return recentDays(count, `最近 ${count} 天`);
  }

  if (text.includes('..')) {
    const [from, to] = text.split('..');
    const start = parseDay(from ?? '');
    const end = parseDay(to ?? '');
    if (start !== null && end !== null) {
      const [low, high] = start <= end ? [start, end] : [end, start];
      return { since: low, until: endOfDay(high), label: `${from.trim()} 至 ${to.trim()}` };
    }
  }

  const single = parseDay(text);
  if (single !== null) return { since: single, until: endOfDay(single), label: text };

  throw new McpToolError(`period「${raw}」认不出来。接受的写法：${PERIOD_FORMS}。`);
}

// ── 状态与短 ID ─────────────────────────────────────────────────────────────

const ALL_STATUSES: McpFeedItemStatus[] = ['unseen', 'seen', 'saved', 'ignored', 'archived'];

const STATUS_LABEL: Record<McpFeedItemStatus, string> = {
  unseen: '未看',
  seen: '已看',
  saved: '已收录',
  ignored: '已忽略',
  archived: '已归档',
};

/**
 * status 入参 → 要查的状态集合。`all` 与不传 period 的默认值 `unseen` 之外，
 * 五个状态本身也都收（模型偶尔会直接传 archived 找旧条目）。
 */
function statusesArg(raw: string, hasPeriod: boolean): { statuses?: McpFeedItemStatus[]; label: string } {
  const text = raw.trim().toLowerCase();
  // PRD：传了 period 未传 status 时默认 all——按时间查是奔着回看去的
  if (!text) return hasPeriod ? { label: 'all' } : { statuses: ['unseen'], label: 'unseen' };
  if (text === 'all') return { label: 'all' };
  if ((ALL_STATUSES as string[]).includes(text)) {
    return { statuses: [text as McpFeedItemStatus], label: text };
  }
  throw new McpToolError(
    `status「${raw}」认不出来。接受的写法：unseen（默认）、seen、saved、all（含已归档）。`,
  );
}

/** 条目短 ID：取 id 的前 8 位，模型抄一遍不容易抄错，前缀唯一就够定位 */
export function feedItemShortId(id: string): string {
  return id.slice(0, 8);
}

// ── 出参视图 ────────────────────────────────────────────────────────────────

const itemTime = (item: McpFeedItem) => item.publishedAt ?? item.fetchedAt;

interface ItemView {
  item: string;
  title: string;
  feed: string;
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
  topicOf: (bookId: string) => string | undefined,
  detailed: boolean,
): ItemView {
  const topic = item.status === 'saved' && item.savedBookId ? topicOf(item.savedBookId) : undefined;
  return {
    item: feedItemShortId(item.id),
    title: item.title,
    feed: feedName(item.feedId),
    ...(isoTime(itemTime(item)) ? { published_at: isoTime(itemTime(item)) } : {}),
    ...(item.summary ? { summary: item.summary } : {}),
    status: topic ? `${STATUS_LABEL.saved} · ${topic}` : STATUS_LABEL[item.status],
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
 * 第 1、2 档先让 app 把到期的源拉一遍（限时 10 秒）。app 没开就直接读库，返回一句
 * 「数据截至上次拉取」——不说这句，模型会把库里的旧数据当成「刚刚查过的最新情况」。
 */
async function pullDueFeeds(deps: McpToolDeps): Promise<string | undefined> {
  if (!deps.refreshDueFeeds) {
    return 'Reading app 未在运行，本次没有拉新，数据截至上次拉取。';
  }
  try {
    await deps.refreshDueFeeds(REFRESH_TIMEOUT_MS);
    return undefined;
  } catch {
    return '这一次没能拉新（拉取超时或出错），数据截至上次拉取。';
  }
}

// ── 第 1 档：更新概览 ───────────────────────────────────────────────────────

async function overview(deps: McpToolDeps): Promise<unknown> {
  const staleNote = await pullDueFeeds(deps);
  // 「今天」与 period=today 同一个时间窗，概览里的数按 today 查出来对得上
  const today = parsePeriod('today');
  const [feeds, counts] = await Promise.all([
    deps.listFeeds(),
    deps.countFeedUpdates(today.since, today.until),
  ]);
  const countOf = new Map(counts.map(row => [row.feedId, row]));

  const rows = feeds
    .map(feed => {
      const count = countOf.get(feed.id);
      return {
        feed: feed.title,
        unseen: count?.unseen ?? 0,
        today_new: count?.today ?? 0,
        ...(feed.lastError ? { failing: `最近一次拉取失败：${feed.lastError}` } : {}),
      };
    })
    .sort((a, b) => b.unseen - a.unseen || b.today_new - a.today_new || a.feed.localeCompare(b.feed));

  const lastFetched = feeds.reduce((max, feed) => Math.max(max, feed.lastFetchedAt ?? 0), 0);
  return {
    feeds: rows,
    total_feeds: feeds.length,
    total_unseen: rows.reduce((sum, row) => sum + row.unseen, 0),
    ...(isoTime(lastFetched) ? { data_as_of: isoTime(lastFetched) } : {}),
    ...(staleNote ? { data_note: staleNote } : {}),
    note: '要看某个源更新了什么，把它的名字传给 feed；要看某段时间的更新传 period。'
      + '站点、拉取间隔、是否暂停这些管理信息在 manage_feeds。',
  };
}

// ── 第 2 档：条目清单 ───────────────────────────────────────────────────────

/** feed 入参 → 那个源；不命中就把候选还给模型，不自己挑一个 */
function pickFeed(name: string, feeds: readonly McpFeed[]): McpFeed {
  const match = matchByName(name, feeds, feed => feed.title);
  if (match.hit) return match.hit;
  throw new McpToolError(unmatchedMessage('来源', name, match, feed => feed.title));
}

async function listItems(
  args: Record<string, unknown>,
  deps: McpToolDeps,
  input: { feed: string; period: string; query: string },
): Promise<unknown> {
  const staleNote = await pullDueFeeds(deps);
  const feeds = await deps.listFeeds();
  const feed = input.feed ? pickFeed(input.feed, feeds) : null;
  const range = input.period ? parsePeriod(input.period) : null;
  const status = statusesArg(asString(args.status), Boolean(input.period));

  const items = await deps.listFeedItems({
    ...(feed ? { feedId: feed.id } : {}),
    ...(status.statuses ? { statuses: status.statuses } : {}),
    ...(range ? { since: range.since, until: range.until } : {}),
    ...(input.query ? { query: input.query } : {}),
    limit: LIST_CAP,
  });

  const detailed = formatArg(args) === 'detailed';
  const feedName = new Map(feeds.map(item => [item.id, item.title]));
  const topicOf = await topicLookup(items, deps);
  const views = items.map(item =>
    itemView(item, id => feedName.get(id) ?? '未知来源', topicOf, detailed));
  const page = truncateList(views, LIST_LIMIT, '加 feed 或 period 缩小范围');

  return {
    filter: {
      ...(feed ? { feed: feed.title } : {}),
      ...(range ? { period: range.label } : {}),
      ...(input.query ? { query: input.query } : {}),
      status: status.label,
    },
    count: page.total,
    items: page.items,
    ...(page.note ? { truncated: page.note } : {}),
    ...(staleNote ? { data_note: staleNote } : {}),
    note: '列清单不改状态。要读某一篇的全文，把它的 item 短 ID 传回 check_feeds；'
      + '要把它收进主题，把短 ID 交给 manage_topics 的 move。',
  };
}

// ── 第 3 档：读一篇 ─────────────────────────────────────────────────────────

/** 短 ID → 条目：前缀唯一才算命中，多条给候选，一条没有就提示用 status=all 重列 */
async function pickItem(shortId: string, deps: McpToolDeps): Promise<McpFeedItem> {
  const matched = await deps.findFeedItemsByIdPrefix(shortId.trim().toLowerCase());
  if (matched.length === 1) return matched[0];
  if (matched.length === 0) {
    throw new McpToolError(
      `没有短 ID 为「${shortId}」的条目，它可能已经归档或不存在。`
      + '用 status=all 重新列一次，再从清单里抄短 ID。',
    );
  }
  throw new McpToolError(
    `短 ID「${shortId}」匹配到多条：${matched.map(item => `${feedItemShortId(item.id)}（${item.title}）`).join('、')}。`
    + '请照清单里的完整短 ID 再传一次。',
  );
}

/**
 * 正文：库里有全文就用，没有就让 app 现抓一次并回写（下次直接命中），抓不到退回摘要并注明。
 * app 没开时连抓都抓不了，那句话要说清楚，否则模型会拿一行摘要当全文总结。
 */
async function resolveBody(
  item: McpFeedItem,
  deps: McpToolDeps,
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
    ? '这个源只给了摘要，现抓全文也没抓下来，下面只有摘要——按摘要回答并说明，别当全文总结。'
    : 'app 未运行，全文未抓取，下面只有源自带的摘要——按摘要回答并说明，别当全文总结。';
  return { text: summary, note };
}

async function readItem(
  shortId: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const item = await pickItem(shortId, deps);
  const feeds = await deps.listFeeds();
  const body = await resolveBody(item, deps);

  // 读完标已看，与 app 里的未看蓝点同一个口径（列清单那两档一个字都不改）
  let seenNote: string | undefined;
  if (item.status === 'unseen') {
    await deps.setFeedItemStatus(item.id, 'seen');
    seenNote = '这一条已标为已看。';
  }

  return {
    item: feedItemShortId(item.id),
    title: item.title,
    feed: feeds.find(feed => feed.id === item.feedId)?.title ?? '未知来源',
    ...(isoTime(itemTime(item)) ? { published_at: isoTime(itemTime(item)) } : {}),
    ...(item.link ? { link: item.link } : {}),
    status: STATUS_LABEL[item.status],
    ...(body.note ? { content_note: body.note } : {}),
    ...paginateText(
      body.text,
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: BODY_DEFAULT_CHARS, cap: BODY_MAX_CHARS },
    ),
    ...(seenNote ? { status_note: seenNote } : {}),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 订阅内容的三档：更新概览 → 条目清单 → 读一篇。传了 item 就是第 3 档（读一篇是更具体的
 * 意图），其余参数任传其一走第 2 档，什么都不传是第 1 档。
 */
export async function checkFeeds(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const item = asString(args.item).trim();
  if (item) return readItem(item, args, deps);

  const feed = asString(args.feed).trim();
  const period = asString(args.period).trim();
  const query = asString(args.query).trim();
  if (feed || period || query) return listItems(args, deps, { feed, period, query });

  // 只传了 status 也算第 2 档：「有哪些已收录的」问的是条目，不是概览
  if (asString(args.status).trim()) return listItems(args, deps, { feed, period, query });

  return overview(deps);
}
