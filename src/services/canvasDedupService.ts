/**
 * canvasDedupService.ts — 节点去重引擎（BEV-200 / 去重② BEV-203-A：关键词召回版）
 *
 * 提炼出新卡后异步回看「这个概念是不是已经有了」：
 *   召回（关键词）→ 模型三档判定 → 闸门（静默合并 / 待确认 / 标记 / 不动）。
 * 静默合并直接调 BEV-202 的 mergeNodes 落地，其余写进 canvas_merge_suggestions（供 BEV-204 渲染）。
 * 本层只产出 + 执行静默合并，不渲染任何 UI；向量召回（别名/跨语言）留给 BEV-203-B。
 *
 * 范围（BEV-207）：按节点锚点取「容器召回池」——book 锚卡比该书的概念池，project 锚卡（主题全景里
 * 提炼出的卡）比该项目的概念池；两镜头共用同一套召回/判定/闸门/合并链路，互不串池。判定/网络任何
 * 失败一律按 'different' 兜底（不合并、不误伤），与「召回松 / 静默严」一致。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import { EXTRACT_MODEL, THINKING_OFF } from './deepseekModels';
import { getDb } from './db';
import { isTauri } from './env';
import {
  mergeNodes, loadNodesByIds, loadBookConceptNodes, loadProjectConceptNodes,
  type CanvasNode, type Section,
} from './canvasService';
import { embedBatch, getSiliconflowKey } from './embeddingService';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

type DbLike = Awaited<ReturnType<typeof getDb>>;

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

// ── 关键词召回（撒网）──────────────────────────────────────────────────────────
/**
 * 在召回池里找 target 的同名候选：规范化后相等，或一个包含另一个（多巴胺 ⊂ 多巴胺与成瘾）。
 * 排除：自己、同一出生批次（同批不互合）、内容节点。高召回、宁多勿漏——是否同一实体由模型定。
 */
export function recallKeywordCandidates(target: CanvasNode, pool: CanvasNode[]): CanvasNode[] {
  const tn = normalizeLabel(target.label);
  if (!tn) return [];
  return pool.filter(p =>
    p.id !== target.id &&
    p.nodeType !== 'content' &&
    !!p.birthBatchId && p.birthBatchId !== target.birthBatchId &&
    labelOverlap(tn, normalizeLabel(p.label)),
  );
}

function labelOverlap(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 2 && long.includes(short);
}

// ── 向量召回（撒网·语义层 BEV-203-B 轻量版）────────────────────────────────────────
// 抓「名字不像、意思一样」的同实体：跨语言（dopamine↔多巴胺）/ 别名（DA / 奖赏分子）/ 换措辞。
// 轻量版：不持久化向量，去重时现算同书召回池的「标题+摘要」向量、前端比 cosine。
// 阈值放松（高召回，宁多勿漏）——是否同一实体仍由模型判定（召回松 / 静默严）。
// 无 SiliconFlow key 或 embed 失败 → 自动降级为只用关键词召回，不报错。
export const EMBED_RECALL_THRESHOLD = 0.5;

/** 节点的向量化文本：标题 + 摘要（BEV-200：标题为主、不连积木，求「同一实体」信号最稳）。 */
function embedText(node: CanvasNode): string {
  const s = node.detail?.summary?.trim();
  return s ? `${node.label}\n${s}` : node.label;
}

/** 余弦相似度（真算，不假设已归一化）。维度不符 / 空向量 → 0。 */
export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * 语义召回：池里与 target 向量相似度 ≥ 阈值的候选。排除同上（自己 / 同批 / 内容 / 无向量）。
 * vecById 缺 target 向量（无 key / embed 失败）时返回空 → 退化为只用关键词。
 */
export function recallEmbedCandidates(
  target: CanvasNode, pool: CanvasNode[], vecById: Map<string, number[]>,
  threshold = EMBED_RECALL_THRESHOLD,
): CanvasNode[] {
  const tv = vecById.get(target.id);
  if (!tv) return [];
  return pool.filter(p => {
    if (p.id === target.id || p.nodeType === 'content') return false;
    if (!p.birthBatchId || p.birthBatchId === target.birthBatchId) return false;
    const pv = vecById.get(p.id);
    return pv ? cosine(tv, pv) >= threshold : false;
  });
}

/** 关键词 ∪ 向量 候选并集（按 id 去重，按 createdAt 升序，最早的老卡优先当主）。 */
function unionRecall(node: CanvasNode, pool: CanvasNode[], vecById: Map<string, number[]>): CanvasNode[] {
  const byId = new Map<string, CanvasNode>();
  for (const c of recallKeywordCandidates(node, pool)) byId.set(c.id, c);
  for (const c of recallEmbedCandidates(node, pool, vecById)) byId.set(c.id, c);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}

// ── 三档判定（模型读两张卡完整内容）──────────────────────────────────────────────
export type DedupVerdict = 'duplicate' | 'facet' | 'different';
export interface JudgeResult {
  verdict: DedupVerdict;
  /** 卡B（候选/新）中与卡A（主/已有）实质重复的积木下标，供 BEV-204 融合「重复收起」 */
  dupBlocks: number[];
}
const SAFE_DIFFERENT: JudgeResult = { verdict: 'different', dupBlocks: [] };

const JUDGE_SYSTEM = `你在判断「两张知识卡片是不是同一个实体」，用于知识画布去重。只输出 JSON，不要任何多余文字。
三档判定：
- "duplicate"（真重复）：同一个实体、同一个侧面，应合并。例：「多巴胺」vs「多巴胺」。
- "facet"（同一实体不同侧面）：同一个实体，但角度/子问题不同，应各自保留、互相标注。例：「多巴胺与成瘾」vs「多巴胺与动机」。
- "different"（不是一回事）：不同实体，或同名异义（名字相同但概念不同）。例：「多巴胺」vs「血清素」；「心智模型（认知）」vs「模型（机器学习）」。**同名异义必须判 different，绝不可判 duplicate。**
再输出 dupBlocks：卡B（候选/新）的「内容积木」里，与卡A（主/已有）实质重复的积木下标数组（无则 []）。
严格输出：{"verdict":"duplicate|facet|different","dupBlocks":[整数,...]}`;

/** 调模型判定两张卡是否同一实体。primary=主/已有，candidate=副/新。任何失败按 different 兜底。 */
export async function judgeDuplicate(primary: CanvasNode, candidate: CanvasNode): Promise<JudgeResult> {
  try {
    const apiKey = await getApiKey();
    if (!apiKey) return SAFE_DIFFERENT;
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: EXTRACT_MODEL,
        thinking: THINKING_OFF,
        messages: [
          { role: 'system', content: JUDGE_SYSTEM },
          { role: 'user', content: `卡A（主/已有）：\n${renderCard(primary)}\n\n卡B（候选/新）：\n${renderCard(candidate)}` },
        ],
        temperature: 0.1,
        max_tokens: 512,
      }),
    });
    if (!res.ok) return SAFE_DIFFERENT;
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content ?? '';
    const raw = parseJsonLoose<{ verdict?: string; dupBlocks?: unknown }>(content);
    const verdict: DedupVerdict =
      raw.verdict === 'duplicate' || raw.verdict === 'facet' ? raw.verdict : 'different';
    const nSec = candidate.detail?.sections.length ?? 0;
    const dupBlocks = Array.isArray(raw.dupBlocks)
      ? [...new Set(raw.dupBlocks.filter((x): x is number => Number.isInteger(x) && x >= 0 && x < nSec))]
      : [];
    return { verdict, dupBlocks };
  } catch (e) {
    console.warn('[dedup] 判定失败，按 different 兜底:', e);
    return SAFE_DIFFERENT;
  }
}

/** 把一张卡渲染成给模型读的纯文本（标题 + 摘要 + 编号积木）。积木下标与 dupBlocks 对齐。 */
function renderCard(node: CanvasNode): string {
  const d = node.detail;
  const lines = [`标题：${node.label}`];
  if (d?.summary) lines.push(`摘要：${d.summary}`);
  const secs = d?.sections ?? [];
  if (secs.length) {
    lines.push('内容积木：');
    secs.forEach((s, i) => lines.push(`[${i}] ${renderSection(s)}`));
  }
  return lines.join('\n');
}

function renderSection(s: Section): string {
  const t = s.title ? `（${s.title}）` : '';
  switch (s.type) {
    case 'text': return `文本${t}：${s.body}`;
    case 'list': return `清单${t}：${s.items.join('；')}`;
    case 'table': return `表格${t}：${[s.headers.join(' | '), ...s.rows.map(r => r.join(' | '))].join(' / ')}`;
    case 'timeline': return `时间线${t}：${s.items.map(it => `${it.time}-${it.label}`).join('；')}`;
    case 'quote': return `引用${t}：${s.body}${s.source ? `（${s.source}）` : ''}`;
  }
}

// ── 闸门（纯函数）────────────────────────────────────────────────────────────────
export type DedupAction = 'silent_merge' | 'confirm_merge' | 'mark' | 'none';

/**
 * 闸门（BEV-200 §静默门槛 + 评审「合并保守、标记大方」）：
 *  - different → 不动；facet → 标记（倒向标记，不硬合）；
 *  - duplicate 且规范化后**完全相同** → 静默合并；duplicate 但名字不同（别名）→ 一律待确认。
 */
export function decideGate(verdict: DedupVerdict, primaryLabel: string, candidateLabel: string): DedupAction {
  if (verdict === 'different') return 'none';
  if (verdict === 'facet') return 'mark';
  return normalizeLabel(primaryLabel) === normalizeLabel(candidateLabel) ? 'silent_merge' : 'confirm_merge';
}

// ── 编排：对一批新节点跑去重 ──────────────────────────────────────────────────────
export interface DedupDeps {
  /** 可注入的判定函数（测试打桩用）；缺省走真实模型 judgeDuplicate */
  judge?: (primary: CanvasNode, candidate: CanvasNode) => Promise<JudgeResult>;
  /** 可注入的向量化函数（测试免网络）；缺省走 SiliconFlow embedBatch，无 key / 失败时降级为关键词召回 */
  embed?: (texts: string[]) => Promise<number[][]>;
}

/** 缺省向量化：SiliconFlow embedBatch；无 key 返回空 → 调用方降级为关键词召回。 */
async function defaultEmbed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const apiKey = await getSiliconflowKey();
  if (!apiKey) return [];
  return embedBatch(texts, apiKey);
}

/** 现算一份召回池的向量（轻量版，不落库）。embed 失败 / 数量不符 → 返回空 Map（降级关键词）。 */
async function computeVectors(
  pool: CanvasNode[], embed: (texts: string[]) => Promise<number[][]>,
): Promise<Map<string, number[]>> {
  const map = new Map<string, number[]>();
  if (pool.length === 0) return map;
  let vecs: number[][] = [];
  try {
    vecs = await embed(pool.map(embedText));
  } catch (e) {
    console.warn('[dedup] 向量召回降级（embed 失败，改用关键词）:', e);
    return map;
  }
  if (vecs.length === pool.length) pool.forEach((n, i) => map.set(n.id, vecs[i]));
  return map;
}
export interface DedupOutcome {
  /** 本次静默合并的张数（用于 UI 出可撤销提示） */
  silentMerged: number;
  /** 本次写入的「待确认合并」建议数（进顶部评审面板，需用户确认） */
  pending: number;
  /** 本次写入的「标记侧面」建议数（同一实体不同侧面，落卡上「另N处」角标，被动、无需确认） */
  marked: number;
  /** 本次静默合并明细：供 UI 出「『X』已自动合并 · 撤销」提示（撤销 = undoAutoMerge(suggestionId)） */
  autoMerges: { suggestionId: string; label: string }[];
}

/** 节点的去重容器锚点（BEV-207）：book 锚 → 书；project 锚 → 项目；无锚（异常）→ null。 */
type DedupAnchor = { kind: 'book' | 'project'; id: string };
function nodeAnchor(n: CanvasNode): DedupAnchor | null {
  if (n.bookId) return { kind: 'book', id: n.bookId };
  if (n.projectId) return { kind: 'project', id: n.projectId };
  return null;
}
const anchorPoolKey = (a: DedupAnchor) => `${a.kind}:${a.id}`;

/**
 * 对一批新生节点跑去重（提炼落库后异步调用，不挡提炼）。
 * 按锚点取容器召回池（book 锚=书池 / project 锚=项目池，两镜头共用一套引擎，互不串）；
 * 逐个新卡召回 → 判定 → 闸门：静默合并即时落地，其余写建议表。
 */
export async function runDedupForNodes(newNodeIds: string[], deps: DedupDeps = {}): Promise<DedupOutcome> {
  const outcome: DedupOutcome = { silentMerged: 0, pending: 0, marked: 0, autoMerges: [] };
  if (!isTauri() || newNodeIds.length === 0) return outcome;
  const judge = deps.judge ?? judgeDuplicate;
  const embed = deps.embed ?? defaultEmbed;
  const db = await getDb();

  const newNodes = await loadNodesByIds(newNodeIds);
  const conceptNew = newNodes.filter(n => n.nodeType !== 'content' && nodeAnchor(n));
  if (conceptNew.length === 0) return outcome;

  // 同容器（书 or 项目）共用一份召回池 + 一份现算向量（轻量版：池含新卡，整池一次向量化）
  const poolByAnchor = new Map<string, CanvasNode[]>();
  const vecByAnchor = new Map<string, Map<string, number[]>>();
  for (const node of conceptNew) {
    const a = nodeAnchor(node)!;
    const key = anchorPoolKey(a);
    if (poolByAnchor.has(key)) continue;
    const pool = a.kind === 'book'
      ? await loadBookConceptNodes(a.id)
      : await loadProjectConceptNodes(a.id);
    poolByAnchor.set(key, pool);
    vecByAnchor.set(key, await computeVectors(pool, embed));
  }

  for (const node of conceptNew) {
    const key = anchorPoolKey(nodeAnchor(node)!);
    const pool = poolByAnchor.get(key) ?? [];
    const vecById = vecByAnchor.get(key) ?? new Map<string, number[]>();
    const cands = unionRecall(node, pool, vecById); // 关键词 ∪ 向量
    await dedupeOneAgainstPool(db, node, pool, cands, judge, outcome, vecById);
  }
  return outcome;
}

// ── 调试可观测（BEV-207 验收用）：把每个新卡的「召回 → 相似度 → 判定 → 闸门 → 结果」打到控制台 ──────
// 默认关；在 app 控制台执行 `localStorage.dedupDebug='1'` 开启（BEV-207 验收后转为按需排查）。测试/无 WebView 环境无 localStorage → 自动静默。
function dedupLogOn(): boolean {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem('dedupDebug') === '1'; }
  catch { return false; }
}
const ACTION_CN: Record<DedupAction, string> = {
  silent_merge: '静默合并', confirm_merge: '待确认合并', mark: '标记侧面', none: '不处理',
};

/**
 * 对单张卡跑「判定 → 闸门 → 合并 / 建议」：逐个候选试，命中 silent/confirm 即合并 / 写确认建议并收口；
 * 否则若有 facet 命中写一条侧面标记。增量去重(runDedupForNodes)与回扫(runDedupForExistingProject)共用一条路径。
 * vecById 仅供控制台日志展示余弦相似度，不参与判定。
 */
async function dedupeOneAgainstPool(
  db: DbLike, node: CanvasNode, pool: CanvasNode[], cands: CanvasNode[],
  judge: (primary: CanvasNode, candidate: CanvasNode) => Promise<JudgeResult>,
  outcome: DedupOutcome,
  vecById?: Map<string, number[]>,
): Promise<void> {
  const log = dedupLogOn();
  if (log) {
    const tv = vecById?.get(node.id);
    console.groupCollapsed(`%c[去重]%c 新卡「${node.label}」 召回 ${cands.length} 个候选`,
      'color:#3b82f6;font-weight:700', 'color:inherit');
    for (const c of cands) {
      const kw = labelOverlap(normalizeLabel(node.label), normalizeLabel(c.label)) ? '关键词✓' : '关键词✗';
      const cv = vecById?.get(c.id);
      const sim = tv && cv ? cosine(tv, cv).toFixed(3) : '—';
      console.log(`  候选「${c.label}」　${kw}　余弦相似度=${sim}`);
    }
    if (cands.length === 0) console.log('  （无候选 → 保留独立，不调模型）');
  }
  if (cands.length === 0) { if (log) console.groupEnd(); return; }
  let firstFacet: { cand: CanvasNode; dupBlocks: number[] } | null = null;
  let handled = false;
  for (const cand of cands) {
    const { verdict, dupBlocks } = await judge(cand, node);
    const action = decideGate(verdict, cand.label, node.label);
    if (log) console.log(`  判定 vs「${cand.label}」→ 模型判「${verdict}」→ 闸门「${ACTION_CN[action]}」`);
    if (action === 'silent_merge' || action === 'confirm_merge') {
      await applyDuplicate(db, node, cand, pool, action, dupBlocks, outcome);
      if (log) console.log(`%c  ✓ ${action === 'silent_merge' ? '已静默合并并入「' + cand.label + '」' : '已写入「待确认」（vs「' + cand.label + '」）'}`, 'color:#16a34a;font-weight:600');
      handled = true;
      break; // 一处重复即收口，不再继续比对
    }
    if (action === 'mark' && !firstFacet) firstFacet = { cand, dupBlocks };
  }
  if (!handled && firstFacet) {
    await insertSuggestion(db, {
      node, existing: firstFacet.cand, verdict: 'facet', action: 'mark',
      status: 'pending', mergeGroupId: null, dupBlocks: firstFacet.dupBlocks,
    });
    outcome.marked++;
    if (log) console.log(`%c  ◐ 标记「另一处也讲到」（vs「${firstFacet.cand.label}」）`, 'color:#ca8a04;font-weight:600');
  }
  if (log) {
    if (!handled && !firstFacet) console.log('%c  · 无重复 → 保留独立', 'color:#888');
    console.groupEnd();
  }
}

/**
 * 对一个项目（主题全景）的已有概念卡跑一遍去重（手动「整理重复」入口，BEV-222）。
 * 新→旧逐张比「更早的卡」：命中并入更早者（主=先到，与增量去重一致）；
 * 跳过已在合并组的卡 → 幂等（重复点不再合并、不刷建议、不拆已成组）。
 */
export async function runDedupForExistingProject(projectId: string, deps: DedupDeps = {}): Promise<DedupOutcome> {
  const outcome: DedupOutcome = { silentMerged: 0, pending: 0, marked: 0, autoMerges: [] };
  if (!isTauri()) return outcome;
  const judge = deps.judge ?? judgeDuplicate;
  const embed = deps.embed ?? defaultEmbed;
  const db = await getDb();

  const pool = await loadProjectConceptNodes(projectId);
  if (pool.length < 2) return outcome;
  const vecById = await computeVectors(pool, embed);

  // 新→旧：每张未成组卡跟「更早的卡」比，命中并入更早者（最早卡 primaryOf 恒为自身，主卡判定不受池快照滞后影响）
  const ordered = [...pool].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  for (const node of ordered) {
    if (node.mergeGroupId) continue; // 已去过重 → 跳过（幂等）
    const older = pool.filter(p =>
      p.createdAt < node.createdAt || (p.createdAt === node.createdAt && p.id < node.id));
    const cands = unionRecall(node, older, vecById);
    await dedupeOneAgainstPool(db, node, pool, cands, judge, outcome, vecById);
  }
  return outcome;
}

async function applyDuplicate(
  db: DbLike, node: CanvasNode, cand: CanvasNode, pool: CanvasNode[],
  action: 'silent_merge' | 'confirm_merge', dupBlocks: number[], outcome: DedupOutcome,
): Promise<void> {
  if (action === 'silent_merge') {
    const primaryId = primaryOf(cand, pool); // 主 = 先到的老卡（已有组则沿用组内主，守增量稳定）
    const groupId = await mergeNodes(primaryId, [node.id]);
    const suggestionId = await insertSuggestion(db, {
      node, existing: cand, verdict: 'duplicate', action: 'auto_merged',
      status: 'applied', mergeGroupId: groupId, dupBlocks,
    });
    outcome.silentMerged++;
    outcome.autoMerges.push({ suggestionId, label: cand.label });
  } else {
    await insertSuggestion(db, {
      node, existing: cand, verdict: 'duplicate', action: 'confirm_merge',
      status: 'pending', mergeGroupId: null, dupBlocks,
    });
    outcome.pending++;
  }
}

/** 候选若已在某合并组 → 用该组现有的主（守「主先到、已在画布」）；否则候选自己当主。 */
function primaryOf(cand: CanvasNode, pool: CanvasNode[]): string {
  if (!cand.mergeGroupId) return cand.id;
  const primary = pool.find(p => p.mergeGroupId === cand.mergeGroupId && p.mergeIsPrimary);
  return primary?.id ?? cand.id;
}

/** 落库到 canvas_merge_suggestions 的动作（与闸门 DedupAction 不同：静默合并已落地，故记 'auto_merged'） */
type SuggestionAction = 'auto_merged' | 'confirm_merge' | 'mark';

interface SuggestionInput {
  node: CanvasNode;       // 副/新
  existing: CanvasNode;   // 主/已有
  verdict: DedupVerdict;
  action: SuggestionAction;
  status: 'pending' | 'applied';
  mergeGroupId: string | null;
  dupBlocks: number[];
}

async function insertSuggestion(db: DbLike, s: SuggestionInput): Promise<string> {
  const id = crypto.randomUUID();
  await db.execute(
    `INSERT INTO canvas_merge_suggestions
       (id, book_id, project_id, existing_node_id, new_node_id, verdict, action, status, merge_group_id, dup_blocks, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, s.node.bookId, s.node.projectId, s.existing.id, s.node.id,
     s.verdict, s.action, s.status, s.mergeGroupId,
     s.dupBlocks.length ? JSON.stringify(s.dupBlocks) : null, Date.now()],
  );
  return id;
}
