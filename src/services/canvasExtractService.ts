/**
 * canvasExtractService.ts — 对话驱动画布（BEV-113 / C1 BEV-118 / C 方案 S2 BEV-129）AI 提取层
 *
 * 输入一条 AI 回复文本，调用 DeepSeek 按「边界规则」提取一张富节点有向图：
 *   - 静态属性（定义/例子/区别/特点）→ 进节点 sections（5 积木：text/list/table/timeline/quote）
 *   - 推理步骤链（真实因果/先后）→ 才画成边；并列不串、关系 type 4 选 1、图可以很轻
 *
 * 节点产出 { label, role, summary, sections } → 收敛为 ExtractedNode.detail（NodeDetail | null）。
 * 模型调用走 llm/llmClient（任务名 canvasExtract，超时+重试+流空闲兜底），关思考。
 *
 * 返回的 nodes 已分配好 nodeId；edges 的 source/target 已按 AI 返回的 index 解析为 nodeId。
 * - nodes 为空 → 视为「无可提炼结构」（上层提示，不入库）
 * - 解析彻底失败 → throw（上层提示「提炼失败，请重试」）；不降级为单节点
 */

import { chatComplete, chatStream } from './llm/llmClient';
import { EXTRACT_MAX_TOKENS } from './llm/models';
import {
  SYSTEM_PROMPT, buildUserPrompt, buildRevisePrompt, MAX_NODES, MAX_EDGES,
} from './prompts/canvasExtract';
import { parseJsonLoose } from './jsonParse';
import type { BookContext } from './aiChatService';
import {
  REL_TYPES, REL_LABEL_CN, sanitizeSections,
  type RelationshipType, type NodeDetail, type NodeRole,
} from './canvasService';

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface ExtractedNode {
  id: string;
  label: string;
  /** 富节点结构化详情。S2 抽取的节点恒有 detail（内容稀薄时为卡片外壳 {role, 空摘要, 空积木}）；
   *  null 严格保留给 S2 之前的旧节点（S1 契约），抽取层不再产出 null。 */
  detail: NodeDetail;
}

export interface ExtractedEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  relationshipType: RelationshipType;
  relationshipLabel: string;
}

export interface ExtractedGraph {
  nodes: ExtractedNode[];
  edges: ExtractedEdge[];
  /** 簇主题：结合「用户问题 + AI 回复」提炼的一句话标题（BEV-153）。
   *  normalizeGraph 恒会产出（可能空串）；类型上可选仅为兼容历史测试夹具。 */
  title?: string;
}

/**
 * BEV-165 首版草图提速：流式抽取的实时进度。
 * 边收边扫描已生成 JSON 里的 title / label，把"识别到的概念"即时报给 UI——
 * 总耗时不变，但用户首字 1-3 秒就看到进度，替代零反馈的死等转圈。
 */
export interface ExtractProgress {
  /** 已识别的簇主题（出现一次后保持） */
  title?: string;
  /** 已识别的节点名（累积、去重） */
  labels: string[];
}

type ProgressCb = (p: ExtractProgress) => void;

/**
 * 从（可能未收完的）抽取 JSON 文本里扫出"已闭合"的 title 与全部 label（按出现顺序，含潜在重复）。
 * 半截的字符串（引号尚未配对）天然不匹配，故流式途中只会读到完整字段——无需等整段 JSON 收完。
 * 纯函数，供流式进度增量上报使用（去重由调用方维护跨片状态）。
 */
export function parseExtractProgress(text: string): { title?: string; labels: string[] } {
  const tm = text.match(/"title"\s*:\s*"([^"]+)"/);
  const labels: string[] = [];
  const re = /"label"\s*:\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) labels.push(m[1]);
  return { title: tm ? tm[1] : undefined, labels };
}

// 簇主题标题长度护栏（模型偶尔超长时硬截）
const TITLE_MAX = 40;

// ── Prompt 已集中到 prompts/canvasExtract.ts（EXTRACT_RULES + 抽取/重出构建器）─────

// ── JSON 解析容错 ──────────────────────────────────────────────────────────────

interface RawNode {
  index?: number;
  label?: string;
  role?: string;
  summary?: string;
  sections?: unknown;
}
interface RawEdge { source?: number; target?: number; relationship_type?: string; relationship_label?: string }
interface RawGraph { title?: string; nodes?: RawNode[]; edges?: RawEdge[] }

// ── 主流程 ──────────────────────────────────────────────────────────────────

/**
 * 抽取与重出共用的模型调用：仅 user prompt 不同，请求体 / 容错 / 解析完全一致。
 * 传入 onProgress → 走流式（实时报进度，BEV-165）；不传 → 走非流式（原行为，测试夹具沿用）。
 * 两条路径最终都走同一套 parseJsonLoose + normalizeGraph，无质量差异。
 * 流式空闲超时 / 非流式整段超时 / 429、5xx 重试均由 llmClient（aiFetch + sse）兜底。
 */
async function callExtractModel(userPrompt: string, onProgress?: ProgressCb): Promise<ExtractedGraph> {
  const messages = [
    { role: 'system' as const, content: SYSTEM_PROMPT },
    { role: 'user' as const, content: userPrompt },
  ];
  // 关思考：不再产生隐藏推理 token，整个预算给到 JSON 正文，消除截断风险（非思考模式方可用 temperature）。
  // 流式头部先到（60s 足够）；非流式头部在生成完毕后才到，超时须覆盖整段生成。
  const opts = { thinking: false, temperature: 0.1, maxTokens: EXTRACT_MAX_TOKENS };

  let content: string;
  let finishReason: string;
  if (onProgress) {
    // 边收边扫描累积正文里的 title / label：title 一旦出现即固定，label 跨片去重后只报新增的
    let currentTitle: string | undefined;
    const seenLabels = new Set<string>();
    const scan = (full: string) => {
      const { title, labels } = parseExtractProgress(full);
      if (title) currentTitle = title;
      let fresh = false;
      for (const l of labels) {
        if (!seenLabels.has(l)) { seenLabels.add(l); fresh = true; }
      }
      if (currentTitle || fresh) onProgress({ title: currentTitle, labels: [...seenLabels] });
    };
    ({ content, finishReason } = await chatStream(
      'canvasExtract', messages, { onBatch: scan }, { ...opts, timeoutMs: 60_000 },
    ));
  } else {
    ({ content, finishReason } = await chatComplete(
      'canvasExtract', messages, { ...opts, timeoutMs: 120_000 },
    ));
  }

  // 额度耗尽 → 输出被截断；不静默吞残缺 JSON，给出明确原因让上层提示重试
  if (finishReason === 'length') {
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }

  const raw = parseJsonLoose<RawGraph>(content);
  return normalizeGraph(raw);
}

export async function extractLogicGraph(
  messageContent: string,
  ctx: BookContext,
  question?: string,
  onProgress?: ProgressCb,
): Promise<ExtractedGraph> {
  return callExtractModel(buildUserPrompt(messageContent, ctx, question), onProgress);
}

/**
 * 重出修正（BEV-134 单轮自然语言修正）：传入上一版图 + 用户一句修正指令，重出整张图。
 * 复用 extractLogicGraph 的请求体 / normalizeGraph / sanitizeSections，全程同一容错路径。
 * 单轮：调用方负责「一次发送 = 一次调用、无自动多轮」。
 */
export async function reviseLogicGraph(
  prev: ExtractedGraph,
  instruction: string,
  ctx: BookContext,
  onProgress?: ProgressCb,
): Promise<ExtractedGraph> {
  return callExtractModel(buildRevisePrompt(prev, instruction, ctx), onProgress);
}

/**
 * 把单个 raw 节点收敛为富节点详情。S2 产出的节点恒有 detail——即便 AI 只给了 label
 * （摘要、积木皆空），也返回卡片外壳 {role, '', []}，由渲染层显示为「标题+角色标签」的
 * 一致卡片，而非回退旧小标签。null 严格保留给 S2 之前的旧节点（S1 契约），此处不再产出 null。
 */
function toDetail(n: RawNode): NodeDetail {
  const role: NodeRole = n.role === 'concept' ? 'concept' : 'point';
  const summary = typeof n.summary === 'string' ? n.summary.trim() : '';
  const sections = sanitizeSections(n.sections);
  return { role, summary, sections };
}

/** 将模型返回的 index 引用转换为稳定 nodeId，并做约束/有效性过滤 + 逐积木净化 */
function normalizeGraph(raw: RawGraph): ExtractedGraph {
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, TITLE_MAX) : '';
  const rawNodes = (raw.nodes ?? [])
    .filter(n => typeof n?.label === 'string' && n.label.trim().length > 0)
    .slice(0, MAX_NODES);

  // index → nodeId 映射（以数组下标兜底，兼容模型不给 index 的情况）
  const indexToId = new Map<number, string>();
  const nodes: ExtractedNode[] = rawNodes.map((n, i) => {
    const id = crypto.randomUUID();
    const idx = typeof n.index === 'number' ? n.index : i;
    indexToId.set(idx, id);
    return { id, label: n.label!.trim(), detail: toDetail(n) };
  });

  if (nodes.length === 0) return { nodes: [], edges: [], title };

  const edges: ExtractedEdge[] = [];
  for (const e of raw.edges ?? []) {
    if (edges.length >= MAX_EDGES) break;
    const sourceId = indexToId.get(e.source as number);
    const targetId = indexToId.get(e.target as number);
    if (!sourceId || !targetId || sourceId === targetId) continue;

    const type = REL_TYPES.includes(e.relationship_type as RelationshipType)
      ? (e.relationship_type as RelationshipType)
      : null;
    if (!type) continue;

    const label = (typeof e.relationship_label === 'string' && e.relationship_label.trim())
      ? e.relationship_label.trim()
      : REL_LABEL_CN[type];

    edges.push({
      id: crypto.randomUUID(),
      sourceNodeId: sourceId,
      targetNodeId: targetId,
      relationshipType: type,
      relationshipLabel: label,
    });
  }

  return { nodes, edges, title };
}

/**
 * 选新簇有向图的「根节点」——用于 S5（BEV-132）锚点边的连接目标（决策 B：连漏斗顶端）。
 * 规则：无入边（从不作为任何边 target）的节点即源头；多个源头优先 concept；
 * 全是有入边（罕见，如含环）则退回首个节点。空图返回 null。
 */
export function pickClusterRoot(graph: ExtractedGraph): ExtractedNode | null {
  if (graph.nodes.length === 0) return null;
  const targets = new Set(graph.edges.map(e => e.targetNodeId));
  const roots = graph.nodes.filter(n => !targets.has(n.id));
  return roots.find(n => n.detail.role === 'concept') ?? roots[0] ?? graph.nodes[0];
}
