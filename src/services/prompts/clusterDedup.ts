/**
 * prompts/clusterDedup.ts — 簇级落位三选一判定（canvasClusterDedupService，BEV-259/BEV-261）的 prompt。
 * 编号 ↔ 簇 id 的映射逻辑留在服务内（与 parseClusterVerdict 对齐）。
 */

import type { ClusterRepr } from '../canvasClusterDedupService';

export const CLASSIFY_SYSTEM = `你在为「知识画布」判断一个新话题簇与已有话题簇的层级关系。只输出 JSON，不要任何多余文字。
给你一个【候选簇】和若干编号的【已有簇】（标题 + 代表节点）。判断候选簇应如何落位，三选一：
- "independent"：候选与所有已有簇是并列、互斥的不同话题 → 建一个新同级簇。
- "child_of"：候选是某个已有簇的子话题（已有簇在范围上包含候选）→ 挂到该已有簇下面。
- "same_as"：候选与某个已有簇就是同一个话题（应合并）。
不处理「已有簇是候选的子话题」这种反向包含。拿不准、或都不沾边，一律 "independent"，绝不可误判 same_as。
严格输出：{"kind":"independent"} 或 {"kind":"child_of","id":"已有簇编号"} 或 {"kind":"same_as","id":"已有簇编号"}`;

/** 判定用 user prompt：候选簇 + 已编号的已有簇清单（lines 由服务侧生成，编号与 idByIdx 对齐） */
export function buildClassifyUser(cand: ClusterRepr, lines: string[]): string {
  return `【候选簇】标题：${cand.title}；节点：${cand.nodeLabels.join('、') || '（无）'}\n\n【已有簇】\n${lines.join('\n')}`;
}
