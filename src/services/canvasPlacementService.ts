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
 * 仿 canvasClusterDedupService 的 appFetch/getApiKey/parseJsonLoose 调用范式。**本层不写 DB**——落地见 T3。
 *
 * 兜底（无 key / 调用或解析失败）：退回词面近邻（复用 overlap / nearestIslandByText）——
 * 取最相似岛挂为 parallel（安全：不合并、不嵌套），全无相似则 independent。绝不误判 same_as。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import { EXTRACT_MODEL, THINKING_OFF } from './deepseekModels';
import {
  reprText, tokenize, overlap, type ClusterRepr,
} from './canvasClusterDedupService';
import { nearestIslandByText } from './islandGroupingService';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

/** 每岛喂给模型的成员簇上限（控量，防 token 爆）。reprOf 内部已把每簇代表 label 截到 6。 */
const MAX_ISLAND_MEMBERS = 8;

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

export type PlacementVerdict =
  | { kind: 'same_as'; clusterId: string }
  | { kind: 'child_of'; clusterId: string }
  | { kind: 'parallel'; clusterId: string; islandId: string; islandName?: string }
  | { kind: 'independent' };

export const SAFE_INDEPENDENT: PlacementVerdict = { kind: 'independent' };

// ── Prompt ─────────────────────────────────────────────────────────────────

const PLACE_SYSTEM = `你在为「知识研究画布」判断一个【候选簇】相对【已有簇】该如何落位。已有簇按其所属的「岛」（语义相近的簇的分组）列出。只输出 JSON，不要任何多余文字。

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
 * 拼【候选簇】+【已有簇（按岛分组，全局编号）】的 user 文本。编号 = numbered 数组下标，
 * 与 parsePlacementVerdict 对齐。每岛成员截到 MAX_ISLAND_MEMBERS。岛为空 → 平铺，并提示只可能前三态。
 */
export function buildPlacementUser(
  candidate: ClusterRepr,
  numbered: PlacementCluster[],
  islands: PlacementIsland[],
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
    parts.push('（当前还没有任何岛，只可能 same_as / child_of / independent）');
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

// ── 解析（纯函数）──────────────────────────────────────────────────────────

interface RawVerdict { kind?: unknown; cluster?: unknown; island_name?: unknown }

/**
 * 纯解析：LLM 原始输出 + 编号→簇 映射 → 安全 PlacementVerdict。
 * - same_as / child_of：编号合法即取该簇 id。
 * - parallel：需有岛（hasIslands）且目标簇已在某岛（islandId 非空）；否则降级 independent。island_name 可选。
 * - 非法 kind / 越界编号 / 其它 → independent（绝不误并）。
 */
export function parsePlacementVerdict(
  raw: RawVerdict | null | undefined,
  numbered: PlacementCluster[],
  hasIslands: boolean,
): PlacementVerdict {
  const kind = raw?.kind;
  const n = typeof raw?.cluster === 'number' ? raw.cluster : Number(raw?.cluster);
  const target = Number.isInteger(n) && n >= 0 && n < numbered.length ? numbered[n] : undefined;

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
function logVerdict(candidate: ClusterRepr, verdict: PlacementVerdict, via: string): PlacementVerdict {
  const detail =
    verdict.kind === 'independent' ? '开新岛'
    : verdict.kind === 'parallel'
      ? `进岛 ${verdict.islandId}${verdict.islandName ? ` · 升级名「${verdict.islandName}」` : ''}`
      : `→ 簇 ${verdict.clusterId}`;
  console.log(`%c[落位]%c 候选「${candidate.title}」 · ${via} ⇒ ${verdict.kind} · ${detail}`,
    'color:#0a7;font-weight:bold', 'color:inherit');
  return verdict;
}

/**
 * 判定候选簇落位。pool 为空 → independent。无 key / 失败 / 截断 → 确定性兜底。永不抛错。
 * 候选自身会从 pool 里剔除（按 id）。每条路径都经 logVerdict 打控制台（验收追踪用）。
 */
export async function placeCluster(
  candidate: ClusterRepr,
  clusters: PlacementCluster[],
  islands: PlacementIsland[],
): Promise<PlacementVerdict> {
  const numbered = clusters.filter(c => c.repr.id !== candidate.id);
  if (numbered.length === 0) return logVerdict(candidate, SAFE_INDEPENDENT, '空池');
  const hasIslands = islands.length > 0;
  console.log(`[落位] 开始判定：候选「${candidate.title}」 · 已有簇 ${numbered.length} · 岛 ${islands.length}`);

  try {
    const apiKey = await getApiKey();
    if (!apiKey) return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), '无 key·兜底');

    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: EXTRACT_MODEL,
        thinking: THINKING_OFF,
        messages: [
          { role: 'system', content: PLACE_SYSTEM },
          { role: 'user', content: buildPlacementUser(candidate, numbered, islands) },
        ],
        temperature: 0.1,
        max_tokens: 256,
      }),
    });
    if (!res.ok) return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), `HTTP ${res.status}·兜底`);
    const data = await res.json();
    const choice = data?.choices?.[0];
    if (choice?.finish_reason === 'length') return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), '截断·兜底');
    const content = choice?.message?.content ?? '';
    console.log('[落位] 模型原始输出:', content);
    return logVerdict(candidate, parsePlacementVerdict(parseJsonLoose<RawVerdict>(content), numbered, hasIslands), 'LLM');
  } catch (e) {
    console.warn('[落位] 判定失败，走兜底:', e);
    return logVerdict(candidate, fallbackPlacement(candidate, numbered, islands), '异常·兜底');
  }
}
