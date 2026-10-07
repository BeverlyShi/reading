/**
 * feed/feedTable.ts — 订阅表格的范围、筛选与成行（订阅页表格化方案 §二）。
 *
 * 订阅页按「范围」出内容：全部订阅源 / 某个主题（feed_folders 一行，null = 虚拟的「未分类」）。
 * 范围之上再叠一层筛选：时间（预设符号，或日历上点出来的本地日零点起止，含两头）、状态（全部 / 未看 / 已看）、
 * 搜索词（命中源名或消息标题）、主题多选（只在全部页出现）、订阅源多选。
 * 订阅源筛选为空时表格一行一个源（buildSourceRows）；非空时进「消息模式」：筛中的源的消息混排、按天分组
 * （messageItems / groupItemsByDay）。筛选里不在当前范围的源由 scopedFilters 剔掉，只在算的时候剔，不写回 store。
 *
 * 「已看」= 除 unseen 以外的可见状态（seen / saved / archived）；ignored 在所有列表里都隐藏。
 * 条目的「日」按 itemTime（published_at ?? fetched_at）落在本地哪一天算。
 *
 * 纯函数、不碰库也不碰 React，时区跟着运行环境走。
 */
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
  /** 订阅源多选；空数组 = 不筛（订阅源表格），非空 = 消息模式。 */
  feedIds: string[];
}

export interface FeedSort {
  key: 'time' | 'name';
  dir: 'asc' | 'desc';
}

/** 虚拟主题（folderId = null）的名字。 */
export const UNFILED_FOLDER_NAME = '未分类';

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

/** 默认筛选：今天、全部状态、不搜、不按主题筛、不按订阅源筛。 */
export function defaultFilters(): FeedFilters {
  return { time: 'today', status: 'all', q: '', folderIds: [], feedIds: [] };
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

/** 工具条上「重置 ×」出不出现：与默认筛选（今天 / 全部 / 无搜索 / 无主题 / 无订阅源）有任何不同就出现。 */
export function isDefaultFilters(filters: FeedFilters, now: number = Date.now()): boolean {
  return matchPreset(filters.time, now) === 'today'
    && filters.status === 'all'
    && !filters.q.trim()
    && filters.folderIds.length === 0
    && filters.feedIds.length === 0;
}

const PRESET_LABEL: Record<TimePreset, string> = {
  today: '今天', yesterday: '昨天', last7: '最近 7 天', all: '全部时间',
};

const monthDay = (ts: number) => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};

/** 时间筛选按钮上的徽标：预设报预设名，单日报「10月3日」，区间报「10月3日 – 10月5日」。 */
export function timeRangeLabel(time: TimeFilter, now: number = Date.now()): string {
  const preset = matchPreset(time, now);
  if (preset) return PRESET_LABEL[preset];
  const range = resolveTime(time, now);
  if (!range) return PRESET_LABEL.all;
  return range.from === range.to ? monthDay(range.from) : `${monthDay(range.from)} – ${monthDay(range.to)}`;
}

/** 表格「更新时间」列：今天 12:55 / 昨天 22:10 / 10月3日（与条目列表行尾同一口径）。 */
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

const needleOf = (q: string) => q.trim().toLowerCase();
const hit = (text: string, needle: string) => !needle || text.toLowerCase().includes(needle);

/**
 * 条目按时间 + 状态 + 搜索词（只认标题）筛，ignored 一律拿掉。保持入参顺序。
 * 源名命中的那一层由 buildSourceRows 自己处理（源名命中时它的消息不再按标题筛）。
 */
export function filterItems(items: FeedItem[], filters: FeedFilters, now: number = Date.now()): FeedItem[] {
  const needle = needleOf(filters.q);
  const range = resolveTime(filters.time, now);
  return items.filter(item =>
    item.status !== 'ignored'
    && inTimeRange(itemTime(item), range)
    && matchesStatus(item, filters.status)
    && hit(item.title, needle));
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

/** 订阅源表格的一行。 */
export interface SourceRow {
  feed: Feed;
  /** 所在主题（null = 未分类） */
  folderId: string | null;
  /** 在当前时间 + 状态 + 搜索下命中的消息，新 → 旧；第一条就是「消息」列显示的最新一条 */
  items: FeedItem[];
  latest: FeedItem | null;
  /** 这个源还有没看过的（不受筛选影响，红点用） */
  hasUnseen: boolean;
}

/**
 * 订阅源表格的行：每个范围内的源配上它命中的消息，再排序。
 *
 * - 源名命中搜索词时，它在时间 + 状态下的消息都算命中；否则只算标题命中的那些。
 * - 至少命中一条才成行；时间 = 全部时间且状态 = 全部时，没有消息的源（源名也得命中搜索词）照样成行。
 * - 排序：更新时间按最新一条比，没有消息的行不论升降都垫底；名称按中文排序规则比。
 */
export function buildSourceRows(
  feeds: Feed[],
  items: FeedItem[],
  scope: FeedScope,
  filters: FeedFilters,
  sort: FeedSort = DEFAULT_SORT,
  folders: FeedFolder[] = [],
  now: number = Date.now(),
): SourceRow[] {
  const scoped = feedsInScope(feeds, folders, scope, scope.kind === 'all' ? filters.folderIds : []);
  const byFeed = new Map<string, FeedItem[]>();
  for (const item of items) {
    const list = byFeed.get(item.feedId);
    if (list) list.push(item); else byFeed.set(item.feedId, [item]);
  }
  const needle = needleOf(filters.q);
  const noFilter = resolveTime(filters.time, now) === null && filters.status === 'all';

  const rows: SourceRow[] = [];
  for (const feed of scoped) {
    const own = byFeed.get(feed.id) ?? [];
    const nameHit = hit(feed.title, needle);
    const matched = sortItemsNewestFirst(filterItems(own, nameHit ? { ...filters, q: '' } : filters, now));
    if (!matched.length && !(noFilter && nameHit)) continue;
    rows.push({
      feed,
      folderId: feedFolderOf(feed, folders),
      items: matched,
      latest: matched[0] ?? null,
      hasUnseen: own.some(item => item.status === 'unseen'),
    });
  }

  const sign = sort.dir === 'asc' ? 1 : -1;
  const collator = new Intl.Collator('zh-Hans-CN');
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      let diff: number;
      if (sort.key === 'name') {
        diff = sign * collator.compare(a.row.feed.title, b.row.feed.title);
      } else {
        const la = a.row.latest, lb = b.row.latest;
        if (!la || !lb) diff = la ? -1 : lb ? 1 : 0;
        else diff = sign * (itemTime(la) - itemTime(lb));
      }
      return diff || a.index - b.index;
    })
    .map(({ row }) => row);
}

/** 消息表格按天分组的一组：day 是本地日零点。 */
export interface DayGroup {
  day: number;
  /** 分组行的粗体部分：今天 / 昨天 / 10月3日 */
  label: string;
  /** 跟在后面的灰字：今天、昨天带日期和星期（10月7日 周三），更早的只报星期（周六） */
  sub: string;
  items: FeedItem[];
}

const WEEKDAY = '日一二三四五六';

/** 分组行的说法：「今天 10月7日 周三 / 昨天 10月6日 周二 / 10月3日 周六」。 */
export function dayGroupLabel(day: number, now: number = Date.now()): { label: string; sub: string } {
  const today = startOfDay(now);
  const week = `周${WEEKDAY[new Date(day).getDay()]}`;
  if (day === today) return { label: '今天', sub: `${monthDay(day)} ${week}` };
  if (day === addDays(today, -1)) return { label: '昨天', sub: `${monthDay(day)} ${week}` };
  return { label: monthDay(day), sub: week };
}

/** 按 itemTime 落在本地哪一天分组，组与组内都新 → 旧。 */
export function groupItemsByDay(items: FeedItem[], now: number = Date.now()): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const item of sortItemsNewestFirst(items)) {
    const day = startOfDay(itemTime(item));
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, ...dayGroupLabel(day, now), items: [item] });
  }
  return groups;
}

/** 消息表格「更新时间」列：同一天的已经分在一组里，只报钟点 HH:MM。 */
export function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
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
    { id: null, name: UNFILED_FOLDER_NAME },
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

/** 订阅源筛选按钮上的徽标：1–2 个报源名，多于 2 个报「多个订阅源」；找不到名字的源不报。 */
export function feedFilterBadges(feedIds: string[], feeds: Feed[]): string[] {
  if (feedIds.length > 2) return ['多个订阅源'];
  return feedIds.flatMap(id => feeds.find(feed => feed.id === id)?.title ?? []);
}

/**
 * 消息模式的消息：筛中的源（feedIds，已剔过失效的）在时间 + 状态 + 搜索下命中的，多源混排、新 → 旧；ignored 一律拿掉。
 * 搜索命中消息标题或源名——源名命中时这个源在时间 + 状态下的消息都算命中（与订阅源表格同一口径）。
 */
export function messageItems(
  feeds: Feed[], items: FeedItem[], feedIds: string[], filters: FeedFilters, now: number = Date.now(),
): FeedItem[] {
  const needle = needleOf(filters.q);
  const wanted = new Set(feedIds);
  const nameHit = new Set(feeds.filter(feed => wanted.has(feed.id) && hit(feed.title, needle)).map(feed => feed.id));
  const loose = { ...filters, q: '' };
  return sortItemsNewestFirst(items.filter(item =>
    wanted.has(item.feedId) && filterItems([item], nameHit.has(item.feedId) ? loose : filters, now).length > 0));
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
 * 正文页「上一篇 / 下一篇」的范围：就是刚才那一页的可见顺序，新 → 旧。消息模式是筛中的源按时间 + 搜索筛过的消息
 * （与表格同一份混排顺序）；订阅源表格是范围内按时间 + 搜索 + 主题筛过的消息。
 * 故意不按状态筛——打开即已看，按「未看」筛着时刚读的那条会立刻掉出范围，翻篇就断了。
 */
export function readingRange(
  feeds: Feed[], items: FeedItem[], scope: FeedScope, filters: FeedFilters, folders: FeedFolder[] = [],
  now: number = Date.now(),
): FeedItem[] {
  const active = activeFeedIds(feeds, folders, scope, filters);
  if (active.length) return messageItems(feeds, items, active, { ...filters, status: 'all' }, now);
  const rows = buildSourceRows(feeds, items, scope, { ...filters, status: 'all' }, DEFAULT_SORT, folders, now);
  return sortItemsNewestFirst(rows.flatMap(row => row.items));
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

/** 分组行的勾选框：这一组全选着就整组取消，否则整组补选上。返回新的选择集合，不改入参。 */
export function toggleGroupSelection(selected: ReadonlySet<string>, ids: string[]): Set<string> {
  const next = new Set(selected);
  const all = ids.length > 0 && ids.every(id => next.has(id));
  for (const id of ids) {
    if (all) next.delete(id); else next.add(id);
  }
  return next;
}
