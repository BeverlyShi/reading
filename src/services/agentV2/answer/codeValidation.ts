/**
 * answer/codeValidation.ts — 确定性代码校验（BEV-364 决策二）
 *
 * Review 阶段先跑这份纯代码校验，再跑一次整篇语义审查，两边 issues 合并成一个
 * AnswerValidation（见 reviewService.ts）。这里只做代码能确定判断、不需要模型语义理解的部分：
 *
 *  1. 标记语法：残缺标记（未闭合）、空标记（[[cite:]]）
 *  2. 别名存在性：引用了别名表之外的别名
 *  3. sourceConstraint：no_retrieval 不该引用任何证据；book_only 不该引用网页证据
 *  4. 冲突双方引用齐全：coverage.conflicts 中一条冲突若被引用，双方证据都要出现，
 *     否则等于把有争议的结论当成已有定论呈现
 */

import type { AnswerDraft, AnswerValidation, Evidence, ResearchOutput } from '../protocol';
import { buildCitationAliasMap, resolveCitations } from './citations';

type Issue = AnswerValidation['issues'][number];

function syntaxIssues(malformedCount: number, emptyCount: number): Issue[] {
  const issues: Issue[] = [];
  if (malformedCount > 0) {
    issues.push({
      code: 'misused_evidence',
      message: `存在 ${malformedCount} 处未正确闭合的引用标记（[[cite:...]] 语法残缺），未能识别其引用的证据`,
    });
  }
  if (emptyCount > 0) {
    issues.push({
      code: 'misused_evidence',
      message: `存在 ${emptyCount} 处空引用标记 [[cite:]]，未指向任何证据`,
    });
  }
  return issues;
}

function unknownAliasIssue(unknownAliases: string[]): Issue[] {
  if (unknownAliases.length === 0) return [];
  return [{
    code: 'misused_evidence',
    message: `引用了不存在的证据别名: ${unknownAliases.join(', ')}`,
  }];
}

function sourceConstraintIssues(
  researchOutput: ResearchOutput,
  usedEvidence: Evidence[],
  usedEvidenceIds: string[],
): Issue[] {
  const constraint = researchOutput.task.sourceConstraint;
  const issues: Issue[] = [];
  if (constraint.mode === 'no_retrieval' && usedEvidenceIds.length > 0) {
    issues.push({
      code: 'requirement_violation',
      message: 'sourceConstraint 为 no_retrieval，正文不应引用任何证据',
      evidenceIds: usedEvidenceIds,
    });
  }
  if (constraint.mode === 'book_only') {
    const webIds = usedEvidence.filter(e => e.sourceType === 'web').map(e => e.id);
    if (webIds.length > 0) {
      issues.push({
        code: 'requirement_violation',
        message: 'sourceConstraint 为 book_only，正文不应引用网页证据',
        evidenceIds: webIds,
      });
    }
  }
  return issues;
}

function conflictCoverageIssues(
  researchOutput: ResearchOutput,
  usedEvidenceIds: string[],
): Issue[] {
  const used = new Set(usedEvidenceIds);
  const issues: Issue[] = [];
  researchOutput.coverage.conflicts.forEach(conflict => {
    const citedSide = conflict.evidenceIds.filter(id => used.has(id));
    if (citedSide.length > 0 && citedSide.length < conflict.evidenceIds.length) {
      issues.push({
        code: 'overstated_coverage',
        message: `冲突「${conflict.description}」只引用了部分证据（${citedSide.length}/${conflict.evidenceIds.length}），可能掩盖了分歧`,
        evidenceIds: citedSide,
      });
    }
  });
  return issues;
}

/** 确定性校验：AnswerDraft + ResearchOutput → AnswerValidation['issues']。不调模型 */
export function validateAnswerDraftAgainstCode(
  draft: AnswerDraft,
  researchOutput: ResearchOutput,
): Issue[] {
  const aliasMap = buildCitationAliasMap(researchOutput);
  const resolved = resolveCitations(draft.body, aliasMap);
  const evidenceById = new Map(researchOutput.evidenceLedger.map(e => [e.id, e]));
  const usedEvidence = resolved.usedEvidenceIds
    .map(id => evidenceById.get(id))
    .filter((e): e is Evidence => e !== undefined);

  return [
    ...syntaxIssues(resolved.malformedMarkerPositions.length, resolved.emptyMarkerCount),
    ...unknownAliasIssue(resolved.unknownAliases),
    ...sourceConstraintIssues(researchOutput, usedEvidence, resolved.usedEvidenceIds),
    ...conflictCoverageIssues(researchOutput, resolved.usedEvidenceIds),
  ];
}
