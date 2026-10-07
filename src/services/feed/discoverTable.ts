/**
 * feed/discoverTable.ts — 「发现」页那张表的行怎么来、怎么筛（发现页表格化方案 §3）。
 *
 * 精选目录摊平成一行一个源，保持目录顺序（先分类顺序，后分类内顺序）；已订阅按 url 对上库里的源。
 * 筛选只在页面本地（不进 inboxStore、不落盘）：搜索（名称 / 介绍 / 分类名）· 分类多选 · 状态（已订阅 / 未订阅）。
 * 纯函数，单测用。
 */
import type { DirectoryCategory, DirectoryFeed } from './directory';
import type { Feed } from './types';

export type DiscoverStatus = 'all' | 'subscribed' | 'unsubscribed';

export interface DiscoverFilters {
  q: string;
  /** 空 = 不按分类筛 */
  categoryIds: string[];
  status: DiscoverStatus;
}

export interface DiscoverRow {
  entry: DirectoryFeed;
  categoryId: string;
  categoryTitle: string;
  /** 已订阅时库里的那个源（url 对上）；未订阅为 undefined */
  feed?: Feed;
}

export function defaultDiscoverFilters(): DiscoverFilters {
  return { q: '', categoryIds: [], status: 'all' };
}

/** 「重置 ×」只在与默认筛选不同时出现；搜索只有空白也算默认。 */
export function isDefaultDiscoverFilters(filters: DiscoverFilters): boolean {
  return !filters.q.trim() && !filters.categoryIds.length && filters.status === 'all';
}

export function buildDiscoverRows(
  categories: DirectoryCategory[],
  feedsByUrl: ReadonlyMap<string, Feed>,
  filters: DiscoverFilters,
): DiscoverRow[] {
  const needle = filters.q.trim().toLowerCase();
  const wanted = filters.categoryIds.length ? new Set(filters.categoryIds) : null;
  const rows: DiscoverRow[] = [];
  for (const category of categories) {
    if (wanted && !wanted.has(category.id)) continue;
    // 分类名命中 = 这一类整类都算命中（搜「设计」就该出设计类的全部源）
    const categoryHit = !!needle && category.title.toLowerCase().includes(needle);
    for (const entry of category.feeds) {
      const feed = feedsByUrl.get(entry.url);
      if (filters.status === 'subscribed' && !feed) continue;
      if (filters.status === 'unsubscribed' && feed) continue;
      if (needle && !categoryHit
        && !entry.title.toLowerCase().includes(needle)
        && !entry.desc.toLowerCase().includes(needle)) continue;
      rows.push({ entry, categoryId: category.id, categoryTitle: category.title, feed });
    }
  }
  return rows;
}
