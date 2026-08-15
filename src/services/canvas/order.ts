/**
 * canvas/order.ts — 大纲顺序事实源（大纲 2.0 · 阶段 2a）· 纯比较器
 *
 * 章节（岛）顺序 = `canvas_islands.order_index`（唯一事实源）；岛坐标只管画布布局——
 * 拖岛只改坐标，不再改章节顺序。存量岛（order_index 为空）由 ensureIslandOrder 按
 * 翻转前的坐标派生序补写（见 canvas/islands.ts），补写后顺序与翻转前一模一样。
 *
 * 章内观点（簇）顺序 = `canvas_clusters.sort_key`，缺失回退 createdAt。
 * 本模块零 IO、纯函数：读侧（大纲侧栏 / 布局 / 拖放 / 解散 / 批删）共用同一口径，
 * 写侧在 canvas/islands.ts 与各 store action。
 */

import type { CanvasCluster, CanvasIsland } from './types';

/** 章节序号间隔：留空隙便于往中间插章而不必重排全表（REAL 列，天然容忍空洞）。 */
export const ISLAND_ORDER_GAP = 1000;

/** 章内观点序号间隔：同上，留空隙便于插入而不必重排兄弟。 */
export const CLUSTER_SORT_GAP = 1000;

/**
 * 章节岛判定：'inbox'（待整理区哨兵岛）不进章节序。
 * 本阶段还不创建 inbox 岛，但排序侧先容忍它存在——排序前一律先过滤。
 */
export function isChapterIsland(island: CanvasIsland): boolean {
  return island.kind !== 'inbox';
}

/**
 * 岛坐标派生序（翻转前的旧口径，现仅作兜底与存量补写的依据）：
 * 已落位（坐标非 0,0）按 (y, x) 阅读序；都未落位回退 createdAt；
 * 一方未落位 → 排在已落位之后（稳定，避免新岛插到前面）。
 */
export function islandCoordOrder(a: CanvasIsland, b: CanvasIsland): number {
  const pa = a.positionX !== 0 || a.positionY !== 0;
  const pb = b.positionX !== 0 || b.positionY !== 0;
  if (pa && pb) return a.positionY - b.positionY || a.positionX - b.positionX;
  if (pa !== pb) return pa ? -1 : 1;
  return a.createdAt - b.createdAt;
}

/**
 * 章节顺序：order_index 升序。
 * 兜底（ensureIslandOrder 之后不该出现）：都缺失 → 回退坐标派生序；一方缺失 → 排在有序号者之后。
 */
export function islandOrder(a: CanvasIsland, b: CanvasIsland): number {
  const oa = a.orderIndex ?? null;
  const ob = b.orderIndex ?? null;
  if (oa != null && ob != null) return oa - ob || islandCoordOrder(a, b);
  if (oa != null || ob != null) return oa != null ? -1 : 1;
  return islandCoordOrder(a, b);
}

/** 簇排序键：sort_key 非空取 sort_key，缺失回退 createdAt（毫秒大数 → 未排过序的沉底）。 */
export function clusterOrderKey(c: CanvasCluster): number {
  return c.sortKey != null ? c.sortKey : c.createdAt;
}

/** 同级簇顺序：sort_key 优先、缺失回退 createdAt；同键再按 createdAt 稳定。 */
export function clusterOrder(a: CanvasCluster, b: CanvasCluster): number {
  return clusterOrderKey(a) - clusterOrderKey(b) || a.createdAt - b.createdAt;
}

/**
 * 两个相邻位之间插一位的序号（大纲 2.0 阶段 3b · 用户手动调序）：
 * 首位插入传 prev=null、末位插入传 next=null、空表两者都传 null。
 * 中间插入取中点（间隔 GAP 留的空隙够插 ~10 次；真挤没了退化到相等序号，
 * 由 clusterOrder / islandOrder 的 createdAt 次级键兜住稳定性，不做全表重排）。
 */
export function orderKeyBetween(prev: number | null, next: number | null, gap: number): number {
  if (prev == null && next == null) return gap;
  if (prev == null) return next! - gap;
  if (next == null) return prev + gap;
  return (prev + next) / 2;
}

/** 章内观点调序用（间隔 CLUSTER_SORT_GAP）。 */
export function sortKeyBetween(prev: number | null, next: number | null): number {
  return orderKeyBetween(prev, next, CLUSTER_SORT_GAP);
}

/** 章节调序用（间隔 ISLAND_ORDER_GAP）。 */
export function islandOrderBetween(prev: number | null, next: number | null): number {
  return orderKeyBetween(prev, next, ISLAND_ORDER_GAP);
}
