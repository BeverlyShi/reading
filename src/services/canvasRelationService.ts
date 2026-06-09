/**
 * canvasRelationService.ts — 对话驱动画布（BEV-113 / C3 BEV-120）跨簇关系判定层
 *
 * 用户手动从簇 A 的节点 X 连线到簇 B 的节点 Y 时调用：
 *   单次向量检索书中同时涉及 X、Y 的段落 → DeepSeek 判定二者是否存在 4 类关系之一、
 *   方向、关系标签，并指认支撑段落 → 取该段落原文作书中证据。
 *
 * 单次检索 + 至多一次 LLM 判断，成本有界（不做 O(n²) 自动推断）。
 * 复用 semanticSearchService（检索）+ canvasExtractService 同款 appFetch/getApiKey 调用范式。
 *
 * 关系不成立、无命中、解析失败 → 返回 null（上层回退为用户手动选关系类型）。
 * 关系判定只依赖 X、Y + 检索原文，不传 BookContext（详见 BEV-120 评审决策 4）。
 */

import { appFetch } from './httpClient';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import { searchSimilarChunks } from './semanticSearchService';
import { REL_TYPES, REL_LABEL_CN, type RelationshipType } from './canvasService';
import { RELATION_MODEL } from './deepseekModels';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';
// 本期保持 pro、行为不变；仅集中到共享常量（切 flash 需独立打样，不捆进 S2）
const MODEL = RELATION_MODEL;

const SEARCH_TOP_K = 5;
const EVIDENCE_MAX_CHARS = 300;

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface InferredRelation {
  /** forward = labelX→labelY；backward = labelY→labelX；对比关系固定 forward */
  direction: 'forward' | 'backward';
  relationshipType: RelationshipType;
  relationshipLabel: string;
  /** 书中原文证据（取自检索命中段落，截断） */
  evidenceQuote: string;
}

// ── Prompt ────────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = '你是知识关系判定助手，只返回 JSON，不输出其他任何内容。';

function buildUserPrompt(labelX: string, labelY: string, segments: string): string {
  return `判断两个概念在书中是否存在明确的逻辑关系。

概念 X：${labelX}
概念 Y：${labelY}

以下是从书中检索到的相关段落：
${segments}

请基于段落内容判断 X 与 Y 之间是否存在以下 4 类关系之一：
caused_by（导致）| composed_of（组成）| contrasts_with（对比）| supports（支撑）
方向约定：caused_by A→B 表示 A 导致 B；composed_of A→B 表示 A 包含 B；
supports A→B 表示 A 支撑 B；contrasts_with 为 A 与 B 对比（无方向）。

要求：
1. 只有当段落能直接支撑该关系时才判定成立；否则返回 { "related": false }
2. 关系成立时返回：
   - direction："x_to_y" 或 "y_to_x"（contrasts_with 固定填 "x_to_y"）
   - relationship_type：上述 4 选 1
   - relationship_label：2-4 字中文（如「导致」「组成」「对比」「支撑」）
   - evidence_index：最能支撑该关系的段落编号（从 1 开始的整数）

只返回如下两种之一的 JSON：
{ "related": false }
或
{ "related": true, "direction": "x_to_y", "relationship_type": "caused_by", "relationship_label": "导致", "evidence_index": 1 }`;
}

// ── 解析 ──────────────────────────────────────────────────────────────────────

interface RawRelation {
  related?: boolean;
  direction?: string;
  relationship_type?: string;
  relationship_label?: string;
  evidence_index?: number;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

/**
 * 判定 labelX、labelY 间是否存在书中可证的关系。
 * 无命中 / 关系不成立 / 调用或解析失败 → 返回 null（上层走手动回退）。
 *
 * 注（BEV-171 / A-3 难点3）：本函数是**单书 RAG**（按 bookId 检索）。project 镜头下「跨两本书」的
 * 手动连线无法定位「用哪本书检索」，故**跨书边的 AI 关系推断显式延后**——届时跨书边先落 user 边、
 * relationship_type=null（不自动配关系标签），待后续项目视图 authoring 落地再定跨书检索策略。
 */
export async function inferCrossClusterRelation(
  bookId: string,
  labelX: string,
  labelY: string,
): Promise<InferredRelation | null> {
  // 1) 单次向量检索：书中同时涉及 X、Y 的段落（无 key/未向量化时返回空数组，不抛错）
  const hits = await searchSimilarChunks(bookId, `${labelX} ${labelY}`, SEARCH_TOP_K);
  if (hits.length === 0) return null;

  const apiKey = await getApiKey();
  if (!apiKey) return null;

  const segments = hits.map((h, i) => `[段落 ${i + 1}]\n${h.chunk.text}`).join('\n\n');

  let content: string;
  try {
    const res = await appFetch(DEEPSEEK_API_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(labelX, labelY, segments) },
        ],
        temperature: 0.1,
        max_tokens: 1024,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const choice = data.choices?.[0];
    if (choice?.finish_reason === 'length') return null;
    content = choice?.message?.content ?? '';
  } catch {
    return null;
  }

  let raw: RawRelation;
  try {
    raw = parseJsonLoose<RawRelation>(content);
  } catch {
    return null;
  }

  if (raw.related !== true) return null;

  const type = REL_TYPES.includes(raw.relationship_type as RelationshipType)
    ? (raw.relationship_type as RelationshipType)
    : null;
  if (!type) return null;

  // 对比关系无方向，固定 forward；其余按 LLM 判定（评审决策 1）
  const direction: 'forward' | 'backward' =
    type === 'contrasts_with' ? 'forward' : (raw.direction === 'y_to_x' ? 'backward' : 'forward');

  const label = (typeof raw.relationship_label === 'string' && raw.relationship_label.trim())
    ? raw.relationship_label.trim()
    : REL_LABEL_CN[type];

  // evidence_index 映射回检索段落原文（保证证据是真实书中原文，非模型自由生成）；越界则兜底首段
  const idx = typeof raw.evidence_index === 'number' ? raw.evidence_index - 1 : 0;
  const chunk = hits[idx]?.chunk ?? hits[0].chunk;
  const evidenceQuote = chunk.text.slice(0, EVIDENCE_MAX_CHARS);

  return { direction, relationshipType: type, relationshipLabel: label, evidenceQuote };
}
