/**
 * answer/fallbackSummaryV2.ts — v2 确定性证据摘要（BEV-376）
 *
 * Gate/Repair 都用尽后仍无法交付合格答案（机械失败且已修过一次、或语义复核 blocking
 * 撑过唯一一次 Repair）时的兜底：不调模型，直接把会话里已晋升的 EvidenceV2Record
 * 渲染成一份 FinalAnswer，恒 coverage='partial'（同 v1 answer/fallbackSummary.ts 决策三
 * 的口径——降级摘要不代表研究本身完整）。
 *
 * 完全没有已晋升 Evidence 时返回 null，调用方（answerActorsV2.ts）据此抛
 * answer/fallbackSummary.ts 的 NoFallbackEvidenceError（同一个类，供 workflowMachineHelpers
 * 的 fallbackFailure() 统一识别，不需要为 v2 另开一条错误分类）。
 */

import { AGENT_V2_SCHEMA_VERSION, type EvidenceV2Record, type FinalAnswer } from '../protocol';
import { FALLBACK_SUMMARY_MAX_EVIDENCE } from './limits';
import { evidenceV2ToDisplay, renderLimitationsSection } from './renderAnswerV2';

export interface FallbackSummaryV2Input {
  evidence: EvidenceV2Record[];
  limitations?: string[];
}

function summaryLine(record: EvidenceV2Record, displayNumber: number): string {
  const quote = record.payload.quote.trim();
  return `- ${quote || '（无可展示引文）'}[C${displayNumber}]`;
}

export function buildFallbackSummaryV2(input: FallbackSummaryV2Input): FinalAnswer | null {
  if (input.evidence.length === 0) return null;

  const capped = input.evidence.slice(0, FALLBACK_SUMMARY_MAX_EVIDENCE);
  const omitted = input.evidence.length - capped.length;
  const lines = capped.map((record, index) => summaryLine(record, index + 1));

  const sections = [
    '未能生成通过审查的完整回答，以下是已查证的相关材料：',
    lines.join('\n'),
    ...(omitted > 0 ? [`（还有 ${omitted} 条材料因篇幅未展示）`] : []),
  ];
  const boundary = input.limitations && input.limitations.length > 0
    ? [renderLimitationsSection(input.limitations)]
    : [];

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: [...sections, ...boundary].join('\n\n'),
    evidenceIds: capped.map(e => e.id),
    coverage: 'partial',
    evidence: capped.map(evidenceV2ToDisplay),
  };
}
