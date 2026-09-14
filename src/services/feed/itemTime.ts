/**
 * feed/itemTime.ts — 条目在时间轴上的位置，与「今天」的起点。
 *
 * 排序用同一把尺子：`published_at ?? fetched_at`——feed 里没写发布时间的条目按到达时间摆，
 * 否则「今天拉到的一条 2019 年老文」会插到最前面。与库里 `COALESCE(published_at, fetched_at) DESC` 同序。
 *
 * 纯函数、不碰库也不碰 React，时区跟着运行环境走（用户的「今天」就是本机的今天）。
 */
import type { FeedItem } from './types';

/** 本地时区当天零点。红点口径（§5.3）用它。 */
export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 一条条目摆在时间轴上的位置：优先发布时间，没有就用到达时间。 */
export function itemTime(item: FeedItem): number {
  return item.publishedAt ?? item.fetchedAt;
}

/** 新 → 旧平铺（返回新数组，不动入参）。 */
export function sortItemsNewestFirst(items: FeedItem[]): FeedItem[] {
  return [...items].sort((a, b) => itemTime(b) - itemTime(a));
}
