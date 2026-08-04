/**
 * retrieval/rrf.ts — Reciprocal Rank Fusion（BEV-377 第二步，BEV-378 A1 抽出）。
 * 从 semanticSearchService.ts 原样移入，纯函数不变。
 */

import { RRF_K } from './constants';

/**
 * 把多路排好序的候选列表融合成一个排序。
 * 每个列表按下标 rank（0 起）贡献 `1/(k + rank + 1)`，同一 chunkId 跨列表累加，去重。
 * 纯函数，供单测直接驱动。
 */
export function rrfMerge(
  lists: { chunkId: string }[][],
  k: number = RRF_K,
): { chunkId: string; rrfScore: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((item, rank) => {
      const prev = scores.get(item.chunkId) ?? 0;
      scores.set(item.chunkId, prev + 1 / (k + rank + 1));
    });
  }
  return Array.from(scores.entries())
    .map(([chunkId, rrfScore]) => ({ chunkId, rrfScore }))
    .sort((a, b) => b.rrfScore - a.rrfScore);
}
