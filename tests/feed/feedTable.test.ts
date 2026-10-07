/**
 * 订阅表格 · 范围、筛选与成行
 *
 * 覆盖：时间预设与徽标、更新时间说法、默认筛选判定、条目筛选（时间含两头 / 未看已看 / 标题搜索 / ignored 隐藏）、
 * 范围内的源（主题 / 未分类 / 指向已删主题 / 主题多选）、成行规则（源名命中、全部时间 + 全部状态时空源也成行）、
 * 两种排序（空行垫底）、翻篇范围（不按状态筛）、有消息的日子；预设存符号、用时按当前时间解析（跨午夜不过期）；
 * 勾选（Shift 连选一段）；订阅源筛选（失效的源剔掉、选项范围与分组、徽标、点源名替换筛选）、
 * 消息模式的消息（多源混排、源名命中搜索）、动态列表（范围 / 订阅源筛选 / 不认主题筛选 / 搜索标题摘要源名）与翻篇范围、
 * 发布时间说法（今天 / 昨天 / 日期 / 跨年带年份）。
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  activeFeedIds, addDays, buildSourceRows, defaultFilters, feedFilterBadges, feedFilterOptions, feedFolderOf,
  feedsInScope, filterItems, focusFeedState, formatPublishedAt, formatUpdatedAt, isDefaultFilters, itemDays,
  matchPreset, messageItems, presetRange, readingRange, resolveTime, scopedFilters, streamItems, timeRangeLabel, toggleRowSelection,
  type FeedFilters,
} from '../../src/services/feed/feedTable';
import { startOfDay } from '../../src/services/feed/itemTime';
import type { Feed, FeedFolder, FeedItem } from '../../src/services/feed/types';

const NOW = new Date(2026, 9, 7, 15, 0).getTime(); // 2026-10-07 15:00 本地时区
const at = (date: number, h = 9, m = 0) => new Date(2026, 9, date, h, m).getTime();
const day = (date: number) => startOfDay(at(date));

const feed = (id: string, title: string, folderId: string | null = null, patch: Partial<Feed> = {}): Feed => ({
  id, title, url: `https://${id}.example.com/feed`, siteUrl: null, iconDataUrl: null, intervalMin: 60,
  enabled: true, etag: null, lastModified: null, lastFetchedAt: null, lastError: null, failCount: 0, folderId, createdAt: 0,
  ...patch,
});
const item = (id: string, feedId: string, publishedAt: number | null, status: FeedItem['status'] = 'seen', title = id): FeedItem => ({
  id, feedId, guid: id, title, link: null, summary: null, contentHtml: null,
  publishedAt, fetchedAt: publishedAt ?? NOW, status, savedBookId: null,
});
const folder = (id: string, name: string): FeedFolder => ({ id, name, sortOrder: 0, createdAt: 0 });

const filters = (patch: Partial<FeedFilters> = {}): FeedFilters => ({ ...defaultFilters(), ...patch });
const ids = (list: Array<{ id: string }>) => list.map(x => x.id);

// 预设在用的时候才按当前时间解析：把「现在」钉在 NOW
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

describe('时间范围', () => {
  it('四个预设：今天 / 昨天 / 最近 7 天（含今天）/ 全部时间 = null', () => {
    expect(presetRange('today', NOW)).toEqual({ from: day(7), to: day(7) });
    expect(presetRange('yesterday', NOW)).toEqual({ from: day(6), to: day(6) });
    expect(presetRange('last7', NOW)).toEqual({ from: day(1), to: day(7) });
    expect(presetRange('all', NOW)).toBeNull();
  });

  it('默认筛选存的是符号「今天」，按用的时候的当前时间解析：跨了午夜仍是新的今天', () => {
    const f = defaultFilters();
    expect(f.time).toBe('today');
    expect(resolveTime(f.time, NOW)).toEqual({ from: day(7), to: day(7) });
    const nextDay = at(8, 0, 5);
    expect(resolveTime(f.time, nextDay)).toEqual({ from: day(8), to: day(8) });
    expect(timeRangeLabel(f.time, nextDay)).toBe('今天');
    expect(isDefaultFilters(f, nextDay)).toBe(true);
    const items = [item('old', 'a', at(7, 10)), item('new', 'a', at(8, 0, 1))];
    expect(ids(filterItems(items, f, nextDay))).toEqual(['new']);
    // 日历上点出来的具体日子不随时间漂
    expect(resolveTime({ from: day(3), to: day(3) }, nextDay)).toEqual({ from: day(3), to: day(3) });
  });

  it('addDays 跨月按日历日算', () => {
    expect(addDays(day(1), -1)).toBe(startOfDay(new Date(2026, 8, 30).getTime()));
  });

  it('徽标：预设报名字，单日报日期，区间用「–」连起来', () => {
    expect(timeRangeLabel('today', NOW)).toBe('今天');
    expect(timeRangeLabel('yesterday', NOW)).toBe('昨天');
    expect(timeRangeLabel('last7', NOW)).toBe('最近 7 天');
    expect(timeRangeLabel('all', NOW)).toBe('全部时间');
    // 日历上点出来的起止恰好等于某个预设，也报预设名
    expect(timeRangeLabel(presetRange('today', NOW)!, NOW)).toBe('今天');
    expect(matchPreset(presetRange('last7', NOW)!, NOW)).toBe('last7');
    expect(timeRangeLabel({ from: day(3), to: day(3) }, NOW)).toBe('10月3日');
    expect(timeRangeLabel({ from: day(3), to: day(5) }, NOW)).toBe('10月3日 – 10月5日');
    expect(matchPreset({ from: day(3), to: day(5) }, NOW)).toBeNull();
  });

  it('更新时间：今天 / 昨天带钟点，再远只报日期', () => {
    expect(formatUpdatedAt(at(7, 12, 55), NOW)).toBe('今天 12:55');
    expect(formatUpdatedAt(at(6, 22, 10), NOW)).toBe('昨天 22:10');
    expect(formatUpdatedAt(at(3, 8, 0), NOW)).toBe('10月3日');
  });

  it('默认筛选 = 今天 / 全部 / 无搜索 / 无主题；任何一项不同都不算默认', () => {
    expect(isDefaultFilters(filters(), NOW)).toBe(true);
    expect(isDefaultFilters(filters({ q: '  ' }), NOW)).toBe(true);
    expect(isDefaultFilters(filters({ time: 'all' }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ status: 'unseen' }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ q: 'ai' }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ folderIds: [null] }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ feedIds: ['a'] }), NOW)).toBe(false);
  });
});

describe('filterItems', () => {
  const items = [
    item('t1', 'a', at(7, 0, 1), 'unseen', 'Claude 新版本'),
    item('t2', 'a', at(7, 23, 59), 'saved'),
    item('y1', 'a', at(6, 23, 59), 'archived'),
    item('o1', 'a', at(3), 'seen'),
    item('ig', 'a', at(7), 'ignored'),
    item('np', 'a', null, 'unseen'),
  ];

  it('时间按本地日、含两头；没有发布时间按到达时间', () => {
    expect(ids(filterItems(items, filters()))).toEqual(['t1', 't2', 'np']);
    expect(ids(filterItems(items, filters({ time: { from: day(3), to: day(6) } })))).toEqual(['y1', 'o1']);
  });

  it('ignored 一律隐藏，全部时间也不出来', () => {
    expect(ids(filterItems(items, filters({ time: 'all' })))).not.toContain('ig');
  });

  it('未看 = unseen；已看 = 其余可见状态（含 saved / archived）', () => {
    expect(ids(filterItems(items, filters({ time: 'all', status: 'unseen' })))).toEqual(['t1', 'np']);
    expect(ids(filterItems(items, filters({ time: 'all', status: 'seen' })))).toEqual(['t2', 'y1', 'o1']);
  });

  it('搜索只认标题，大小写不敏感', () => {
    expect(ids(filterItems(items, filters({ q: 'claude' })))).toEqual(['t1']);
  });
});

describe('范围里的源', () => {
  const folders = [folder('ai', 'AI 前沿')];
  const feeds = [feed('a', '甲', 'ai'), feed('b', '乙', null), feed('c', '丙', 'gone')];

  it('指向已删主题的按未分类算', () => {
    expect(feedFolderOf(feeds[2], folders)).toBeNull();
    expect(feedFolderOf(feeds[0], folders)).toBe('ai');
  });

  it('全部 / 主题 / 未分类；全部页再叠主题多选', () => {
    expect(ids(feedsInScope(feeds, folders, { kind: 'all' }))).toEqual(['a', 'b', 'c']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'folder', folderId: 'ai' }))).toEqual(['a']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'folder', folderId: null }))).toEqual(['b', 'c']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'all' }, [null]))).toEqual(['b', 'c']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'all' }, ['ai', null]))).toEqual(['a', 'b', 'c']);
  });
});

describe('buildSourceRows', () => {
  const folders = [folder('ai', 'AI 前沿')];
  const feeds = [
    feed('a', 'Anthropic', 'ai'),
    feed('b', 'Bloomberg', null, { enabled: false }),
    feed('c', 'Cnn', null),
  ];
  const items = [
    item('a1', 'a', at(7, 10), 'unseen', '可解释性'),
    item('a2', 'a', at(7, 8), 'seen', '模型发布'),
    item('a3', 'a', at(3), 'seen'),
    item('b1', 'b', at(7, 12), 'seen', 'Markets'),
    item('b2', 'b', at(5), 'unseen'),
  ];
  const rowIds = (rows: ReturnType<typeof buildSourceRows>) => rows.map(row => row.feed.id);

  it('至少命中一条才成行；命中的消息新 → 旧，最新一条做「消息」列；红点不受筛选影响', () => {
    const rows = buildSourceRows(feeds, items, { kind: 'all' }, filters(), undefined, folders);
    expect(rowIds(rows)).toEqual(['b', 'a']);
    const [b, a] = rows;
    expect(ids(a.items)).toEqual(['a1', 'a2']);
    expect(a.latest?.id).toBe('a1');
    expect(a.folderId).toBe('ai');
    expect(b.hasUnseen).toBe(true);
    expect(b.folderId).toBeNull();
  });

  it('全部时间 + 全部状态：没有消息的源也成行，排在最后', () => {
    const rows = buildSourceRows(feeds, items, { kind: 'all' }, filters({ time: 'all' }), undefined, folders);
    expect(rowIds(rows)).toEqual(['b', 'a', 'c']);
    expect(rows[2].latest).toBeNull();
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, filters({ time: 'all', status: 'seen' }), undefined, folders)))
      .toEqual(['b', 'a']);
  });

  it('搜索：源名命中时它的消息都算；否则只算标题命中的', () => {
    const byName = buildSourceRows(feeds, items, { kind: 'all' }, filters({ q: 'anthro' }), undefined, folders);
    expect(rowIds(byName)).toEqual(['a']);
    expect(ids(byName[0].items)).toEqual(['a1', 'a2']);
    const byTitle = buildSourceRows(feeds, items, { kind: 'all' }, filters({ q: '模型' }), undefined, folders);
    expect(rowIds(byTitle)).toEqual(['a']);
    expect(ids(byTitle[0].items)).toEqual(['a2']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, filters({ time: 'all', q: 'cnn' }), undefined, folders)))
      .toEqual(['c']);
  });

  it('主题范围与全部页的主题多选（多选只在全部页生效）', () => {
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'folder', folderId: 'ai' }, filters(), undefined, folders))).toEqual(['a']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, filters({ folderIds: ['ai'] }), undefined, folders))).toEqual(['a']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'folder', folderId: null }, filters({ folderIds: ['ai'] }), undefined, folders)))
      .toEqual(['b']);
  });

  it('排序：更新时间升降（空行都垫底）、名称升降', () => {
    const all = filters({ time: 'all' });
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, all, { key: 'time', dir: 'asc' }, folders))).toEqual(['a', 'b', 'c']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, all, { key: 'name', dir: 'asc' }, folders))).toEqual(['a', 'b', 'c']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, all, { key: 'name', dir: 'desc' }, folders))).toEqual(['c', 'b', 'a']);
  });
});

describe('streamItems', () => {
  const feeds = [feed('a', '甲', 'f1'), feed('b', '乙'), feed('c', '丙', 'gone')];
  const folders = [folder('f1', '博客')];
  const items = [
    item('a1', 'a', at(7, 10), 'unseen'),
    { ...item('b1', 'b', at(7, 12), 'seen'), summary: '摘要里有关键词' },
    item('c1', 'c', at(7, 8), 'saved'),
    item('a0', 'a', at(3), 'seen'),
    item('ig', 'a', at(7, 11), 'ignored'),
  ];
  const all = { kind: 'all' } as const;

  it('概览：范围内全部源混排、新 → 旧，默认只看今天，ignored 拿掉', () => {
    expect(ids(streamItems(feeds, items, all, filters(), folders))).toEqual(['b1', 'a1', 'c1']);
    expect(ids(streamItems(feeds, items, all, filters({ time: 'all' }), folders))).toEqual(['b1', 'a1', 'c1', 'a0']);
  });

  it('主题范围：只要这个主题的源；指向已删主题的源算未分类', () => {
    expect(ids(streamItems(feeds, items, { kind: 'folder', folderId: 'f1' }, filters({ time: 'all' }), folders))).toEqual(['a1', 'a0']);
    expect(ids(streamItems(feeds, items, { kind: 'folder', folderId: null }, filters(), folders))).toEqual(['b1', 'c1']);
  });

  it('不认主题多选（侧栏管范围）', () => {
    expect(ids(streamItems(feeds, items, all, filters({ folderIds: ['f1'] }), folders))).toEqual(['b1', 'a1', 'c1']);
  });

  it('订阅源筛选：只留筛中的源；不在范围里的剔掉，剔光了就是不筛', () => {
    expect(ids(streamItems(feeds, items, all, filters({ feedIds: ['a'], time: 'all' }), folders))).toEqual(['a1', 'a0']);
    expect(ids(streamItems(feeds, items, { kind: 'folder', folderId: 'f1' }, filters({ feedIds: ['b'] }), folders))).toEqual(['a1']);
  });

  it('状态：未看 / 已看（saved 算已看）', () => {
    expect(ids(streamItems(feeds, items, all, filters({ status: 'unseen' }), folders))).toEqual(['a1']);
    expect(ids(streamItems(feeds, items, all, filters({ status: 'seen' }), folders))).toEqual(['b1', 'c1']);
  });

  it('搜索命中标题、摘要或源名（源名命中时这个源的都算）', () => {
    expect(ids(streamItems(feeds, items, all, filters({ q: 'A1' }), folders))).toEqual(['a1']);
    expect(ids(streamItems(feeds, items, all, filters({ q: '关键词' }), folders))).toEqual(['b1']);
    expect(ids(streamItems(feeds, items, all, filters({ q: '甲', time: 'all' }), folders))).toEqual(['a1', 'a0']);
  });
});

describe('readingRange', () => {
  const feeds = [feed('a', '甲'), feed('b', '乙')];
  const items = [
    item('a1', 'a', at(7, 10), 'seen'),
    item('b1', 'b', at(7, 12), 'unseen'),
    item('a0', 'a', at(3), 'seen'),
    item('ig', 'a', at(7, 11), 'ignored'),
  ];

  it('与动态列表同一顺序：按时间 / 搜索筛、不按状态筛，新 → 旧', () => {
    expect(ids(readingRange(feeds, items, { kind: 'all' }, filters({ status: 'unseen' })))).toEqual(['b1', 'a1']);
  });

  it('筛了订阅源：筛中的源按时间 / 搜索筛（不按状态筛、ignored 除外），多源混排、新 → 旧', () => {
    const all = { kind: 'all' } as const;
    expect(ids(readingRange(feeds, items, all, filters({ feedIds: ['a'] })))).toEqual(['a1']);
    expect(ids(readingRange(feeds, items, all, filters({ feedIds: ['a'], time: 'all', status: 'unseen' })))).toEqual(['a1', 'a0']);
    expect(ids(readingRange(feeds, items, all, filters({ feedIds: ['a'], time: 'all', q: 'A0' })))).toEqual(['a0']);
    expect(ids(readingRange(feeds, items, all, filters({ feedIds: ['a', 'b'], time: 'all' })))).toEqual(['b1', 'a1', 'a0']);
  });

  it('筛选里的源都不在范围里（被删了）就当没筛', () => {
    expect(ids(readingRange(feeds, items, { kind: 'all' }, filters({ feedIds: ['gone'] })))).toEqual(['b1', 'a1']);
  });
});

describe('itemDays', () => {
  it('有消息的本地日，ignored 不算', () => {
    const days = itemDays([item('x', 'a', at(7, 23)), item('y', 'a', at(3)), item('z', 'a', at(5), 'ignored')]);
    expect([...days].sort()).toEqual([day(3), day(7)]);
  });
});

describe('toggleRowSelection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  const sorted = (set: Set<string>) => [...set].sort();

  it('普通点击切换这一行', () => {
    expect(sorted(toggleRowSelection(order, new Set(), 'b', false, null))).toEqual(['b']);
    expect(sorted(toggleRowSelection(order, new Set(['b']), 'b', false, 'b'))).toEqual([]);
  });

  it('Shift 点击：从上一次点的那行到这一行按可见顺序整段选上（往上往下都行）', () => {
    expect(sorted(toggleRowSelection(order, new Set(['b']), 'd', true, 'b'))).toEqual(['b', 'c', 'd']);
    expect(sorted(toggleRowSelection(order, new Set(['d']), 'a', true, 'd'))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('起点不在可见行里（没点过、或那行没了）就退回普通切换', () => {
    expect(sorted(toggleRowSelection(order, new Set(), 'c', true, null))).toEqual(['c']);
    expect(sorted(toggleRowSelection(order, new Set(), 'c', true, 'gone'))).toEqual(['c']);
  });

  it('不改入参', () => {
    const before = new Set(['a']);
    toggleRowSelection(order, before, 'c', true, 'a');
    expect([...before]).toEqual(['a']);
  });
});

describe('订阅源筛选', () => {
  const folders = [folder('ai', 'AI 前沿'), folder('dev', '开发')];
  const feeds = [feed('a', '甲', 'ai'), feed('b', '乙', null), feed('c', '丙', 'dev'), feed('d', '丁', 'ai'), feed('e', '戊', 'gone')];

  it('activeFeedIds：只留当前范围（全部页再叠主题筛选）里的源，保持点选顺序', () => {
    expect(activeFeedIds(feeds, folders, { kind: 'all' }, filters({ feedIds: ['c', 'a', 'gone'] }))).toEqual(['c', 'a']);
    expect(activeFeedIds(feeds, folders, { kind: 'folder', folderId: 'ai' }, filters({ feedIds: ['c', 'a'] }))).toEqual(['a']);
    expect(activeFeedIds(feeds, folders, { kind: 'folder', folderId: null }, filters({ feedIds: ['e', 'a'] }))).toEqual(['e']);
    expect(activeFeedIds(feeds, folders, { kind: 'all' }, filters({ feedIds: ['c', 'a'], folderIds: ['ai'] }))).toEqual(['a']);
    // 主题页不认（只在全部页出现的）主题筛选
    expect(activeFeedIds(feeds, folders, { kind: 'folder', folderId: 'dev' }, filters({ feedIds: ['c'], folderIds: ['ai'] }))).toEqual(['c']);
  });

  it('scopedFilters：没有要剔的就原样返回同一个对象，有就换一份新的，不改入参', () => {
    const kept = filters({ feedIds: ['a'] });
    expect(scopedFilters(feeds, folders, { kind: 'all' }, kept)).toBe(kept);
    const stale = filters({ feedIds: ['a', 'gone'] });
    const next = scopedFilters(feeds, folders, { kind: 'all' }, stale);
    expect(next.feedIds).toEqual(['a']);
    expect(stale.feedIds).toEqual(['a', 'gone']);
    // 源列表还没读进来时剔空，但不写回
    expect(scopedFilters([], folders, { kind: 'all' }, kept).feedIds).toEqual([]);
  });

  it('feedFilterOptions：全部页按主题分组（侧栏顺序，未分类最后、含指向已删主题的），空组不列', () => {
    const groups = feedFilterOptions(feeds, folders, { kind: 'all' });
    expect(groups.map(g => [g.folderId, g.name, ids(g.feeds)])).toEqual([
      ['ai', 'AI 前沿', ['a', 'd']], ['dev', '开发', ['c']], [null, '未分类', ['b', 'e']],
    ]);
    expect(feedFilterOptions([feed('a', '甲', 'ai')], folders, { kind: 'all' }).map(g => g.folderId)).toEqual(['ai']);
  });

  it('feedFilterOptions：全部页有主题筛选只列筛中的主题；主题页只有这个主题一组', () => {
    expect(feedFilterOptions(feeds, folders, { kind: 'all' }, [null, 'dev']).map(g => g.folderId)).toEqual(['dev', null]);
    expect(feedFilterOptions(feeds, folders, { kind: 'folder', folderId: 'ai' }).map(g => ids(g.feeds))).toEqual([['a', 'd']]);
    expect(feedFilterOptions(feeds, folders, { kind: 'folder', folderId: null }).map(g => ids(g.feeds))).toEqual([['b', 'e']]);
  });

  it('feedFilterBadges：1–2 个报源名，多于 2 个报「多个订阅源」', () => {
    expect(feedFilterBadges([], feeds)).toEqual([]);
    expect(feedFilterBadges(['a'], feeds)).toEqual(['甲']);
    expect(feedFilterBadges(['c', 'a'], feeds)).toEqual(['丙', '甲']);
    expect(feedFilterBadges(['a', 'b', 'c'], feeds)).toEqual(['多个订阅源']);
  });

  it('focusFeedState：替换成只有它；范围装得下就不换范围、保留搜索', () => {
    const f = filters({ feedIds: ['c', 'd'], q: 'x', status: 'unseen' });
    expect(focusFeedState({ kind: 'all' }, f, 'a', feeds, folders))
      .toEqual({ scope: { kind: 'all' }, filters: { ...f, feedIds: ['a'] } });
    expect(focusFeedState({ kind: 'folder', folderId: 'ai' }, f, 'a', feeds, folders))
      .toEqual({ scope: { kind: 'folder', folderId: 'ai' }, filters: { ...f, feedIds: ['a'] } });
  });

  it('focusFeedState：停在别的主题页就换到它所在的主题（清搜索与主题筛选）；全部页的主题筛选筛掉了它就清主题筛选', () => {
    const f = filters({ q: 'x', folderIds: ['dev'] });
    expect(focusFeedState({ kind: 'folder', folderId: 'dev' }, f, 'e', feeds, folders))
      .toEqual({ scope: { kind: 'folder', folderId: null }, filters: { ...f, q: '', folderIds: [], feedIds: ['e'] } });
    expect(focusFeedState({ kind: 'all' }, f, 'a', feeds, folders))
      .toEqual({ scope: { kind: 'all' }, filters: { ...f, folderIds: [], feedIds: ['a'] } });
    expect(focusFeedState({ kind: 'all' }, f, 'c', feeds, folders).filters.folderIds).toEqual(['dev']);
    // 源还没读进来：只改订阅源筛选
    expect(focusFeedState({ kind: 'folder', folderId: 'dev' }, f, 'x', feeds, folders))
      .toEqual({ scope: { kind: 'folder', folderId: 'dev' }, filters: { ...f, feedIds: ['x'] } });
  });
});

describe('消息模式', () => {
  const items = [
    item('a3', 'a', at(3, 8), 'seen', '旧闻'),
    item('a7', 'a', at(7, 10), 'unseen', '今天的'),
    item('a7b', 'a', at(7, 12, 30), 'saved', '今天中午'),
    item('a6', 'a', at(6, 23, 59), 'archived', '昨晚'),
    item('ig', 'a', at(7, 11), 'ignored'),
    item('b7', 'b', at(7, 9)),
  ];

  const feeds = [feed('a', '甲'), feed('b', '乙报')];

  it('messageItems：只要筛中的源，按时间 + 状态 + 标题筛，ignored 拿掉，新 → 旧', () => {
    expect(ids(messageItems(feeds, items, ['a'], filters()))).toEqual(['a7b', 'a7']);
    expect(ids(messageItems(feeds, items, ['a'], filters({ time: 'all' })))).toEqual(['a7b', 'a7', 'a6', 'a3']);
    expect(ids(messageItems(feeds, items, ['a'], filters({ time: 'all', status: 'seen' })))).toEqual(['a7b', 'a6', 'a3']);
    expect(ids(messageItems(feeds, items, ['a'], filters({ time: 'all', q: '今天' })))).toEqual(['a7b', 'a7']);
  });

  it('messageItems：多个源按时间混排；搜索命中源名时这个源在时间 + 状态下的都算', () => {
    expect(ids(messageItems(feeds, items, ['a', 'b'], filters()))).toEqual(['a7b', 'a7', 'b7']);
    expect(ids(messageItems(feeds, items, ['a', 'b'], filters({ q: '乙' })))).toEqual(['b7']);
    expect(ids(messageItems(feeds, items, ['a', 'b'], filters({ q: '乙', status: 'unseen' })))).toEqual([]);
    expect(ids(messageItems(feeds, items, ['a', 'b'], filters({ q: '中午' })))).toEqual(['a7b']);
  });

  it('formatPublishedAt：今天 / 昨天带钟点，更早报「M月D日 HH:MM」', () => {
    expect(formatPublishedAt(at(7, 12, 55), NOW)).toBe('今天 12:55');
    expect(formatPublishedAt(at(7, 0, 0), NOW)).toBe('今天 00:00');
    expect(formatPublishedAt(at(6, 14, 28), NOW)).toBe('昨天 14:28');
    expect(formatPublishedAt(at(6, 23, 59), NOW)).toBe('昨天 23:59');
    expect(formatPublishedAt(at(3, 16, 45), NOW)).toBe('10月3日 16:45');
    expect(formatPublishedAt(new Date(2026, 0, 1, 9, 5).getTime(), NOW)).toBe('1月1日 09:05');
  });

  it('formatPublishedAt：不在今年的带年份；跨年时 1月1日 的「昨天」仍是昨天', () => {
    expect(formatPublishedAt(new Date(2025, 11, 3, 16, 45).getTime(), NOW)).toBe('2025年12月3日 16:45');
    const newYear = new Date(2027, 0, 1, 10, 0).getTime();
    expect(formatPublishedAt(new Date(2026, 11, 31, 22, 10).getTime(), newYear)).toBe('昨天 22:10');
    expect(formatPublishedAt(new Date(2026, 11, 30, 22, 10).getTime(), newYear)).toBe('2026年12月30日 22:10');
  });

  it('formatPublishedAt：未来的时间照日历日报', () => {
    expect(formatPublishedAt(at(8, 9, 0), NOW)).toBe('10月8日 09:00');
  });
});
