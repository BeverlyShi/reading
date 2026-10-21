/**
 * feed/feedTable.ts — 订阅页的范围、筛选与成行（订阅页表格化方案 §二；订阅页动态与管理订阅方案批 2–3）。
 *
 * 订阅页按「范围」出内容：全部订阅源 / 某个主题（feed_folders 一行，null = 虚拟的「未分类」），两个视图各算各的：
 * - 动态（streamItems）：范围之上叠时间（预设符号，或日历上点出来的本地日零点起止，含两头）、状态（全部 / 未看 / 已看）、
 *   搜索词（标题 / 摘要 / 源名）、订阅源多选，消息不分组、新 → 旧。筛选里不在当前范围的源由 scopedFilters 剔掉，
 *   只在算的时候剔，不写回 store。
 * - 管理订阅（manageRows）：范围内的**全部**源，不看时间与消息状态；只叠搜索源名、主题多选（只在全部页）、
 *   健康状态（正常 / 已暂停 / 拉取失败），按最近更新或名字排序。
 *
 * 「已看」= 除 unseen 以外的可见状态（seen / saved / archived）；ignored 在所有列表里都隐藏。
 * 条目的「日」按 itemTime（published_at ?? fetched_at）落在本地哪一天算。
 *
 * 纯函数、不碰库也不碰 React，时区跟着运行环境走。
 */
import { parseTerms } from '@reading/core/tools';
import i18n, { currentUiLanguage } from '@/i18n';
import { formatListTime } from './formatTime';
import { itemTime, sortItemsNewestFirst, startOfDay } from './itemTime';
import type { Feed, FeedFolder, FeedItem } from './types';

/** 订阅页当前看的范围；folderId = null 是虚拟主题「未分类」（没归进任何主题的源）。 */
export type FeedScope =
  | { kind: 'all' }
  | { kind: 'folder'; folderId: string | null };

/** 时间范围：from / to 都是本地日零点，含两头（只看一天时 from === to）。 */
export interface TimeRange {
  from: number;
  to: number;
}

/** 时间筛选的四个预设按钮。 */
export type TimePreset = 'today' | 'yesterday' | 'last7' | 'all';

/**
 * 时间筛选的存法：预设存符号，用的时候再按当前时间解析（store 建好后跨了午夜，「今天」仍是新的今天）；
 * 只有在日历上点了具体日子才存具体的起止。
 */
export type TimeFilter = TimePreset | TimeRange;

export type StatusFilter = 'all' | 'unseen' | 'seen';

export interface FeedFilters {
  time: TimeFilter;
  status: StatusFilter;
  q: string;
  /** 主题多选（只在全部页生效）；null = 「未分类」。空数组 = 不筛。 */
  folderIds: (string | null)[];
  /** 订阅源多选；空数组 = 不筛。 */
  feedIds: string[];
}

export interface FeedSort {
  key: 'time' | 'name';
  dir: 'asc' | 'desc';
}

/** 虚拟主题（folderId = null）的名字：只用于显示，不落盘，跟随界面语言。 */
export function unfiledFolderName(): string {
  return i18n.t('feeds:unfiled');
}

export const DEFAULT_SORT: FeedSort = { key: 'time', dir: 'desc' };

/** 往前 / 往后挪 n 个日历日的零点（跨夏令时也由 Date 自己算，不直接加 86400000）。 */
export function addDays(dayStart: number, n: number): number {
  const d = new Date(dayStart);
  d.setDate(d.getDate() + n);
  return startOfDay(d.getTime());
}

export function presetRange(preset: TimePreset, now: number = Date.now()): TimeRange | null {
  const today = startOfDay(now);
  switch (preset) {
    case 'today': return { from: today, to: today };
    case 'yesterday': { const y = addDays(today, -1); return { from: y, to: y }; }
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'all': return null;
  }
}

/** 按当前时间把时间筛选解析成起止；null = 全部时间。 */
export function resolveTime(time: TimeFilter, now: number = Date.now()): TimeRange | null {
  return typeof time === 'string' ? presetRange(time, now) : time;
}

/**
 * 默认筛选：全部时间、全部状态、不搜、不按主题筛、不按订阅源筛。
 * 默认看全部时间：侧栏主题红点 = 范围里还有未看，列表默认只看今天的话更早的未看够不着、红点灭不掉。
 */
export function defaultFilters(): FeedFilters {
  return { time: 'all', status: 'all', q: '', folderIds: [], feedIds: [] };
}

export function sameRange(a: TimeRange | null, b: TimeRange | null): boolean {
  if (!a || !b) return a === b;
  return a.from === b.from && a.to === b.to;
}

/** 当前时间筛选对应哪个预设：预设符号就是它自己；日历点出来的起止恰好等于某个预设也算；其余返回 null。 */
export function matchPreset(time: TimeFilter, now: number = Date.now()): TimePreset | null {
  if (typeof time === 'string') return time;
  for (const preset of ['today', 'yesterday', 'last7'] as const) {
    if (sameRange(time, presetRange(preset, now))) return preset;
  }
  return null;
}

/** 工具条上「重置 ×」出不出现：与默认筛选（全部时间 / 全部 / 无搜索 / 无主题 / 无订阅源）有任何不同就出现。 */
export function isDefaultFilters(filters: FeedFilters, now: number = Date.now()): boolean {
  return matchPreset(filters.time, now) === 'all'
    && filters.status === 'all'
    && !filters.q.trim()
    && filters.folderIds.length === 0
    && filters.feedIds.length === 0;
}

/** 预设的显示名（按当前界面语言取） */
export function presetLabel(preset: TimePreset): string {
  return i18n.t(`feeds:time.presets.${preset}`);
}

const monthDay = (ts: number) => {
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, { month: locale === 'en' ? 'short' : 'long', day: 'numeric' }).format(new Date(ts));
};

/** 时间筛选按钮上的徽标：预设报预设名，单日报「10月3日」，区间报「10月3日 – 10月5日」。 */
export function timeRangeLabel(time: TimeFilter, now: number = Date.now()): string {
  const preset = matchPreset(time, now);
  if (preset) return presetLabel(preset);
  const range = resolveTime(time, now);
  if (!range) return presetLabel('all');
  return range.from === range.to ? monthDay(range.from) : `${monthDay(range.from)} – ${monthDay(range.to)}`;
}

/** 动态 meta 行的时间：今天 12:55 / 昨天 22:10 / 10月3日（与条目列表行尾同一口径）。 */
export function formatUpdatedAt(ts: number, now: number = Date.now()): string {
  return formatListTime(ts, now);
}

/** 时间落在范围里：条目所在的那一天在 [from, to] 之间（含两头）。 */
export function inTimeRange(ts: number, range: TimeRange | null): boolean {
  if (!range) return true;
  const day = startOfDay(ts);
  return day >= range.from && day <= range.to;
}

export function matchesStatus(item: FeedItem, status: StatusFilter): boolean {
  if (status === 'all') return true;
  return status === 'unseen' ? item.status === 'unseen' : item.status !== 'unseen';
}

/** 搜索词 → 要命中的词：按空格拆，引号括起的整句算一个词（与 check_feeds / browse_topics 同一套） */
const termsOf = (q: string) => parseTerms(q.toLowerCase());
/** 每个词都要出现在 text 里才算命中；没有词 = 不筛 */
const hit = (text: string, terms: readonly string[]) => {
  const haystack = text.toLowerCase();
  return terms.every(term => haystack.includes(term));
};

/**
 * 条目按时间 + 状态 + 搜索词（只认标题）筛，ignored 一律拿掉。保持入参顺序。
 * 摘要与源名命中的那一层由 streamItems 自己处理。
 */
export function filterItems(items: FeedItem[], filters: FeedFilters, now: number = Date.now()): FeedItem[] {
  const terms = termsOf(filters.q);
  const range = resolveTime(filters.time, now);
  return items.filter(item =>
    item.status !== 'ignored'
    && inTimeRange(itemTime(item), range)
    && matchesStatus(item, filters.status)
    && hit(item.title, terms));
}

/** 源实际落在哪个主题：folderId 指向已删的主题按「未分类」算（与侧栏同一口径）。 */
export function feedFolderOf(feed: Feed, folders: FeedFolder[]): string | null {
  return feed.folderId && folders.some(folder => folder.id === feed.folderId) ? feed.folderId : null;
}

/** 范围（再叠全部页的主题多选）里的订阅源，保持入参顺序。暂停的源也在（行上标「已暂停」）。 */
export function feedsInScope(
  feeds: Feed[], folders: FeedFolder[], scope: FeedScope, folderIds: (string | null)[] = [],
): Feed[] {
  switch (scope.kind) {
    case 'folder': return feeds.filter(feed => feedFolderOf(feed, folders) === scope.folderId);
    case 'all':
      return folderIds.length ? feeds.filter(feed => folderIds.includes(feedFolderOf(feed, folders))) : feeds;
  }
}

/**
 * 订阅源筛选里实际生效的源：只留当前范围（全部页再叠主题筛选）里还在的——被删掉、被移出当前主题、
 * 被主题筛选筛掉的都剔掉。保持入参顺序（用户点选的先后）。
 */
export function activeFeedIds(feeds: Feed[], folders: FeedFolder[], scope: FeedScope, filters: FeedFilters): string[] {
  if (!filters.feedIds.length) return filters.feedIds;
  const inScope = new Set(
    feedsInScope(feeds, folders, scope, scope.kind === 'all' ? filters.folderIds : []).map(feed => feed.id),
  );
  return filters.feedIds.filter(id => inScope.has(id));
}

/**
 * 页面实际用的筛选：订阅源筛选剔掉失效的源（见 activeFeedIds）。只在算的时候剔、不写回 store——
 * 开机那一下源列表还没读进来时剔空了也不会把记着的筛选冲掉。没有要剔的就原样返回同一个对象（memo 依赖稳定）。
 */
export function scopedFilters(feeds: Feed[], folders: FeedFolder[], scope: FeedScope, filters: FeedFilters): FeedFilters {
  const feedIds = activeFeedIds(feeds, folders, scope, filters);
  return feedIds.length === filters.feedIds.length ? filters : { ...filters, feedIds };
}

/** 订阅源筛选弹层里的一组：一个主题（null = 未分类）下的源。 */
export interface FeedOptionGroup {
  folderId: string | null;
  name: string;
  feeds: Feed[];
}

/**
 * 订阅源筛选的选项：主题页 = 这个主题里的源（只有一组，界面上不报组名）；全部页 = 按主题分组（侧栏顺序，未分类最后），
 * 有主题筛选时只列筛中的主题。组内保持入参顺序，空组不列。
 */
export function feedFilterOptions(
  feeds: Feed[], folders: FeedFolder[], scope: FeedScope, folderIds: (string | null)[] = [],
): FeedOptionGroup[] {
  const topics: Array<{ id: string | null; name: string }> = [
    ...folders.map(folder => ({ id: folder.id as string | null, name: folder.name })),
    { id: null, name: unfiledFolderName() },
  ];
  const wanted = scope.kind === 'folder'
    ? topics.filter(topic => topic.id === scope.folderId)
    : folderIds.length ? topics.filter(topic => folderIds.includes(topic.id)) : topics;
  return wanted
    .map(topic => ({
      folderId: topic.id,
      name: topic.name,
      feeds: feeds.filter(feed => feedFolderOf(feed, folders) === topic.id),
    }))
    .filter(group => group.feeds.length > 0);
}

/**
 * 来源筛选按钮上的徽标：一个分类的源全选中就报分类名，其余单选的源报源名；找不到名字的源不报。
 * 只选了整组：1–2 个照报分类名，多于 2 个报「多个分类」；只选了零散的源：1–2 个照报源名，多于 2 个报「多个订阅源」；
 * 整组和零散的源混在一起：报「多个来源」。
 */
export function feedFilterBadges(feedIds: string[], groups: FeedOptionGroup[]): string[] {
  const chosen = new Set(feedIds);
  const covered = new Set<string>();
  const names: string[] = [];
  for (const group of groups) {
    if (group.feeds.length > 0 && group.feeds.every(feed => chosen.has(feed.id))) {
      names.push(group.name);
      for (const feed of group.feeds) covered.add(feed.id);
    }
  }
  const groupNames = names.length;
  const feeds = groups.flatMap(group => group.feeds);
  for (const id of feedIds) {
    if (covered.has(id)) continue;
    const title = feeds.find(feed => feed.id === id)?.title;
    if (title) names.push(title);
  }
  const loose = names.length - groupNames;
  if (groupNames > 0 && loose > 0) return [i18n.t('feeds:filter.multipleSources')];
  if (names.length <= 2) return names;
  return [i18n.t(groupNames > 0 ? 'feeds:filter.multipleFolders' : 'feeds:filter.multipleFeeds')];
}

/**
 * 订阅源筛选正好是某一个分类的全部源（不多不少）时给出这个分类（null = 未分类），否则 undefined。
 * 侧栏点分类 = 全部条目 + 订阅源筛到这个分类，侧栏据此亮那个分类。空分类没有源，筛不出来，永远 undefined。
 */
export function filterFolder(feedIds: string[], feeds: Feed[], folders: FeedFolder[]): string | null | undefined {
  if (feedIds.length === 0) return undefined;
  const chosen = new Set(feedIds);
  const first = feeds.find(feed => chosen.has(feed.id));
  if (!first) return undefined;
  const folderId = feedFolderOf(first, folders);
  const members = feeds.filter(feed => feedFolderOf(feed, folders) === folderId);
  return members.length === chosen.size && members.every(feed => chosen.has(feed.id)) ? folderId : undefined;
}

/**
 * 「只看这个源」（点源名、正文页面包屑点来源）：订阅源筛选换成只有它（替换，不追加）。
 * 当前范围装得下它就不换范围；装不下（停在别的主题页）就换到它所在的主题，照换范围的规矩清掉搜索词与主题筛选；
 * 全部页的主题筛选把它筛掉了，也清掉主题筛选。源不在列表里（还没读进来）时只改订阅源筛选。
 */
export function focusFeedState(
  scope: FeedScope, filters: FeedFilters, feedId: string, feeds: Feed[], folders: FeedFolder[],
): { scope: FeedScope; filters: FeedFilters } {
  const feed = feeds.find(f => f.id === feedId);
  if (!feed) return { scope, filters: { ...filters, feedIds: [feedId] } };
  const folderId = feedFolderOf(feed, folders);
  if (scope.kind === 'folder' && scope.folderId !== folderId) {
    return { scope: { kind: 'folder', folderId }, filters: { ...filters, q: '', folderIds: [], feedIds: [feedId] } };
  }
  const folderIds = scope.kind === 'all' && filters.folderIds.length && !filters.folderIds.includes(folderId)
    ? [] : filters.folderIds;
  return { scope, filters: { ...filters, folderIds, feedIds: [feedId] } };
}

/**
 * 「动态」的阅读列表（订阅页动态方案批 2）：范围内的源（不认主题多选——侧栏管范围）、再叠订阅源筛选（失效的剔掉，
 * 剔光了就是不筛）里，按时间 + 状态 + 搜索命中的消息，不分组、新 → 旧；ignored 一律拿掉。
 * 搜索按词匹配：每个词出现在标题、摘要或源名任一处即可——只搜源名时这个源在时间 + 状态下的消息都算。
 */
export function streamItems(
  feeds: Feed[], items: FeedItem[], scope: FeedScope, filters: FeedFilters, folders: FeedFolder[] = [],
  now: number = Date.now(),
): FeedItem[] {
  const own = { ...filters, folderIds: [] };
  const active = activeFeedIds(feeds, folders, scope, own);
  const wanted = new Set(active.length ? active : feedsInScope(feeds, folders, scope).map(feed => feed.id));
  const terms = termsOf(filters.q);
  const feedTitle = new Map(feeds.map(feed => [feed.id, feed.title]));
  const loose = { ...own, q: '' };
  return sortItemsNewestFirst(filterItems(items.filter(item => wanted.has(item.feedId)), loose, now).filter(item =>
    hit(`${feedTitle.get(item.feedId) ?? ''}\n${item.title}\n${item.summary ?? ''}`, terms)));
}

/**
 * 正文页「上一篇 / 下一篇」的范围：与「动态」列表同一顺序、同一套筛选（streamItems），新 → 旧。
 * 故意不按状态筛——打开即已看，按「未看」筛着时刚读的那条会立刻掉出范围，翻篇就断了。
 */
export function readingRange(
  feeds: Feed[], items: FeedItem[], scope: FeedScope, filters: FeedFilters, folders: FeedFolder[] = [],
  now: number = Date.now(),
): FeedItem[] {
  return streamItems(feeds, items, scope, { ...filters, status: 'all' }, folders, now);
}

/** 连续拉取失败到这个次数才算「拉取失败」（偶发一两次不打扰）。 */
export const FETCH_FAIL_THRESHOLD = 3;

/** 订阅源的健康状态：正常 / 已暂停 / 拉取失败。 */
export type FeedHealth = 'ok' | 'paused' | 'failing';

/** 暂停优先于失败：暂停期间不拉，失败记录是暂停前留下的，不该再催人去修。 */
export function feedHealth(feed: Feed): FeedHealth {
  if (!feed.enabled) return 'paused';
  return feed.failCount >= FETCH_FAIL_THRESHOLD ? 'failing' : 'ok';
}

/** 管理订阅的筛选（与动态的 FeedFilters 各存各的）。 */
export interface ManageFilters {
  /** 搜索源名 */
  q: string;
  /** 主题多选（只在全部页生效）；null = 「未分类」。空数组 = 不筛。 */
  folderIds: (string | null)[];
  /** 健康状态单选；null = 不筛。 */
  health: FeedHealth | null;
}

export function defaultManageFilters(): ManageFilters {
  return { q: '', folderIds: [], health: null };
}

export function isDefaultManageFilters(filters: ManageFilters): boolean {
  return !filters.q.trim() && filters.folderIds.length === 0 && filters.health === null;
}

/** 管理订阅表格的一行。 */
export interface ManageRow {
  feed: Feed;
  /** 所在主题（null = 未分类） */
  folderId: string | null;
  /** 最新一条消息的时间（itemTime 口径，ignored 不算）；null = 还没有消息 */
  latestAt: number | null;
  /** 这个源还有没看过的（未看小蓝点） */
  hasUnseen: boolean;
  health: FeedHealth;
}

/**
 * 管理订阅的行：范围内的全部源（不看时间、消息状态），叠搜索源名、主题多选（只在全部页）、健康状态，再排序。
 * 排序：最近更新按最新一条比，没有消息的行不论升降都垫底；名字按中文排序规则比。
 */
export function manageRows(
  feeds: Feed[],
  items: FeedItem[],
  scope: FeedScope,
  filters: ManageFilters,
  sort: FeedSort = DEFAULT_SORT,
  folders: FeedFolder[] = [],
): ManageRow[] {
  const latest = new Map<string, number>();
  const unseen = new Set<string>();
  for (const item of items) {
    if (item.status === 'ignored') continue;
    if (item.status === 'unseen') unseen.add(item.feedId);
    const ts = itemTime(item);
    if (ts > (latest.get(item.feedId) ?? -Infinity)) latest.set(item.feedId, ts);
  }
  const terms = termsOf(filters.q);
  const rows = feedsInScope(feeds, folders, scope, scope.kind === 'all' ? filters.folderIds : [])
    .filter(feed => hit(feed.title, terms))
    .map((feed): ManageRow => ({
      feed,
      folderId: feedFolderOf(feed, folders),
      latestAt: latest.get(feed.id) ?? null,
      hasUnseen: unseen.has(feed.id),
      health: feedHealth(feed),
    }))
    .filter(row => !filters.health || row.health === filters.health);

  const sign = sort.dir === 'asc' ? 1 : -1;
  const collator = new Intl.Collator('zh-Hans-CN');
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      let diff: number;
      if (sort.key === 'name') {
        diff = sign * collator.compare(a.row.feed.title, b.row.feed.title);
      } else {
        const la = a.row.latestAt, lb = b.row.latestAt;
        if (la === null || lb === null) diff = la !== null ? -1 : lb !== null ? 1 : 0;
        else diff = sign * (la - lb);
      }
      return diff || a.index - b.index;
    })
    .map(({ row }) => row);
}

/** 有消息的日子（本地日零点），日历上点小蓝点用。 */
export function itemDays(items: FeedItem[]): Set<number> {
  const days = new Set<number>();
  for (const item of items) {
    if (item.status !== 'ignored') days.add(startOfDay(itemTime(item)));
  }
  return days;
}

/**
 * 表格勾选：普通点击切换这一行；按住 Shift 点击时，从上一次点的那行（anchor）到这一行之间按可见顺序整段选上。
 * anchor 不在当前可见行里（换了筛选、那行没了）就退回普通切换。返回新的选择集合，不改入参。
 */
export function toggleRowSelection(
  order: string[], selected: ReadonlySet<string>, id: string, shift: boolean, anchor: string | null,
): Set<string> {
  const next = new Set(selected);
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (shift && from >= 0 && to >= 0) {
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(order[i]);
  } else if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}
