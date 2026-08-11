/**
 * answer/fallbackSummaryV2.ts — v2 确定性证据摘要（BEV-376）
 *
 * Gate/Repair 都用尽后仍无法交付合格答案（机械失败且已修过一次、或语义复核 blocking
 * 撑过唯一一次 Repair）时的兜底：不调模型，直接把会话里已晋升的 EvidenceV2Record
 * 渲染成一份 FinalAnswer，恒 coverage='partial'（沿用 v1 兜底摘要 BEV-364 决策三的口径
 * ——降级摘要不代表研究本身完整；v1 实现 answer/fallbackSummary.ts 已随遗留恢复链在
 * P2-9 删除，NoFallbackEvidenceError 迁居本文件）。
 *
 * 完全没有已晋升 Evidence 时返回 null，调用方（answerActorsV2.ts）据此抛
 * NoFallbackEvidenceError（供 workflowMachineHelpers 的 fallbackFailure() 统一识别）。
 */

import { AGENT_V2_SCHEMA_VERSION, type EvidenceV2Record, type FinalAnswer, type SearchCandidateRecord } from '../protocol';
import { isQuotableCandidate } from '../research/quoteVerification';
import { sliceByCodePoints } from '../tokens';
import { FALLBACK_SUMMARY_CANDIDATE_SNIPPET_MAX_CHARS, FALLBACK_SUMMARY_MAX_EVIDENCE } from './limits';
import { evidenceV2ToDisplay, renderLimitationsSection } from './renderAnswerV2';

/** 兜底摘要没有可摘证据时由 fallback actor 抛出；状态机据此给出"研究结果里没有可用证据"的失败口径 */
export class NoFallbackEvidenceError extends Error {
  constructor(taskId: string) {
    super(`No displayable finding or evidence to summarize for task: ${taskId}`);
    this.name = 'NoFallbackEvidenceError';
  }
}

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

/**
 * BEV-368 E3：Evidence 表为空（如答案零合法引用、从未晋升过）时的降级摘要来源解耦——
 * 退查登记簿 citable=true 候选直接渲染，不依赖「答案曾通过引用晋升」这个前提。候选
 * 本身已是研究环真实检索、获得引用资格的材料，直接展示不额外写 Evidence（终态只读，
 * 见 answerActorsV2.ts fallbackAnswerV2 调用处），只在渲染时转换成同一套 UI 展示形状。
 *
 * 与 research/loopDriver.ts systemForcedSubmit 同源取舍：aliasOrdinal 升序、snippet 截断、
 * 数量上限（这里复用 FALLBACK_SUMMARY_MAX_EVIDENCE=8，与 loopDriver 的 8 条一致）。
 */
export interface FallbackSummaryV2FromCandidatesInput {
  candidates: SearchCandidateRecord[];
  limitations?: string[];
}

const FALLBACK_CANDIDATE_LIMITATION_MESSAGE = '答案未通过作答校验，以下为已检索证据要点';

function evidenceRecordFromCandidate(candidate: SearchCandidateRecord): EvidenceV2Record {
  return {
    id: candidate.candidateRef,
    researchSessionId: candidate.researchSessionId,
    conversationId: '',
    sourceType: candidate.sourceType,
    candidateRef: candidate.candidateRef,
    payload: {
      // 按码点截断：裸 slice 会在 emoji/增补平面字符处切开代理对，留下孤立高位代理
      quote: sliceByCodePoints(candidate.snippet, FALLBACK_SUMMARY_CANDIDATE_SNIPPET_MAX_CHARS),
      // BEV-378：同 citationPromotion.ts 口径——web 候选把 origin 写进 sourceFacts，
      // 供 renderAnswerV2.ts 标注「(来源页摘要)」。
      sourceFacts: candidate.sourceType === 'web'
        ? { ...candidate.sourceFacts, origin: candidate.origin ?? 'search' }
        : candidate.sourceFacts,
      aliasOrdinal: candidate.aliasOrdinal,
    },
  };
}

export function buildFallbackSummaryV2FromCandidates(
  input: FallbackSummaryV2FromCandidatesInput,
): FinalAnswer | null {
  // P0-2：过滤与 loopDriver.eligibleForcedSubmitCandidates 同源（quoteVerification
  // isQuotableCandidate）。此前本分支不过滤，coverage 骨架条目（snippet 恒为空、citable=true、
  // alias_ordinal 最小）按 ordinal 稳稳占满前 8 条，用户看到的是 8 行「（无可展示引文）」占位。
  // 滤空即返回 null——调用方（answerActorsV2）据此抛 NoFallbackEvidenceError，由
  // workflowMachineHelpers.fallbackFailure 给出「没有可用于降级摘要的证据」的诚实收口，
  // 而不是渲染一张空壳列表。
  const quotable = input.candidates.filter(
    c => isQuotableCandidate(c, FALLBACK_SUMMARY_CANDIDATE_SNIPPET_MAX_CHARS),
  );
  if (quotable.length === 0) return null;

  const ordered = [...quotable]
    .sort((a, b) => a.aliasOrdinal - b.aliasOrdinal)
    .slice(0, FALLBACK_SUMMARY_MAX_EVIDENCE);
  const records = ordered.map(evidenceRecordFromCandidate);
  const lines = records.map((record, index) => summaryLine(record, index + 1));

  const limitations = input.limitations && input.limitations.length > 0
    ? input.limitations
    : [FALLBACK_CANDIDATE_LIMITATION_MESSAGE];

  const sections = [
    `${FALLBACK_CANDIDATE_LIMITATION_MESSAGE}：`,
    lines.join('\n'),
    renderLimitationsSection(limitations),
  ];

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: sections.join('\n\n'),
    evidenceIds: records.map(r => r.id),
    coverage: 'partial',
    evidence: records.map(evidenceV2ToDisplay),
  };
}
