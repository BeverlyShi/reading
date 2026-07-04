/**
 * canvasRelationService.ts — 对话驱动画布（BEV-113 / C3 BEV-120）跨簇关系判定层
 *
 * 用户手动从簇 A 的节点 X 连线到簇 B 的节点 Y 时调用：
 *   单次向量检索书中同时涉及 X、Y 的段落 → DeepSeek 判定二者是否存在 4 类关系之一、
 *   方向、关系标签，并指认支撑段落 → 取该段落原文作书中证据。
 *
 * 单次检索 + 至多一次 LLM 判断，成本有界（不做 O(n²) 自动推断）。
 * 复用 semanticSearchService（检索）；模型调用走 llm/llmClient（任务名 relation）。
 *
 * 关系不成立、无命中、解析失败 → 返回 null（上层回退为用户手动选关系类型）。
 * 关系判定只依赖 X、Y + 检索原文，不传 BookContext（详见 BEV-120 评审决策 4）。
 */

import { chatComplete } from './llm/llmClient';
import { SYSTEM_PROMPT, buildUserPrompt } from './prompts/relation';
import { parseJsonLoose } from './jsonParse';
import { searchSimilarChunks } from './semanticSearchService';
import { REL_TYPES, REL_LABEL_CN, type RelationshipType } from './canvasService';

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

// ── Prompt 已集中到 prompts/relation.ts ────────────────────────────────────────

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

  const segments = hits.map((h, i) => `[段落 ${i + 1}]\n${h.chunk.text}`).join('\n\n');

  // 无 Key（NoApiKeyError）/ HTTP 错 / 网络错都走 catch → null，上层手动回退
  let content: string;
  try {
    const result = await chatComplete('relation', [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildUserPrompt(labelX, labelY, segments) },
    ], { temperature: 0.1, maxTokens: 1024 });
    if (result.finishReason === 'length') return null;
    content = result.content;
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
