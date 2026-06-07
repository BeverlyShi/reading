/**
 * canvasExtractService.ts — 对话驱动画布（BEV-113 / C1 BEV-118 / C 方案 S2 BEV-129）AI 提取层
 *
 * 输入一条 AI 回复文本，调用 DeepSeek 按「边界规则」提取一张富节点有向图：
 *   - 静态属性（定义/例子/区别/特点）→ 进节点 sections（5 积木：text/list/table/timeline/quote）
 *   - 推理步骤链（真实因果/先后）→ 才画成边；并列不串、关系 type 4 选 1、图可以很轻
 *
 * 节点产出 { label, role, summary, sections } → 收敛为 ExtractedNode.detail（NodeDetail | null）。
 * 复用 aiChatService 同款 appFetch + getApiKey；模型常量见 deepseekModels（flash + 关思考）。
 *
 * 返回的 nodes 已分配好 nodeId；edges 的 source/target 已按 AI 返回的 index 解析为 nodeId。
 * - nodes 为空 → 视为「无可提炼结构」（上层提示，不入库）
 * - 解析彻底失败 → throw（上层提示「提炼失败，请重试」）；不降级为单节点
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import type { BookContext } from './aiChatService';
import {
  REL_TYPES, REL_LABEL_CN, sanitizeSections,
  type RelationshipType, type NodeDetail, type NodeRole,
} from './canvasService';
import { EXTRACT_MODEL, THINKING_OFF, EXTRACT_MAX_TOKENS } from './deepseekModels';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

// 上限定位为「安全护栏」而非主动约束；主动控量靠 prompt 的「并列项合并为带 list 的节点」
const MAX_NODES = 10;
const MAX_EDGES = 12;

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
}

// ── Prompt ────────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = '你是知识结构提取助手，只返回 JSON，不输出其他任何内容。';

function buildUserPrompt(messageContent: string, ctx: BookContext): string {
  return `书名：${ctx.title}  作者：${ctx.author || '未知'}  章节：${ctx.currentChapter || '未知'}

把下面这段 AI 回复抽取成一张「富节点 + 关系」的知识图。

━━ 核心边界规则（最重要，逐条信息都先问自己）━━
· 静态属性（它是什么、和什么不同、有什么特点、举什么例子）→ 进该概念节点的 sections，不要画成边。
· 节点资格闸门（决定一段内容配不配做独立节点）：只有「能独立成立、且可能在别处复用或被再追问的主张 / 反驳 / 行动」才升级为画布节点。某个主张「内部怎么一步步运作」的机制 / 证据步骤（如 A 激活 B、B 再通知 C）不单独成节点。
· 机制步骤链 → 收进它所解释的那个主张节点的一个 timeline（或 list）积木，按步骤逐条列出，而不是拆成 N 个节点再用边串起来。
· 推理步骤链（多个各自独立成立的主张之间真有因果/先后）→ 才画成关系边。
· 图可以很轻甚至几乎没有：纯机制解释型回答就只产「1 个富节点（机制进 timeline 积木）+ 空 edges」，禁止为了凑图把机制内部步骤拆成节点硬造边。

━━ 节点 ━━
每个节点输出：
· label：3-10 字标题，不要用「等 / …」省略，细节进 sections。
· role："concept"（围绕展开的核心概念，分区丰富）或 "point"（独立成立的论点/反驳/行动节点，可只有简短说明；机制内部步骤不在此列，应收进 concept 的积木）。允许多个 concept。
· summary：折叠态显示的一行摘要。concept 必填；point 也尽量给一句（哪怕一句话概括），避免只有 label 的光杆节点。
· sections：节点内分区数组，每项按内容选 type（只能用下面 5 种，不要发明新 type）：
   - text     文本/定义     { "type":"text","title":"","body":"" }
   - list     例子/并列后果  { "type":"list","title":"","items":["",""] }
   - table    A vs B 对比    { "type":"table","title":"","headers":["",""],"rows":[["",""]] }
   - timeline 随时间演变     { "type":"timeline","title":"","items":[{"time":"","label":""}] }
   - quote    书中原文        { "type":"quote","title":"","body":"","source":"" }
没有合适分区内容的节点，sections 给空数组即可。

━━ 边 ━━
· relationship_type 只能 4 选 1：caused_by（因果）| composed_of（组成）| contrasts_with（对比，无方向）| supports（支撑）。
· relationship_label 用 2-4 字精确动词（如「引发」「损害」「扰乱」「最终导致」），但 type 仍须落在上面 4 类。
· 并列不串：同源的多个并列后果，各自从核心概念连出，禁止互相串成 A→B→C。
· 方向：caused_by A→B 表 A 导致 B；composed_of A→B 表 A 含 B；supports A→B 表 A 支撑 B；contrasts_with 无方向。

━━ 控量 ━━
· 节点 ≤ ${MAX_NODES}、边 ≤ ${MAX_EDGES}。内容多时，把并列项合并成一个带 list 的节点，保持图清爽。
· 若回复没有可提炼结构（纯反问/寒暄）→ 返回空 nodes 数组。

━━ 示例：机制链该收进积木、而不是拆成节点 ━━
回复大意：「熬夜看手机扰乱睡眠——蓝光激活视网膜 ipRGCs → ipRGCs 向大脑主时钟 SCN 发"天亮了"假信号 → SCN 抑制松果体分泌褪黑素，于是清醒焦虑。防蓝光眼镜没用，因为问题在大脑感光而非眼睛。根本办法是睡前 30-60 分钟远离屏幕。」
✓ 正确（3 个节点）：① 蓝光扰乱昼夜节律(concept)——把「ipRGCs 感光 → SCN 收到假信号 → 松果体停产褪黑素」三步放进一个 timeline 积木；② 防蓝光眼镜无效(point，反驳)；③ 睡前远离屏幕(point，行动)。边：①—contrasts_with—②、①—supports—③。
✗ 错误：把 ipRGCs / SCN / 松果体 各做成一个节点再用边串成链——这是把「①内部怎么运作」的机制步骤误当成了独立主张，画布会被冗余节点塞乱。

返回格式（只返回 JSON）：
{
  "nodes": [
    { "index": 0, "label": "", "role": "concept", "summary": "",
      "sections": [ { "type": "text", "title": "", "body": "" } ] }
  ],
  "edges": [
    { "source": 0, "target": 1, "relationship_type": "caused_by", "relationship_label": "" }
  ]
}

AI 回复：${messageContent}`;
}

// ── JSON 解析容错 ──────────────────────────────────────────────────────────────

interface RawNode {
  index?: number;
  label?: string;
  role?: string;
  summary?: string;
  sections?: unknown;
}
interface RawEdge { source?: number; target?: number; relationship_type?: string; relationship_label?: string }
interface RawGraph { nodes?: RawNode[]; edges?: RawEdge[] }

// ── 主流程 ──────────────────────────────────────────────────────────────────

export async function extractLogicGraph(
  messageContent: string,
  ctx: BookContext,
): Promise<ExtractedGraph> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('未配置 DeepSeek API Key，请在设置中填写。');

  const res = await appFetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: EXTRACT_MODEL,
      // 关思考：不再产生隐藏推理 token，整个预算给到 JSON 正文，消除截断风险（非思考模式方可用 temperature）
      thinking: THINKING_OFF,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(messageContent, ctx) },
      ],
      temperature: 0.1,
      max_tokens: EXTRACT_MAX_TOKENS,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  const choice = data.choices?.[0];
  const finishReason: string = choice?.finish_reason ?? '';
  const content: string = choice?.message?.content ?? '';

  // 额度耗尽 → 输出被截断；不静默吞残缺 JSON，给出明确原因让上层提示重试
  if (finishReason === 'length') {
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }

  const raw = parseJsonLoose<RawGraph>(content);
  return normalizeGraph(raw);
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

  if (nodes.length === 0) return { nodes: [], edges: [] };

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

  return { nodes, edges };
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
