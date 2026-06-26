/**
 * canvasClusterDedupService.ts — 簇级去重引擎（BEV-259 / BEV-261）
 *
 * 提炼出一个「候选簇」后，与主题内已有簇判定层级关系，决定落位：
 *   召回（标题 + 代表节点 label 的词面重叠）→ 一次 LLM 判定 → 三选一：
 *     - independent：与所有已有簇互斥 → 建一个新同级簇。
 *     - child_of(id)：是某已有簇的子话题 → 挂到它下面。
 *     - same_as(id)：与某已有簇同一话题 → 并入它（节点改挂 + 局部去重 + 删候选空壳）。
 *   parent_of（反向包含）一期不做；判定失败一律 independent，绝不误并。
 *
 * 仿 canvasDedupService（节点级）的召回→判定→落地范式与 appFetch/getApiKey 调用风格。
 * 纯逻辑核心（reprOf / recallClusterCandidates / parseClusterVerdict / planLocalDedup）与
 * 网络/DB 解耦，便于单测。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import { EXTRACT_MODEL, THINKING_OFF } from './deepseekModels';
import { isTauri } from './env';
import {
  mergeNodes, updateNodeCluster, deleteCluster, updateClusterParent, loadClusterNodes,
  type CanvasCluster, type CanvasNode,
} from './canvasService';
import { judgeDuplicate, normalizeLabel, type JudgeResult } from './canvasDedupService';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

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

// ── 判定（一次 LLM）──────────────────────────────────────────────────────────
export type ClusterVerdict =
  | { kind: 'independent' }
  | { kind: 'child_of'; clusterId: string }
  | { kind: 'same_as'; clusterId: string };

export const SAFE_INDEPENDENT: ClusterVerdict = { kind: 'independent' };

const CLASSIFY_SYSTEM = `你在为「知识画布」判断一个新话题簇与已有话题簇的层级关系。只输出 JSON，不要任何多余文字。
给你一个【候选簇】和若干编号的【已有簇】（标题 + 代表节点）。判断候选簇应如何落位，三选一：
- "independent"：候选与所有已有簇是并列、互斥的不同话题 → 建一个新同级簇。
- "child_of"：候选是某个已有簇的子话题（已有簇在范围上包含候选）→ 挂到该已有簇下面。
- "same_as"：候选与某个已有簇就是同一个话题（应合并）。
不处理「已有簇是候选的子话题」这种反向包含。拿不准、或都不沾边，一律 "independent"，绝不可误判 same_as。
严格输出：{"kind":"independent"} 或 {"kind":"child_of","id":"已有簇编号"} 或 {"kind":"same_as","id":"已有簇编号"}`;

/** 纯解析：LLM 原始输出 + 编号→簇id 映射 → 安全的 ClusterVerdict（非法/未知编号一律 independent）。 */
export function parseClusterVerdict(
  raw: { kind?: unknown; id?: unknown } | null | undefined,
  idByIdx: Map<string, string>,
): ClusterVerdict {
  const kind = raw?.kind;
  if (kind === 'child_of' || kind === 'same_as') {
    const id = idByIdx.get(String(raw?.id));
    if (id) return { kind, clusterId: id };
  }
  return SAFE_INDEPENDENT;
}

/** 判定候选簇落位。recalled 为空 → 直接 independent。任何失败按 independent 兜底。 */
export async function classifyCluster(cand: ClusterRepr, recalled: ClusterRepr[]): Promise<ClusterVerdict> {
  if (recalled.length === 0) return SAFE_INDEPENDENT;
  try {
    const apiKey = await getApiKey();
    if (!apiKey) return SAFE_INDEPENDENT;
    const idByIdx = new Map<string, string>();
    const lines = recalled.map((r, i) => {
      idByIdx.set(String(i), r.id);
      return `[${i}] 标题：${r.title}；节点：${r.nodeLabels.join('、') || '（无）'}`;
    });
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: EXTRACT_MODEL,
        thinking: THINKING_OFF,
        messages: [
          { role: 'system', content: CLASSIFY_SYSTEM },
          {
            role: 'user',
            content: `【候选簇】标题：${cand.title}；节点：${cand.nodeLabels.join('、') || '（无）'}\n\n【已有簇】\n${lines.join('\n')}`,
          },
        ],
        temperature: 0.1,
        max_tokens: 256,
      }),
    });
    if (!res.ok) return SAFE_INDEPENDENT;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content ?? '';
    return parseClusterVerdict(parseJsonLoose(content), idByIdx);
  } catch (e) {
    console.warn('[cluster-dedup] 判定失败，按 independent 兜底:', e);
    return SAFE_INDEPENDENT;
  }
}

// ── 局部节点去重规划（纯函数，可测幂等）────────────────────────────────────────
export interface MergePlan { primaryId: string; secondaryId: string }

/**
 * same_as 并入后，对「刚改挂进来的候选节点」逐个在已有 target 节点里判重。
 * judge(primary=已有, candidate=候选)，duplicate → 产出一条合并对（候选并入已有）。
 * 幂等：候选与某已有节点**已在同一合并组**（mergeGroupId 相等且非空）→ 跳过，
 * 保证连续并入同一簇不反复拆合。一个候选最多并一次。
 */
export async function planLocalDedup(
  candidateNodes: CanvasNode[],
  targetNodes: CanvasNode[],
  judge: (primary: CanvasNode, candidate: CanvasNode) => Promise<JudgeResult>,
): Promise<MergePlan[]> {
  const plans: MergePlan[] = [];
  for (const cand of candidateNodes) {
    if (cand.nodeType === 'content') continue;
    for (const tgt of targetNodes) {
      if (tgt.id === cand.id) continue;
      if (cand.mergeGroupId && cand.mergeGroupId === tgt.mergeGroupId) continue; // 已同组 → 幂等跳过
      const r = await judge(tgt, cand);
      if (r.verdict === 'duplicate') {
        plans.push({ primaryId: tgt.id, secondaryId: cand.id });
        break; // 一个候选最多并一次
      }
    }
  }
  return plans;
}

// ── 落地（DB 操作，仅 Tauri）──────────────────────────────────────────────────
export interface ClusterDedupDeps {
  /** 可注入判定（测试打桩）；缺省走真实模型 judgeDuplicate */
  judge?: (primary: CanvasNode, candidate: CanvasNode) => Promise<JudgeResult>;
}

/**
 * same_as 落地：把候选簇并入 target。
 *  1) 候选节点改挂 target（位置先沿用，落库后由布局重排）。
 *  2) 局部去重：在合并后的 target 池里对「原候选节点」判重并 mergeNodes。
 *  3) 删候选空壳簇。
 * 幂等由 planLocalDedup 保证；候选簇删除后再次调用自然 no-op（候选已不存在）。
 */
export async function mergeClusterInto(
  targetClusterId: string,
  candidateClusterId: string,
  deps: ClusterDedupDeps = {},
): Promise<void> {
  if (!isTauri()) return;
  const judge = deps.judge ?? judgeDuplicate;
  const candidateNodes = await loadClusterNodes(candidateClusterId);
  for (const n of candidateNodes) {
    await updateNodeCluster(n.id, targetClusterId, n.positionX, n.positionY, false);
  }
  const movedIds = new Set(candidateNodes.map(n => n.id));
  const merged = await loadClusterNodes(targetClusterId);
  const moved = merged.filter(n => movedIds.has(n.id));
  const existing = merged.filter(n => !movedIds.has(n.id));
  const plans = await planLocalDedup(moved, existing, judge);
  for (const p of plans) await mergeNodes(p.primaryId, [p.secondaryId]);
  await deleteCluster(candidateClusterId);
}

/** child_of 落地 / 反挂：改簇父簇。null = 一级。 */
export async function reparentCluster(clusterId: string, parentId: string | null): Promise<void> {
  if (!isTauri()) return;
  await updateClusterParent(clusterId, parentId);
}
