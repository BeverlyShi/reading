/**
 * canvasPlacementService.ts — 簇语义落位判定（BEV-277 / T2 · BEV-279）
 *
 * 取代旧「候选 vs 召回簇」三态判定（classifyCluster）+ 词面定岛（nearestIslandByText）：
 * 把【候选簇】对着【按岛分组的已有簇清单】做一次语义判定，四选一，关系直接决定落岛：
 *   - same_as(id)     ：与某簇同一话题 → 并入它（岛随目标，T3 落地）
 *   - child_of(id)    ：是某簇的子话题 → 挂它下面（岛随目标）
 *   - parallel(id,岛) ：与某簇「同一框架、不同对象」→ 进它所在的岛做兄弟簇，并带出上位主题名
 *   - independent     ：与任何簇都无语义关系 → 开一个新岛（T3 用簇标题兜底命名）
 *
 * 纯逻辑核心（buildPlacementUser / parsePlacementVerdict / fallbackPlacement）与网络/DB 解耦，便于单测。
 * 模型调用走 llm/llmClient（任务名 placement）。**本层不写 DB**——落地见 T3。
 *
 * 兜底（无 key / 调用或解析失败）：退回词面近邻（复用 overlap / nearestIslandByText）——
 * 取最相似岛挂为 parallel（安全：不合并、不嵌套），全无相似则 independent。绝不误判 same_as。
 */

import { chatComplete } from './llm/llmClient';
import { NoApiKeyError } from './llm/types';
import { PLACE_SYSTEM, PLACE_SYSTEM_FRAMEWORK, buildPlacementUser } from './prompts/placement';
import { parseJsonLoose } from './jsonParse';
import {
  reprText, tokenize, overlap, type ClusterRepr,
} from './canvasClusterDedupService';
import { nearestIslandByText } from './islandGroupingService';

// Prompt 已集中到 prompts/placement.ts；re-export 保持既有导入面（单测从本模块取）
export { buildPlacementUser } from './prompts/placement';

// ── 对外类型 ────────────────────────────────────────────────────────────────

/** 候选簇要比对的已有簇 + 它当前所在岛（null = 未分组）。 */
export interface PlacementCluster {
  repr: ClusterRepr;
  islandId: string | null;
}

/** 现有岛（仅需 id + 岛名供 prompt 展示与落位引用）。 */
export interface PlacementIsland {
  id: string;
  title: string;
}

/**
 * 落位判定模式：'card' 是现状四选一；'framework' 是框架头受限模式（只许 parallel / independent），
 * 因为 same_as 会让 mergeClusterInto 把框架头当结论卡整合重写导致框架结构消失，
 * child_of 会把顶层认知路径挂到某张卡下面。
 */
export type PlacementMode = 'card' | 'framework';

export type PlacementVerdict =
  | { kind: 'same_as'; clusterId: string }
  | { kind: 'child_of'; clusterId: string }
  | { kind: 'parallel'; clusterId: string; islandId: string; islandName?: string }
  | { kind: 'independent' };

export const SAFE_INDEPENDENT: PlacementVerdict = { kind: 'independent' };

// ── 解析（纯函数）──────────────────────────────────────────────────────────

interface RawVerdict { kind?: unknown; cluster?: unknown; island_name?: unknown }

/**
 * 纯解析：LLM 原始输出 + 编号→簇 映射 → 安全 PlacementVerdict。
 * - same_as / child_of：编号合法即取该簇 id。
 * - parallel：需有岛（hasIslands）且目标簇已在某岛（islandId 非空）；否则降级 independent。island_name 可选。
 * - 非法 kind / 越界编号 / 其它 → independent（绝不误并）。
 * - mode='framework'：same_as / child_of 一律硬降级为 independent —— 这是解析层兜底，不依赖模型
 *   听话：即使 prompt 已裁剪掉这两个选项，模型仍可能吐出来，必须在这里再挡一道。
 */
export function parsePlacementVerdict(
  raw: RawVerdict | null | undefined,
  numbered: PlacementCluster[],
  hasIslands: boolean,
  mode: PlacementMode = 'card',
): PlacementVerdict {
  const kind = raw?.kind;
  const n = typeof raw?.cluster === 'number' ? raw.cluster : Number(raw?.cluster);
  const target = Number.isInteger(n) && n >= 0 && n < numbered.length ? numbered[n] : undefined;

  if (mode === 'framework' && (kind === 'same_as' || kind === 'child_of')) {
    console.warn(`[落位] 框架模式收到了不该有的 kind「${kind}」，硬降级为 independent`);
    return SAFE_INDEPENDENT;
  }
  if ((kind === 'same_as' || kind === 'child_of') && target) {
    return { kind, clusterId: target.repr.id };
  }
  if (kind === 'parallel' && hasIslands && target?.islandId) {
    const name = typeof raw?.island_name === 'string' && raw.island_name.trim()
      ? raw.island_name.trim()
      : undefined;
    return { kind: 'parallel', clusterId: target.repr.id, islandId: target.islandId, islandName: name };
  }
  return SAFE_INDEPENDENT;
}

// ── 确定性兜底（纯函数）────────────────────────────────────────────────────

/**
 * 无 key / 失败兜底：取词面最相似的岛挂为 parallel（最安全：不合并、不嵌套），并选该岛内
 * 重叠最高的簇作兄弟（"多岛取最强" 的词面版）。全无相似岛 → independent。岛为空 → independent。
 * island_name 留空——兜底不臆造上位名，等有 key 的并列升级再补。
 */
export function fallbackPlacement(
  candidate: ClusterRepr,
  numbered: PlacementCluster[],
  islands: PlacementIsland[],
): PlacementVerdict {
  if (islands.length === 0) return SAFE_INDEPENDENT;

  const islandMembers = new Map<string, ClusterRepr[]>();
  for (const isl of islands) islandMembers.set(isl.id, []);
  for (const c of numbered) {
    if (c.islandId && islandMembers.has(c.islandId)) islandMembers.get(c.islandId)!.push(c.repr);
  }

  const nearest = nearestIslandByText(candidate, islandMembers);
  if (!nearest) return SAFE_INDEPENDENT;

  const candTokens = tokenize(reprText(candidate));
  let best: PlacementCluster | undefined;
  let bestScore = -1;
  for (const c of numbered) {
    if (c.islandId !== nearest) continue;
    const s = overlap(candTokens, tokenize(reprText(c.repr)));
    if (s > bestScore) { bestScore = s; best = c; }
  }
  if (!best) return SAFE_INDEPENDENT;
  return { kind: 'parallel', clusterId: best.repr.id, islandId: nearest };
}

// ── 岛名「勤」升级判定（纯函数，BEV-277 / T4）─────────────────────────────────

/**
 * 并列落位时是否把岛名升级为模型给的上位主题：岛未锁（titleLocked=false）且 island_name 非空 → 返回该名；
 * 否则 null（已锁 / 无名 / 无岛 → 不升级）。用户手改过名的岛永不被自动覆盖。
 */
export function islandNameUpgrade(
  island: { titleLocked: boolean } | undefined,
  verdictIslandName: string | undefined,
): string | null {
  if (!island || island.titleLocked) return null;
  const name = verdictIslandName?.trim();
  return name ? name : null;
}

// ── 判定（一次 LLM + 兜底）─────────────────────────────────────────────────

/** 调试日志：把每次落位判定的「候选 / 路径 / 结论」打到控制台，便于人工验收追踪整条流程。 */
function logVerdict(candidate: ClusterRepr, verdict: PlacementVerdict, via: string, mode: PlacementMode): PlacementVerdict {
  const detail =
    verdict.kind === 'independent' ? '开新岛'
    : verdict.kind === 'parallel'
      ? `进岛 ${verdict.islandId}${verdict.islandName ? ` · 升级名「${verdict.islandName}」` : ''}`
      : `→ 簇 ${verdict.clusterId}`;
  console.log(`%c[落位]%c[${mode}] 候选「${candidate.title}」 · ${via} ⇒ ${verdict.kind} · ${detail}`,
    'color:#0a7;font-weight:bold', 'color:inherit');
  return verdict;
}

/**
 * 判定候选簇落位。pool 为空 → independent。无 key / 失败 / 截断 → 确定性兜底。永不抛错。
 * 候选自身会从 pool 里剔除（按 id）。每条路径都经 logVerdict 打控制台（验收追踪用）。
 * mode='framework'：框架头受限落位（只许 parallel / independent），system prompt 换裁剪版，
 * 解析层同步硬降级 same_as / child_of。fallbackPlacement 本就只出 parallel / independent，两种模式都安全，无需按 mode 分支。
 */
export async function placeCluster(
  candidate: ClusterRepr,
  clusters: PlacementCluster[],
  islands: PlacementIsland[],
  mode: PlacementMode = 'card',
): Promise<PlacementVerdict> {
  const numbered = clusters.filter(c => c.repr.id !== candidate.id);
  if (numbered.length === 0) return logVerdict(candidate, SAFE_INDEPENDENT, '空池', mode);
  const hasIslands = islands.length > 0;
  console.log(`[落位] 开始判定：候选「${candidate.title}」 · 已有簇 ${numbered.length} · 岛 ${islands.length} · mode ${mode}`);

  try {
    const { content, finishReason } = await chatComplete('placement', [
      { role: 'system', content: mode === 'framework' ? PLACE_SYSTEM_FRAMEWORK : PLACE_SYSTEM },
      { role: 'user', content: buildPlacementUser(candidate, numbered, islands, mode) },
    ], { thinking: false, temperature: 0.1, maxTokens: 256 });
    if (finishReason === 'length') return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), '截断·兜底', mode);
    console.log('[落位] 模型原始输出:', content);
    return logVerdict(candidate, parsePlacementVerdict(parseJsonLoose<RawVerdict>(content), numbered, hasIslands, mode), 'LLM', mode);
  } catch (e) {
    if (e instanceof NoApiKeyError) return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), '无 key·兜底', mode);
    console.warn('[落位] 判定失败，走兜底:', e);
    return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), '异常·兜底', mode);
  }
}
