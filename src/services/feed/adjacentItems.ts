/**
 * feed/adjacentItems.ts — 收件箱正文的「上一篇 / 下一篇」（批七）。
 *
 * 范围就是用户刚才看到的那一列：左栏筛过的条目流（selectVisibleItems 的顺序，与库里
 * `COALESCE(published_at, fetched_at) DESC` 同序），所以「下一篇」就是列表里更靠下的那条。
 * 纯函数、不碰库也不碰 React。
 */
import type { FeedItem } from './types';

export interface AdjacentItemIds {
  prevId: string | null;
  nextId: string | null;
}

/** 当前条目不在这一列里（比如刚被忽略掉）就两头都没有，UI 直接把两个按钮禁掉。 */
export function getAdjacentItemIds(items: FeedItem[], currentId: string): AdjacentItemIds {
  const index = items.findIndex(item => item.id === currentId);
  if (index < 0) return { prevId: null, nextId: null };
  return {
    prevId: index > 0 ? items[index - 1].id : null,
    nextId: index < items.length - 1 ? items[index + 1].id : null,
  };
}
