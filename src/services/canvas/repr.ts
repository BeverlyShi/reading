/**
 * canvas/repr.ts — 簇的文本表示与词面召回（共用底座）。
 *
 * 一个簇拿什么文本代表它（标题 + 前 N 个代表节点 label）、怎么把这段文本切成可比的词、
 * 两段文本重叠多少、在一池簇里召回最像的若干个——这几件事被岛整理（islandGroupingService）、
 * 大纲（canvasOutline）、去重/落位（canvasClusterDedupService / canvasPlacementService）
 * 共用，故单独一层，不依赖网络与 DB。
 */

import type { CanvasCluster, CanvasNode } from './types';

// ── 标题规范化（BEV-200 §静默门槛）──────────────────────────────────────────────
// 去首尾空格 + 全角→半角 + 去首尾标点 + 转小写；**不剥括号注释**
//（「多巴胺（神经递质）」≠「多巴胺」，留给模型判）。括号 / 方括号一律不动，只剥松散标点。
const STRIP = `\\s.,;:!?~·…—'"。，、；：！？～‘’“”\\-`;
const RE_LEAD = new RegExp(`^[${STRIP}]+`);
const RE_TRAIL = new RegExp(`[${STRIP}]+$`);

export function normalizeLabel(raw: string): string {
  let s = (raw ?? '').trim();
  // 全角字符（U+FF01–FF5E）→ 半角；全角空格 → 普通空格
  s = s.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/　/g, ' ');
  s = s.replace(RE_LEAD, '').replace(RE_TRAIL, '');
  return s.trim().toLowerCase();
}

// ── 簇表示（标题 + 代表节点 label）─────────────────────────────────────────────
// 簇标题往往很短，单靠标题召回/判定不准 → 拼上前若干个代表节点 label 一起做。
export interface ClusterRepr {
  id: string;
  title: string;
  nodeLabels: string[];
}
const MAX_REPR_LABELS = 6;

export function reprOf(cluster: CanvasCluster, nodes: CanvasNode[]): ClusterRepr {
  const labels = nodes
    .filter(n => n.clusterId === cluster.id && n.nodeType !== 'content')
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, MAX_REPR_LABELS)
    .map(n => n.label);
  return { id: cluster.id, title: cluster.title?.trim() || '(未命名)', nodeLabels: labels };
}

/** 簇的可比文本（标题 + 代表节点 label）。岛分组（BEV-272）召回/兜底聚类复用。 */
export const reprText = (r: ClusterRepr): string => [r.title, ...r.nodeLabels].join(' ');

// ── 召回（关键词，纯函数）─────────────────────────────────────────────────────
// 在 pool 里找与 cand 标题/labels 有词面重叠的候选簇，取重叠最高的 topK。高召回、宁多勿漏，
// 是否同一/子话题交给 LLM 判定。中文用 2-gram 增强召回。
export function tokenize(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of normalizeLabel(s).split(/[^\p{L}\p{N}]+/u)) {
    if (!w) continue;
    if (/[一-鿿]/.test(w) && w.length >= 2) {
      for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2)); // 2-gram
    } else {
      out.add(w);
    }
  }
  return out;
}
export function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

export function recallClusterCandidates(cand: ClusterRepr, pool: ClusterRepr[], topK = 6): ClusterRepr[] {
  const tokens = tokenize(reprText(cand));
  const others = pool.filter(p => p.id !== cand.id);
  if (tokens.size === 0) return others.slice(0, topK); // 无可比词 → 兜底取前 topK
  return others
    .map(p => ({ p, score: overlap(tokens, tokenize(reprText(p))) }))
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map(s => s.p);
}
