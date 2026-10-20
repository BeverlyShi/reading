// @vitest-environment node
/**
 * 收件箱 · 上一篇 / 下一篇
 *
 * 覆盖：首条没有上一篇、末条没有下一篇、中间两侧都有、当前条目不在这一列时两头都没有、
 * 只有一条时两头都没有。
 */
import { describe, it, expect } from 'vitest';
import { getAdjacentItemIds } from '../../src/services/feed/adjacentItems';
import type { FeedItem } from '../../src/services/feed/types';

function makeItem(id: string): FeedItem {
  return {
    id, feedId: 'f1', guid: id, title: id, link: null, summary: null, contentHtml: null,
    publishedAt: null, fetchedAt: 0, status: 'unseen', savedBookId: null,
  };
}

const items = ['a', 'b', 'c'].map(makeItem);

describe('getAdjacentItemIds', () => {
  it('首条只有下一篇', () => {
    expect(getAdjacentItemIds(items, 'a')).toEqual({ prevId: null, nextId: 'b' });
  });

  it('中间两侧都有', () => {
    expect(getAdjacentItemIds(items, 'b')).toEqual({ prevId: 'a', nextId: 'c' });
  });

  it('末条只有上一篇', () => {
    expect(getAdjacentItemIds(items, 'c')).toEqual({ prevId: 'b', nextId: null });
  });

  it('不在这一列里就两头都没有', () => {
    expect(getAdjacentItemIds(items, 'zzz')).toEqual({ prevId: null, nextId: null });
    expect(getAdjacentItemIds([], 'a')).toEqual({ prevId: null, nextId: null });
  });

  it('只有一条时两头都没有', () => {
    expect(getAdjacentItemIds([makeItem('only')], 'only')).toEqual({ prevId: null, nextId: null });
  });
});
