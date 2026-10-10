/**
 * feedReference — 订阅条目出处角标 `[[feed:<条目 id>]]`（信息速递 · 批 1/2，契约见开发方案 §1）。
 *
 * 与书角标 `[[book:<id>]]` 同一套 wikiLink 节点：解析、Markdown 往返、跨页复制都不用另写，
 * 这里只认目标的形状与按 id 取条目（悬停浮层要源名、时间、标题、摘要）。
 */

import type { FeedItem } from '@/services/feed/types';

const PREFIX = 'feed:';

/** `feed:<id>` → id；不是订阅条目目标返回 null */
export function feedItemIdFromTarget(target: string): string | null {
  const text = target.trim();
  if (!text.startsWith(PREFIX)) return null;
  const id = text.slice(PREFIX.length).trim();
  return id && !/[\s[\]|#?]/.test(id) ? id : null;
}

export function feedCitationRaw(itemId: string): string {
  return `[[${PREFIX}${itemId}]]`;
}

/** 浮层取数：先看订阅 store 里有没有（列表已加载的那些），没有再按 id 前缀查库（含已删除的） */
const cache = new Map<string, Promise<FeedItem | null>>();

export function lookupFeedItem(itemId: string, loaded: FeedItem[]): Promise<FeedItem | null> {
  const hit = loaded.find(item => item.id === itemId);
  if (hit) return Promise.resolve(hit);
  let pending = cache.get(itemId);
  if (!pending) {
    pending = import('@/services/feed/feedRepo')
      .then(repo => repo.findItemsByIdPrefix(itemId))
      .then(rows => rows.find(item => item.id === itemId) ?? null)
      .catch(() => null);
    cache.set(itemId, pending);
    // 30 秒后作废：删除 / 恢复之后再悬停要看到新状态
    setTimeout(() => cache.delete(itemId), 30_000);
  }
  return pending;
}
