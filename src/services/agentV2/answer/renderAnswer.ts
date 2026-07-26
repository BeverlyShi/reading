/**
 * answer/renderAnswer.ts — Finalize 渲染：别名→编号引用 + 来源区块 + 证据边界区块（BEV-364）
 *
 * 纯代码，不调模型。Review 通过后草稿已经语义合格，finalize 只做机械转换：
 *
 *  1. 把 [[cite:alias,...]] 换成按正文首次出现顺序编号的角标 [1][2]；
 *  2. 追加"引用来源"区块——书籍给逐字原文 + CFI，网页给标题 + 链接，
 *     引文原文与出处只在这里出现一次，Composer 不得在正文中重复（见 composerSystemPrompt）；
 *  3. coverage.status = 'partial' 时追加"证据边界"区块，列出未解决问题、空白与局限性。
 *
 * FinalAnswer.evidenceIds 就是这里解析出的角标顺序（决策一：模型只输出别名，
 * 真实 Evidence ID 由代码从标记解析后写入）；FinalAnswer.coverage 直接取
 * researchOutput.coverage.status——draft 已过 review 的 overstated_coverage 检查，
 * 不需要在这里再判一次。
 *
 * renderEvidenceLine / renderEvidenceBoundaryLines 导出供 fallbackSummary.ts 复用：
 * 两处都要把 Evidence 渲染成同样格式的一行来源、把 coverage 渲染成同样格式的边界说明。
 */

import {
  AGENT_V2_SCHEMA_VERSION,
  type AnswerDraft,
  type Evidence,
  type FinalAnswer,
  type ResearchOutput,
} from '../protocol';
import { buildCitationAliasMap, replaceCitationMarkers, resolveCitations } from './citations';

export function renderEvidenceLine(evidence: Evidence, displayIndex: number): string {
  if (evidence.sourceType === 'book') {
    const locator = evidence.locator.cfiEnd
      ? `${evidence.locator.cfiStart} – ${evidence.locator.cfiEnd}`
      : evidence.locator.cfiStart;
    const chapter = evidence.chapterTitle ? ` · ${evidence.chapterTitle}` : '';
    return `${displayIndex}. 《${evidence.bookTitle}》${chapter} — "${evidence.quote}"（定位：${locator}）`;
  }
  const publisher = evidence.publisher ? ` · ${evidence.publisher}` : '';
  const publishedAt = evidence.publishedAt ? `，${evidence.publishedAt}` : '';
  return `${displayIndex}. [${evidence.title}](${evidence.url})${publisher}${publishedAt}`;
}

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

function renderSourcesSection(evidenceIds: string[], evidenceById: Map<string, Evidence>): string {
  if (evidenceIds.length === 0) return '';
  const lines = evidenceIds
    .map((id, index) => {
      const evidence = evidenceById.get(id);
      return evidence ? renderEvidenceLine(evidence, index + 1) : undefined;
    })
    .filter((line): line is string => line !== undefined);
  return lines.length === 0 ? '' : ['**引用来源**', ...lines].join('\n');
}

function renderBoundarySection(researchOutput: ResearchOutput): string {
  const lines = renderEvidenceBoundaryLines(researchOutput);
  return lines.length === 0 ? '' : ['**证据边界**', ...lines].join('\n');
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
    .map(n => `[${n}]`)
    .join(''));

  const evidenceById = new Map(researchOutput.evidenceLedger.map(e => [e.id, e]));
  const sections = [
    numberedBody,
    renderSourcesSection(resolved.usedEvidenceIds, evidenceById),
    ...(researchOutput.coverage.status === 'partial' ? [renderBoundarySection(researchOutput)] : []),
  ].filter(Boolean);

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: sections.join('\n\n'),
    evidenceIds: resolved.usedEvidenceIds,
    coverage: researchOutput.coverage.status,
  };
}
