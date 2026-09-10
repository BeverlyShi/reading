/**
 * feed/groupByDay.ts — 条目流的「今天 / 昨天 / 更早」分组（技术方案 §六）。
 *
 * 分组和排序用同一把尺子：`published_at ?? fetched_at`——feed 里没写发布时间的条目
 * 按到达时间摆，否则「今天拉到的一条 2019 年老文」会插到今天最前面。
 *
 * 纯函数、不碰库也不碰 React，`now` 可注入，所以能直接单测（时区跟着运行环境走，
 * 用户的「今天」就是本机的今天）。
 */
import type { FeedItem } from './types';

export type DayGroupKey = 'today' | 'yesterday' | 'earlier';

export interface DayGroup {
  key: DayGroupKey;
  label: string;
  items: FeedItem[];
}

const LABEL: Record<DayGroupKey, string> = {
  today: '今天',
  yesterday: '昨天',
  earlier: '更早',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** 本地时区当天零点。红点口径（§5.3）与「今天」分组共用它。 */
export function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 一条条目摆在时间轴上的位置：优先发布时间，没有就用到达时间。 */
export function itemTime(item: FeedItem): number {
  return item.publishedAt ?? item.fetchedAt;
}

/**
 * 倒序分成三组，空组不出现（UI 就不必再判空）。
 * 未来时间（feed 把发布时间写到了明天）算今天，不给它单开一组。
 */
export function groupItemsByDay(items: FeedItem[], now: number = Date.now()): DayGroup[] {
  const today = startOfDay(now);
  const yesterday = startOfDay(today - DAY_MS);
  const buckets: Record<DayGroupKey, FeedItem[]> = { today: [], yesterday: [], earlier: [] };

  for (const item of [...items].sort((a, b) => itemTime(b) - itemTime(a))) {
    const t = itemTime(item);
    if (t >= today) buckets.today.push(item);
    else if (t >= yesterday) buckets.yesterday.push(item);
    else buckets.earlier.push(item);
  }

  return (Object.keys(buckets) as DayGroupKey[])
    .filter(key => buckets[key].length > 0)
    .map(key => ({ key, label: LABEL[key], items: buckets[key] }));
}
