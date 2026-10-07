/**
 * 订阅表格 · 范围、筛选与成行
 *
 * 覆盖：时间预设与徽标、更新时间说法、默认筛选判定、条目筛选（时间含两头 / 未看已看 / 标题搜索 / ignored 隐藏）、
 * 范围内的源（主题 / 未分类 / 指向已删主题 / 主题多选）、成行规则（源名命中、全部时间 + 全部状态时空源也成行）、
 * 两种排序（空行垫底）、翻篇范围（不按状态筛）、有消息的日子。
 */
import { describe, it, expect } from 'vitest';
import {
  addDays, buildSourceRows, defaultFilters, feedFolderOf, feedsInScope, filterItems, formatUpdatedAt,
  isDefaultFilters, itemDays, matchPreset, presetRange, readingRange, timeRangeLabel,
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

const filters = (patch: Partial<FeedFilters> = {}): FeedFilters => ({ ...defaultFilters(NOW), ...patch });
const ids = (list: Array<{ id: string }>) => list.map(x => x.id);

describe('时间范围', () => {
  it('四个预设：今天 / 昨天 / 最近 7 天（含今天）/ 全部时间 = null', () => {
    expect(presetRange('today', NOW)).toEqual({ from: day(7), to: day(7) });
    expect(presetRange('yesterday', NOW)).toEqual({ from: day(6), to: day(6) });
    expect(presetRange('week', NOW)).toEqual({ from: day(1), to: day(7) });
    expect(presetRange('all', NOW)).toBeNull();
  });

  it('addDays 跨月按日历日算', () => {
    expect(addDays(day(1), -1)).toBe(startOfDay(new Date(2026, 8, 30).getTime()));
  });

  it('徽标：预设报名字，单日报日期，区间用「–」连起来', () => {
    expect(timeRangeLabel(presetRange('today', NOW), NOW)).toBe('今天');
    expect(timeRangeLabel(presetRange('yesterday', NOW), NOW)).toBe('昨天');
    expect(timeRangeLabel(presetRange('week', NOW), NOW)).toBe('最近 7 天');
    expect(timeRangeLabel(null, NOW)).toBe('全部时间');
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
    expect(isDefaultFilters(filters({ time: null }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ status: 'unseen' }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ q: 'ai' }), NOW)).toBe(false);
    expect(isDefaultFilters(filters({ folderIds: [null] }), NOW)).toBe(false);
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
    expect(ids(filterItems(items, filters({ time: null })))).not.toContain('ig');
  });

  it('未看 = unseen；已看 = 其余可见状态（含 saved / archived）', () => {
    expect(ids(filterItems(items, filters({ time: null, status: 'unseen' })))).toEqual(['t1', 'np']);
    expect(ids(filterItems(items, filters({ time: null, status: 'seen' })))).toEqual(['t2', 'y1', 'o1']);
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

  it('全部 / 主题 / 未分类 / 单个源；全部页再叠主题多选', () => {
    expect(ids(feedsInScope(feeds, folders, { kind: 'all' }))).toEqual(['a', 'b', 'c']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'folder', folderId: 'ai' }))).toEqual(['a']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'folder', folderId: null }))).toEqual(['b', 'c']);
    expect(ids(feedsInScope(feeds, folders, { kind: 'feed', feedId: 'b' }))).toEqual(['b']);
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
    const rows = buildSourceRows(feeds, items, { kind: 'all' }, filters({ time: null }), undefined, folders);
    expect(rowIds(rows)).toEqual(['b', 'a', 'c']);
    expect(rows[2].latest).toBeNull();
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, filters({ time: null, status: 'seen' }), undefined, folders)))
      .toEqual(['b', 'a']);
  });

  it('搜索：源名命中时它的消息都算；否则只算标题命中的', () => {
    const byName = buildSourceRows(feeds, items, { kind: 'all' }, filters({ q: 'anthro' }), undefined, folders);
    expect(rowIds(byName)).toEqual(['a']);
    expect(ids(byName[0].items)).toEqual(['a1', 'a2']);
    const byTitle = buildSourceRows(feeds, items, { kind: 'all' }, filters({ q: '模型' }), undefined, folders);
    expect(rowIds(byTitle)).toEqual(['a']);
    expect(ids(byTitle[0].items)).toEqual(['a2']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, filters({ time: null, q: 'cnn' }), undefined, folders)))
      .toEqual(['c']);
  });

  it('主题范围与全部页的主题多选（多选只在全部页生效）', () => {
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'folder', folderId: 'ai' }, filters(), undefined, folders))).toEqual(['a']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, filters({ folderIds: ['ai'] }), undefined, folders))).toEqual(['a']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'folder', folderId: null }, filters({ folderIds: ['ai'] }), undefined, folders)))
      .toEqual(['b']);
  });

  it('排序：更新时间升降（空行都垫底）、名称升降', () => {
    const all = filters({ time: null });
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, all, { key: 'time', dir: 'asc' }, folders))).toEqual(['a', 'b', 'c']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, all, { key: 'name', dir: 'asc' }, folders))).toEqual(['a', 'b', 'c']);
    expect(rowIds(buildSourceRows(feeds, items, { kind: 'all' }, all, { key: 'name', dir: 'desc' }, folders))).toEqual(['c', 'b', 'a']);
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

  it('表格范围：按时间 / 搜索筛、不按状态筛，新 → 旧', () => {
    expect(ids(readingRange(feeds, items, { kind: 'all' }, filters({ status: 'unseen' })))).toEqual(['b1', 'a1']);
  });

  it('订阅源页：这个源的全部消息（ignored 除外）', () => {
    expect(ids(readingRange(feeds, items, { kind: 'feed', feedId: 'a' }, filters()))).toEqual(['a1', 'a0']);
  });
});

describe('itemDays', () => {
  it('有消息的本地日，ignored 不算', () => {
    const days = itemDays([item('x', 'a', at(7, 23)), item('y', 'a', at(3)), item('z', 'a', at(5), 'ignored')]);
    expect([...days].sort()).toEqual([day(3), day(7)]);
  });
});
