/**
 * 收件箱 · 左栏红点的口径
 *
 * unseenFeedIds 只回答「哪些源还有没看的」：不掐时间、不数条数，看过 / 收录 / 忽略过的都不算。
 */
import { describe, it, expect } from 'vitest';
import { unseenFeedIds } from '@/stores/inboxStore';
import type { FeedItem, FeedItemStatus } from '@/services/feed/types';

function item(id: string, feedId: string, status: FeedItemStatus): FeedItem {
  return {
    id, feedId, guid: `g-${id}`, title: id, link: null, summary: null, contentHtml: null,
    publishedAt: null, fetchedAt: 1000, status, savedBookId: null,
  };
}

describe('unseenFeedIds', () => {
  it('一条未看都没有就是空集', () => {
    expect(unseenFeedIds([])).toEqual(new Set());
    expect(unseenFeedIds([item('a', 'f1', 'seen'), item('b', 'f2', 'saved')])).toEqual(new Set());
  });

  it('多源混合：只留还有未看条目的那些源，一源多条也只出现一次', () => {
    const ids = unseenFeedIds([
      item('a', 'f1', 'unseen'),
      item('b', 'f1', 'unseen'),
      item('c', 'f1', 'seen'),
      item('d', 'f2', 'seen'),
      item('e', 'f3', 'ignored'),
      item('f', 'f4', 'unseen'),
    ]);
    expect(ids).toEqual(new Set(['f1', 'f4']));
  });
});
