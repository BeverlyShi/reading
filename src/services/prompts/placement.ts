/**
 * prompts/placement.ts — 簇语义落位四选一判定（canvasPlacementService，BEV-277/BEV-279）的 prompt。
 * 编号语义与服务侧 parsePlacementVerdict 对齐（编号 = numbered 数组下标）。
 */

import type { PlacementCluster, PlacementIsland } from '../canvasPlacementService';
import type { ClusterRepr } from '../canvasClusterDedupService';

/** 每岛喂给模型的成员簇上限（控量，防 token 爆）。reprOf 内部已把每簇代表 label 截到 6。 */
export const MAX_ISLAND_MEMBERS = 8;

export const PLACE_SYSTEM = `你在为「知识研究画布」判断一个【候选簇】相对【已有簇】该如何落位。已有簇按其所属的「岛」（语义相近的簇的分组）列出。只输出 JSON，不要任何多余文字。

四选一：
- "same_as"：候选与某个已有簇是同一个话题，应合并 → {"kind":"same_as","cluster":编号}
- "child_of"：候选是某个已有簇的子话题（已有簇在范围上包含候选）→ {"kind":"child_of","cluster":编号}
- "parallel"：候选与某个已有簇是「同一框架、不同对象」的并列关系，应放进该簇所在的岛做兄弟簇 → {"kind":"parallel","cluster":编号,"island_name":"概括这一组并列簇的上位主题，2-8字"}
- "independent"：候选与所有已有簇都没有语义关系（连共同的上位框架都没有）→ {"kind":"independent"}

判别要点：
- same_as vs parallel：同一个话题（哪怕换了说法）才 same_as 合并；不同对象就是 parallel 并排，别误并。
  例 same_as：「主动回忆」/「Active Recall 主动回忆法」；例 parallel：「主动回忆」/「间隔重复」（都是记忆方法，但不同方法）。
- child_of vs parallel：一个在范围上包含另一个才 child_of；平级就是 parallel。
  例 child_of：候选「间隔重复的最佳间隔」、已有「间隔重复」；例 parallel：「间隔重复」/「主动回忆」。
- parallel vs independent：同一个框架换了对象 → parallel；连共同上位框架都没有 → independent。
  例 parallel：「社会类书籍的阅读方法」/「文学类书籍的阅读方法」（上位主题「书籍阅读方法」）；例 independent：「文学类书籍的阅读方法」/「番茄工作法」。
- 候选可能与多个已有簇有关：只选关系最强的一个 cluster 编号。
- 拿不准、或都不沾边 → "independent"，绝不可误判 "same_as"。

cluster 编号引用【已有簇】方括号里的数字。island_name 只在 parallel 时给。`;

/**
 * 框架头落位专用 system prompt（PLACE_SYSTEM 的二选一裁剪版）：候选是【研究框架的头】
 * （其下会挂若干「维度」子簇），只允许 parallel / independent —— same_as 会让 mergeClusterInto
 * 把框架头当结论卡整合重写，框架结构当场消失；child_of 会把顶层认知路径挂到某张卡下面。
 */
export const PLACE_SYSTEM_FRAMEWORK = `你在为「知识研究画布」判断一个【候选簇】相对【已有簇】该如何落位。候选簇是一个【研究框架的头】（其下会挂若干「维度」子簇）。已有簇按其所属的「岛」（语义相近的簇的分组）列出。只输出 JSON，不要任何多余文字。

二选一：
- "parallel"：候选与某个已有簇是「同一框架、不同对象」的并列关系，应放进该簇所在的岛做兄弟簇 → {"kind":"parallel","cluster":编号,"island_name":"概括这一组并列簇的上位主题，2-8字"}
- "independent"：候选与所有已有簇都没有语义关系（连共同的上位框架都没有）→ {"kind":"independent"}

判别要点：
- parallel vs independent：同一个框架换了对象 → parallel；连共同上位框架都没有 → independent。
  例 parallel：「社会类书籍的阅读方法」/「文学类书籍的阅读方法」（上位主题「书籍阅读方法」）；例 independent：「文学类书籍的阅读方法」/「番茄工作法」。
- 候选可能与多个已有簇有关：只选关系最强的一个 cluster 编号。
- 拿不准、或都不沾边 → "independent"。
- 框架头绝不可以合并进别的簇、也绝不可以挂在别的簇下面：只能与已有簇并列进同一个岛，或者独立开新岛。

cluster 编号引用【已有簇】方括号里的数字。island_name 只在 parallel 时给。`;

/**
 * 拼【候选簇】+【已有簇（按岛分组，全局编号）】的 user 文本。编号 = numbered 数组下标，
 * 与 parsePlacementVerdict 对齐。每岛成员截到 MAX_ISLAND_MEMBERS。岛为空 → 平铺，并提示只可能前三态
 * （framework 模式下只可能 independent，因为该模式禁 same_as / child_of）。
 */
export function buildPlacementUser(
  candidate: ClusterRepr,
  numbered: PlacementCluster[],
  islands: PlacementIsland[],
  mode: 'card' | 'framework' = 'card',
): string {
  const lineOf = (c: PlacementCluster, i: number): string =>
    `  [${i}] 标题：${c.repr.title}；节点：${c.repr.nodeLabels.join('、') || '（无）'}`;

  const parts: string[] = [
    `【候选簇】标题：${candidate.title}；节点：${candidate.nodeLabels.join('、') || '（无）'}`,
    '',
  ];

  if (islands.length === 0) {
    parts.push('【已有簇】（编号见方括号）');
    numbered.forEach((c, i) => parts.push(lineOf(c, i)));
    parts.push(mode === 'framework'
      ? '（当前还没有任何岛，只可能 independent）'
      : '（当前还没有任何岛，只可能 same_as / child_of / independent）');
    return parts.join('\n');
  }

  const islandIds = new Set(islands.map(i => i.id));
  const byIsland = new Map<string, number[]>();
  const unassigned: number[] = [];
  numbered.forEach((c, i) => {
    if (c.islandId && islandIds.has(c.islandId)) {
      const arr = byIsland.get(c.islandId) ?? [];
      arr.push(i);
      byIsland.set(c.islandId, arr);
    } else {
      unassigned.push(i);
    }
  });

  parts.push('【已有簇】（按岛分组，编号见方括号）');
  for (const isl of islands) {
    const idxs = byIsland.get(isl.id) ?? [];
    if (idxs.length === 0) continue; // 空岛不喂
    parts.push(`岛「${isl.title || '未命名岛'}」：`);
    for (const i of idxs.slice(0, MAX_ISLAND_MEMBERS)) parts.push(lineOf(numbered[i], i));
  }
  if (unassigned.length) {
    parts.push('未分组：');
    for (const i of unassigned.slice(0, MAX_ISLAND_MEMBERS)) parts.push(lineOf(numbered[i], i));
  }
  return parts.join('\n');
}
