/**
 * prompts/relation.ts — 跨簇关系判定（canvasRelationService，BEV-120）的 prompt。
 */

export const SYSTEM_PROMPT = '你是知识关系判定助手，只返回 JSON，不输出其他任何内容。';

export function buildUserPrompt(labelX: string, labelY: string, segments: string): string {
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
