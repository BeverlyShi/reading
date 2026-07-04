/**
 * prompts/island.ts — 主题簇聚岛（islandGroupingService，BEV-271/BEV-272）的 prompt 与岛数常量。
 */

import type { ClusterRepr } from '../canvasClusterDedupService';

/** 岛数量上下限（BEV-272 待确认项落定：LLM 在 2–7 内自定，兜底按规模派生后夹取） */
export const ISLAND_MIN = 2;
export const ISLAND_MAX = 7;

export const SYSTEM_PROMPT =
  '你在为「知识研究画布」把若干主题簇聚成几个「岛」（语义相近的簇归到同一个岛）。只输出 JSON，不要任何多余文字。';

export function buildUserPrompt(reprs: ClusterRepr[]): string {
  const maxK = Math.min(ISLAND_MAX, reprs.length);
  const lines = reprs.map((r, i) => `[${i}] 标题：${r.title}；节点：${r.nodeLabels.join('、') || '（无）'}`);
  return `给你 ${reprs.length} 个【主题簇】（编号 + 标题 + 代表节点）。请按语义相近程度把它们聚成 ${ISLAND_MIN} 到 ${maxK} 个岛：
- 每个岛是一组语义相关的簇，配一个 2-8 字的中文岛名（概括该岛主题）。
- 每个簇必须且只能属于一个岛，用簇编号（上面的方括号数字）引用。
- 宁可少分几个大岛，也不要把每个簇都单独成岛。

【主题簇】
${lines.join('\n')}

只返回如下 JSON：
{"islands":[{"name":"岛名","members":[0,2]},{"name":"另一岛","members":[1,3]}]}`;
}
