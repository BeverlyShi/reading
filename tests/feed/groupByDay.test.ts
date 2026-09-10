/**
 * 收件箱 · 日期分组
 *
 * 覆盖：三组的边界（当天零点 / 前一天零点）、组内倒序、空组不出现、
 * 没有 publishedAt 时退回 fetchedAt、未来时间归到今天。
 */
import { describe, it, expect } from 'vitest';
import { groupItemsByDay, itemTime, startOfDay } from '../../src/services/feed/groupByDay';
import type { FeedItem } from '../../src/services/feed/types';

const NOW = new Date(2026, 8, 10, 15, 30).getTime(); // 2026-09-10 15:30 本地时区
const DAY = 24 * 60 * 60 * 1000;

function makeItem(id: string, publishedAt: number | null, fetchedAt = NOW): FeedItem {
  return {
    id, feedId: 'f1', guid: id, title: id, link: null, summary: null, contentHtml: null,
    publishedAt, fetchedAt, status: 'unseen', savedBookId: null,
  };
}

describe('startOfDay', () => {
  it('落在本地时区当天零点', () => {
    expect(new Date(startOfDay(NOW)).getHours()).toBe(0);
    expect(startOfDay(NOW)).toBeLessThanOrEqual(NOW);
    expect(NOW - startOfDay(NOW)).toBeLessThan(DAY);
  });
});

describe('itemTime', () => {
  it('没有发布时间就用到达时间', () => {
    expect(itemTime(makeItem('a', null, 123))).toBe(123);
    expect(itemTime(makeItem('b', 456, 123))).toBe(456);
  });
});

describe('groupItemsByDay', () => {
  it('按今天 / 昨天 / 更早分三组，组内倒序', () => {
    const groups = groupItemsByDay([
      makeItem('早上', startOfDay(NOW) + 3600_000),
      makeItem('刚刚', NOW - 60_000),
      makeItem('昨晚', startOfDay(NOW) - 3600_000),
      makeItem('上周', NOW - 7 * DAY),
    ], NOW);

    expect(groups.map(g => g.label)).toEqual(['今天', '昨天', '更早']);
    expect(groups[0].items.map(i => i.id)).toEqual(['刚刚', '早上']);
    expect(groups[1].items.map(i => i.id)).toEqual(['昨晚']);
    expect(groups[2].items.map(i => i.id)).toEqual(['上周']);
  });

  it('当天零点整算今天，零点前一毫秒算昨天', () => {
    const groups = groupItemsByDay([
      makeItem('零点', startOfDay(NOW)),
      makeItem('差一毫秒', startOfDay(NOW) - 1),
    ], NOW);

    expect(groups.find(g => g.key === 'today')?.items.map(i => i.id)).toEqual(['零点']);
    expect(groups.find(g => g.key === 'yesterday')?.items.map(i => i.id)).toEqual(['差一毫秒']);
  });

  it('空组不出现，没有条目就是空数组', () => {
    expect(groupItemsByDay([], NOW)).toEqual([]);
    expect(groupItemsByDay([makeItem('老的', NOW - 30 * DAY)], NOW).map(g => g.key)).toEqual(['earlier']);
  });

  it('发布时间写到未来的条目算今天', () => {
    const groups = groupItemsByDay([makeItem('明天', NOW + DAY)], NOW);
    expect(groups.map(g => g.key)).toEqual(['today']);
  });
});
