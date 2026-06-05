/**
 * canvasExtractService.ts — 对话驱动画布（BEV-113 / C1 BEV-118）AI 提取层
 *
 * 输入一条 AI 回复文本，调用 DeepSeek 提取「论证结构」——一张 ≤6 节点、≤6 边的有向逻辑小图。
 * 复用 aiChatService 同款 appFetch + getApiKey。Temperature 0.1，只返回 JSON。
 *
 * 返回的 nodes 已分配好 nodeId；edges 的 source/target 已按 AI 返回的 index 解析为 nodeId。
 * - nodes 为空 → 视为「无可提炼结构」（上层提示，不入库）
 * - 解析彻底失败 → throw（上层提示「提炼失败，请重试」）；不降级为单节点
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import type { BookContext } from './aiChatService';
import type { RelationshipType } from './canvasService';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
const MODEL = 'deepseek-v4-pro';

const MAX_NODES = 6;
const MAX_EDGES = 6;
const REL_TYPES: RelationshipType[] = ['caused_by', 'composed_of', 'contrasts_with', 'supports'];
const REL_LABEL_CN: Record<RelationshipType, string> = {
  caused_by: '导致',
  composed_of: '组成',
  contrasts_with: '对比',
  supports: '支撑',
};

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface ExtractedNode {
  id: string;
  label: string;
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

分析以下 AI 回复的核心论证结构，提取一张有向逻辑图。

要求：
1. 识别 2-6 个核心命题作为节点，label 为 3-8 字简洁短句
2. 识别节点间的逻辑关系作为有向边，relationship_type 从以下选择：
   caused_by（导致）| composed_of（组成）| contrasts_with（对比）| supports（支撑）
   方向约定：caused_by A→B 表示 A 导致 B；composed_of A→B 表示 A 包含 B；
   supports A→B 表示 A 支撑 B；contrasts_with 为 A 与 B 对比（无方向）
3. relationship_label 用 2-4 字中文描述，如「导致」「组成」「对比」「支撑」
4. 节点和边各不超过 6 个；如内容更多，合并最相近的节点
5. 若该回复没有可提炼的逻辑结构（如纯反问/寒暄），返回空 nodes 数组

返回格式：
{
  "nodes": [{ "index": 0, "label": "" }],
  "edges": [{ "source": 0, "target": 1, "relationship_type": "", "relationship_label": "" }]
}

AI 回复：${messageContent}`;
}

// ── JSON 解析容错 ──────────────────────────────────────────────────────────────

interface RawNode { index?: number; label?: string }
interface RawEdge { source?: number; target?: number; relationship_type?: string; relationship_label?: string }
interface RawGraph { nodes?: RawNode[]; edges?: RawEdge[] }

function parseGraphJson(text: string): RawGraph {
  let s = text.trim();
  // 1) 剥掉 markdown 代码围栏 ```json ... ``` / ``` ... ```
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();

  const tryParse = (str: string): RawGraph | null => {
    try { return JSON.parse(str) as RawGraph; } catch { return null; }
  };

  // 2) 直接 parse
  let parsed = tryParse(s);
  // 3) 正则抓取第一个 {...} JSON 块
  if (!parsed) {
    const match = s.match(/\{[\s\S]*\}/);
    if (match) parsed = tryParse(match[0]);
  }
  // 4) 去掉对象/数组里的尾逗号后再试（模型偶尔多写逗号）
  if (!parsed) {
    const match = s.match(/\{[\s\S]*\}/);
    if (match) parsed = tryParse(match[0].replace(/,(\s*[}\]])/g, '$1'));
  }

  if (!parsed) throw new Error('提取结果解析失败');
  return parsed;
}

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
      model: MODEL,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: buildUserPrompt(messageContent, ctx) },
      ],
      temperature: 0.1,
      // deepseek-v4-pro 是推理模型，max_tokens 含隐藏推理 token；长回复推理量大易把额度吃满、
      // 截断 JSON 正文导致解析失败，故给到 4096 留足空间
      max_tokens: 4096,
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

  // 推理模型把额度耗尽 → 输出被截断（finish_reason=length），给出明确原因
  if (finishReason === 'length') {
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }

  const raw = parseGraphJson(content);
  return normalizeGraph(raw);
}

/** 将模型返回的 index 引用转换为稳定 nodeId，并做约束/有效性过滤 */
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
    return { id, label: n.label!.trim() };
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
