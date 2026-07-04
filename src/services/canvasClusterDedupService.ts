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
 * 仿 canvasDedupService（节点级）的召回→判定→落地范式；模型调用走 llm/llmClient。
 * 纯逻辑核心（reprOf / recallClusterCandidates / parseClusterVerdict / planLocalDedup）与
 * 网络/DB 解耦，便于单测。
 */

import { chatComplete } from './llm/llmClient';
import { NoApiKeyError } from './llm/types';
import { CLASSIFY_SYSTEM, buildClassifyUser } from './prompts/clusterDedup';
import { parseJsonLoose } from './jsonParse';
import { isTauri } from './env';
import {
  mergeNodes, updateNodeCluster, deleteCluster, updateClusterParent, loadClusterNodes,
  insertNode, deleteNode, updateNodeOrderIndexes, updateClusterCardAuto, recordMergedSourceMessage,
  type CanvasCluster, type CanvasNode, type Section, type SubCardItem,
} from './canvasService';
import { judgeDuplicate, normalizeLabel, type JudgeResult } from './canvasDedupService';
import { mergeCards, isEmptyCard, type ExtractedCard } from './cardExtractService';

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

// Prompt 已集中到 prompts/clusterDedup.ts（CLASSIFY_SYSTEM / buildClassifyUser）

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
    const idByIdx = new Map<string, string>();
    const lines = recalled.map((r, i) => {
      idByIdx.set(String(i), r.id);
      return `[${i}] 标题：${r.title}；节点：${r.nodeLabels.join('、') || '（无）'}`;
    });
    const { content } = await chatComplete('clusterDedup', [
      { role: 'system', content: CLASSIFY_SYSTEM },
      { role: 'user', content: buildClassifyUser(cand, lines) },
    ], { thinking: false, temperature: 0.1, maxTokens: 256 });
    return parseClusterVerdict(parseJsonLoose(content), idByIdx);
  } catch (e) {
    // 无 Key 属正常未配置态，静默兜底（沿原行为）；其余失败记警告
    if (!(e instanceof NoApiKeyError)) console.warn('[cluster-dedup] 判定失败，按 independent 兜底:', e);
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

// ── 卡片文本渲染（整合重写的模型输入，纯函数）─────────────────────────────────

function renderSubItems(items: SubCardItem[], indent: string, out: string[]): void {
  for (const it of items) {
    const value = it.value ? ` = ${it.value}` : '';
    const role = it.role ? ` [${it.role}]` : '';
    out.push(`${indent}- ${it.label}${value}${role}`);
    if (it.children?.length) renderSubItems(it.children, indent + '  ', out);
  }
}

/** BEV-297：单块积木 → 整合输入文本（紧凑、模型可读）。 */
function renderSection(s: Section, indent: string, out: string[]): void {
  const head = (tag: string) => `${indent}[${tag}${s.title ? `·${s.title}` : ''}]`;
  switch (s.type) {
    case 'text': out.push(`${head('文本')} ${s.body}`); break;
    case 'list': out.push(head('清单')); for (const it of s.items) out.push(`${indent}- ${it}`); break;
    case 'table':
      out.push(head('对比表'));
      out.push(`${indent}${s.headers.join(' | ')}`);
      for (const r of s.rows) out.push(`${indent}${r.join(' | ')}`);
      break;
    case 'timeline':
      out.push(head('时间线'));
      for (const it of s.items) out.push(`${indent}${it.time ? `${it.time}：` : ''}${it.label}`);
      if (s.loop) out.push(`${indent}回环：${s.loop}`);
      break;
    case 'quote': out.push(`${head('引用')} ${s.body}${s.source ? `（${s.source}）` : ''}`); break;
  }
}

/**
 * 把一张卡渲染成整合重写的输入文本。两代卡通吃：
 * 新模型卡（BEV-297）＝节点 label（结论）+ detail.summary + sections 积木；
 * 遗留结论卡＝cluster.headline/版式 + 板块 label + subCard 树。
 */
export function renderClusterCardText(cluster: CanvasCluster, nodes: CanvasNode[]): string {
  const out: string[] = [`主题：${cluster.title?.trim() || '(未命名)'}`];
  if (cluster.headline?.trim()) out.push(`结论：${cluster.headline.trim()}`); // 遗留卡才有
  if (cluster.archetype === 'chain') out.push(`版式：chain（有序步骤）${cluster.loopNote ? ` 回环：${cluster.loopNote}` : ''}`);
  out.push('内容：');
  const sorted = [...nodes].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
  for (const n of sorted) {
    out.push(`- ${n.label}`);
    if (n.detail?.summary?.trim()) out.push(`  摘要：${n.detail.summary.trim()}`);
    for (const s of n.detail?.sections ?? []) renderSection(s, '  ', out);
    const sub = n.detail?.subCard;
    if (sub) {
      if (sub.archetype !== 'points') out.push(`  (子级版式：${sub.archetype}${sub.loop ? `，回环：${sub.loop}` : ''})`);
      renderSubItems(sub.items, '  ', out);
    }
  }
  return out.join('\n');
}

// ── 落地（DB 操作，仅 Tauri）──────────────────────────────────────────────────
export interface ClusterDedupDeps {
  /** 可注入判定（测试打桩）；缺省走真实模型 judgeDuplicate。仅拼接兜底路径使用。 */
  judge?: (primary: CanvasNode, candidate: CanvasNode) => Promise<JudgeResult>;
  /** 可注入整合重写（测试打桩）；缺省走真实模型 mergeCards */
  rewrite?: (existingText: string, incomingText: string) => Promise<ExtractedCard>;
}

/** 用户痕迹节点（origin/nodeSource）与内容节点不进重写范围，整合后原样保留。 */
const isProtectedNode = (n: CanvasNode): boolean =>
  n.nodeType === 'content'
  || n.nodeSource === 'user'
  || n.detail?.origin === 'user'
  || n.detail?.origin === 'user-edited';

/**
 * same_as 落地（BEV-295 整合重写）：把候选簇并入 target。
 *
 * 主路径「整合重写」：两卡完整内容一次 LLM 调用重写成一张消化过的卡 →
 *   1) 卡面字段落 target（title/headline 在 target.userEdited 时保留原值，不覆盖用户改动）；
 *   2) target 的 AI 板块删除、重写板块插入；用户痕迹板块 / 内容节点原样保留、顺延排在末尾；
 *   3) 候选来源消息转记 target（保总结边界），删候选簇。
 *
 * 兜底路径「拼接合并」（重写失败 / 空卡）：候选节点改挂 + planLocalDedup 两两判重软合并，
 * 行为与 BEV-261 旧版一致。两条路径最后都删候选、转记来源。
 */
export async function mergeClusterInto(
  target: CanvasCluster,
  candidate: CanvasCluster,
  deps: ClusterDedupDeps = {},
): Promise<void> {
  if (!isTauri()) return;
  const targetNodes = await loadClusterNodes(target.id);
  const candidateNodes = await loadClusterNodes(candidate.id);

  const preserved = targetNodes.filter(isProtectedNode);
  const rewritable = targetNodes.filter(n => !isProtectedNode(n));

  const rewrite = deps.rewrite ?? mergeCards;
  try {
    const card = await rewrite(
      renderClusterCardText(target, rewritable),
      renderClusterCardText(candidate, candidateNodes),
    );
    if (isEmptyCard(card)) throw new Error('整合结果为空卡');

    // BEV-297：整合结果升级为统一卡片模型——archetype 置哨兵 'card'、headline 清空
    //（结论已入 node.label；target 被用户编辑过时 title/headline 保留原值不覆盖）。
    await updateClusterCardAuto(target.id, {
      title: target.userEdited ? undefined : (card.title || undefined),
      headline: target.userEdited ? undefined : '',
      archetype: 'card',
      loopNote: null,
    });
    for (const n of rewritable) await deleteNode(n.id);
    // 一卡一行：整合卡 = 单节点（结论 + 摘要 + 积木）；用户痕迹板块顺延其后原样保留
    await insertNode({
      id: crypto.randomUUID(),
      bookId: target.bookId,
      projectId: target.projectId,
      clusterId: target.id,
      label: card.conclusion,
      detail: { role: card.sections.length ? 'concept' : 'point', summary: card.summary, sections: card.sections, origin: 'ai' },
      orderIndex: 0,
      nodeSource: 'ai',
      derivedFromNodeId: null,
      positionX: 0,
      positionY: 0,
      positionLocked: false,
      createdAt: Date.now(),
    });
    if (preserved.length > 0) {
      await updateNodeOrderIndexes(preserved.map((n, i) => ({ id: n.id, orderIndex: i + 1 })));
    }
    console.log(`%c[cluster-merge]%c 整合重写 → 「${card.title}」 · ${card.sections.length} 积木 · 保留用户板块 ${preserved.length}`,
      'color:#0a7;font-weight:bold', 'color:inherit');
  } catch (e) {
    // 兜底：拼接合并（旧 BEV-261 行为）——绝不让 same_as 落地失败
    console.warn('[cluster-merge] 整合重写失败，退回拼接合并:', e);
    const judge = deps.judge ?? judgeDuplicate;
    for (const n of candidateNodes) {
      await updateNodeCluster(n.id, target.id, n.positionX, n.positionY, false);
    }
    const movedIds = new Set(candidateNodes.map(n => n.id));
    const merged = await loadClusterNodes(target.id);
    const moved = merged.filter(n => movedIds.has(n.id));
    const existing = merged.filter(n => !movedIds.has(n.id));
    const plans = await planLocalDedup(moved, existing, judge);
    for (const p of plans) await mergeNodes(p.primaryId, [p.secondaryId]);
  }

  if (candidate.sourceMessageId) {
    await recordMergedSourceMessage(target.id, candidate.sourceMessageId).catch(e =>
      console.warn('[cluster-merge] 来源转记失败（总结边界可能回退）:', e));
  }
  await deleteCluster(candidate.id);
}

/** child_of 落地 / 反挂：改簇父簇。null = 一级。 */
export async function reparentCluster(clusterId: string, parentId: string | null): Promise<void> {
  if (!isTauri()) return;
  await updateClusterParent(clusterId, parentId);
}
