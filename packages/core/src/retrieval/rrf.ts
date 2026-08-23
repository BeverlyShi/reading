/**
 * retrieval/rrf.ts — Reciprocal Rank Fusion（BEV-377 第二步，BEV-378 A1 抽出）。
 * 从 semanticSearchService.ts 原样移入，纯函数不变。
 */

import { RRF_K } from './constants.js';

/** rrfMerge 单条融合结果：chunkId + RRF 分数 + 每路输入列表内的名次（0 起）。 */
export interface RrfMergeResult {
  chunkId: string;
  rrfScore: number;
  /**
   * P1-3b：每路输入列表中的名次（0 起），下标与入参 `lists` 对齐；该路未命中该 chunk 时为
   * undefined。调用方按约定顺序传入 lists（本仓库统一 [vectorRaw, ftsRaw]）即可按下标取
   * ranks[0]=vectorRank、ranks[1]=bm25Rank，无需 rrfMerge 关心「路」的业务语义。
   */
  ranks: (number | undefined)[];
}

/**
 * 把多路排好序的候选列表融合成一个排序。
 * 每个列表按下标 rank（0 起）贡献 `1/(k + rank + 1)`，同一 chunkId 跨列表累加，去重。
 * 纯函数，供单测直接驱动。
 */
export function rrfMerge(
  lists: { chunkId: string }[][],
  k: number = RRF_K,
): RrfMergeResult[] {
  const scores = new Map<string, number>();
  const ranksByChunk = new Map<string, (number | undefined)[]>();
  lists.forEach((list, listIndex) => {
    list.forEach((item, rank) => {
      const prev = scores.get(item.chunkId) ?? 0;
      scores.set(item.chunkId, prev + 1 / (k + rank + 1));
      const ranks = ranksByChunk.get(item.chunkId) ?? new Array(lists.length).fill(undefined);
      ranks[listIndex] = rank;
      ranksByChunk.set(item.chunkId, ranks);
    });
  });
  return Array.from(scores.entries())
    .map(([chunkId, rrfScore]) => ({ chunkId, rrfScore, ranks: ranksByChunk.get(chunkId) ?? [] }))
    .sort((a, b) => b.rrfScore - a.rrfScore);
}
