// @vitest-environment node
/**
 * 收件箱 · 条目时间轴
 *
 * 覆盖：本地零点、没有 publishedAt 时退回 fetchedAt、平铺新 → 旧且不动入参。
 */
import { describe, it, expect } from 'vitest';
import { itemTime, sortItemsNewestFirst, startOfDay } from '../../src/services/feed/itemTime';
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

describe('sortItemsNewestFirst', () => {
  it('按发布时间（缺省用到达时间）新 → 旧平铺，不改原数组', () => {
    const items = [
      makeItem('老', NOW - 30 * DAY),
      makeItem('没发布时间', null, NOW - DAY),
      makeItem('新', NOW),
    ];
    expect(sortItemsNewestFirst(items).map(i => i.id)).toEqual(['新', '没发布时间', '老']);
    expect(items.map(i => i.id)).toEqual(['老', '没发布时间', '新']);
  });
});
