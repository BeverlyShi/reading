/**
 * answer/renderAnswer.ts — Finalize 渲染：别名→编号引用（BEV-364；边界区块下线见下）
 *
 * 纯代码，不调模型。Review 通过后草稿已经语义合格，finalize 只做机械转换：
 *
 *  1. 把 [[cite:alias,...]] 换成按正文首次出现顺序编号的角标 [C1][C2]
 *     （[C n] 是前端可渲染的标记形态，见 chatUtils.injectCitationMarkers）；
 *  2. 把已引用的证据按角标顺序复制进 FinalAnswer.evidence——引用列表由 UI 结构化渲染
 *     （CitationList + 可点角标 + CFI 跳转），不再拼进正文文本（BEV-366）。
 *
 * 不再追加"证据边界"区块：coverage=partial 时把 unresolvedQuestionIds/gaps/limitations
 * 原样拼成独立区块曾经与 composer 已在正文中做的限定措辞重复、且对用户不知情地把
 * "未解决的问题"列成他自己的主问题（见「研究环督导空转与证据边界直出」方案 D）。
 * 覆盖范围的取舍改由 composer 在正文里用自然语言消化（composerSystemPrompt.ts）。
 *
 * FinalAnswer.evidenceIds 就是这里解析出的角标顺序（决策一：模型只输出别名，
 * 真实 Evidence ID 由代码从标记解析后写入）；FinalAnswer.coverage 直接取
 * researchOutput.coverage.status——draft 已过 review 的 overstated_coverage 检查，
 * 不需要在这里再判一次。
 *
 * renderEvidenceBoundaryLines 仍导出供 fallbackSummary.ts 复用：那是无 composer 的
 * 降级路径，边界直出在那里是唯一的诚实渠道，不受本次下线影响。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  type AnswerDraft,
  type Evidence,
  type FinalAnswer,
  type ResearchOutput,
} from '../protocol';
import { buildCitationAliasMap, replaceCitationMarkers, resolveCitations } from './citations';

/** coverage 的边界说明行（不含标题，调用方按各自场景加标题） */
export function renderEvidenceBoundaryLines(researchOutput: ResearchOutput): string[] {
  const coverage = researchOutput.coverage;
  const questionText = new Map(researchOutput.findings.map(f => [f.questionId, f.researchQuestion]));
  const lines: string[] = [];
  if (coverage.unresolvedQuestionIds.length > 0) {
    lines.push('尚未解决的问题：');
    coverage.unresolvedQuestionIds.forEach(id => lines.push(`- ${questionText.get(id) ?? id}`));
  }
  if (coverage.gaps.length > 0) {
    lines.push('存在的空白：');
    coverage.gaps.forEach(gap => lines.push(`- ${gap}`));
  }
  if (coverage.limitations.length > 0) {
    lines.push('局限性说明：');
    coverage.limitations.forEach(limitation => lines.push(`- ${limitation}`));
  }
  return lines;
}

export function renderFinalAnswer(researchOutput: ResearchOutput, draft: AnswerDraft): FinalAnswer {
  const aliasMap = buildCitationAliasMap(researchOutput);
  const resolved = resolveCitations(draft.body, aliasMap);

  const aliasToDisplayNumber = new Map<string, number>();
  resolved.usedEvidenceIds.forEach((evidenceId, index) => {
    const alias = aliasMap.evidenceIdToAlias.get(evidenceId);
    if (alias) aliasToDisplayNumber.set(alias, index + 1);
  });
  const numberedBody = replaceCitationMarkers(draft.body, marker => [...new Set(marker.aliases)]
    .map(alias => aliasToDisplayNumber.get(alias))
    .filter((n): n is number => n !== undefined)
    .map(n => `[C${n}]`)
    .join(''));

  const evidenceById = new Map(researchOutput.evidenceLedger.map(e => [e.id, e]));
  const usedEvidence = resolved.usedEvidenceIds
    .map(id => evidenceById.get(id))
    .filter((e): e is Evidence => e !== undefined);

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: numberedBody,
    evidenceIds: resolved.usedEvidenceIds,
    coverage: researchOutput.coverage.status,
    ...(usedEvidence.length > 0 ? { evidence: usedEvidence } : {}),
  };
}
