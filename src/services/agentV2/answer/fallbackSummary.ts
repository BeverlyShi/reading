/**
 * answer/fallbackSummary.ts — 确定性证据摘要（BEV-364 决策三）
 *
 * Repair 后第二次 review 仍未通过 → 不再进 failing，改由本模块纯代码渲染一份降级摘要。
 * 不调模型：Composer 已经两次没能写出站得住的正文，再调一次没有理由相信第三次会不同，
 * `summarizing_evidence` 状态存在的意义就是"模型已两次失信后仍有确定性交付"。
 *
 * 只取 findings 中 status = supported / contradicted 的条目——这些是研究环已经给出
 * 明确结论（无论支持还是反对）的部分，可以如实转述；inconclusive 的条目没有明确结论
 * 可摘，不进摘要。一条都没有 → 返回 null，调用方（fallbackActor）据此转 failing（可重试）。
 *
 * 交付的 FinalAnswer.coverage 恒为 'partial'：即使研究覆盖是 complete，这里给的也只是
 * 降级摘要而非完整回答，对用户诚实的口径是 partial（作答环只能缩小或保留研究结论）。
 */

import { AGENT_V2_SCHEMA_VERSION, type FinalAnswer, type ResearchOutput } from '../protocol';
import { FALLBACK_SUMMARY_MAX_FINDINGS } from './limits';
import { renderEvidenceBoundaryLines, renderEvidenceLine } from './renderAnswer';

const STATUS_LABEL: Record<'supported' | 'contradicted', string> = {
  supported: '证据支持',
  contradicted: '存在矛盾证据',
};

export function buildFallbackSummary(researchOutput: ResearchOutput): FinalAnswer | null {
  const displayable = researchOutput.findings.filter(
    (f): f is typeof f & { status: 'supported' | 'contradicted' } =>
      f.status === 'supported' || f.status === 'contradicted',
  );
  if (displayable.length === 0) return null;

  const capped = displayable.slice(0, FALLBACK_SUMMARY_MAX_FINDINGS);
  const evidenceById = new Map(researchOutput.evidenceLedger.map(e => [e.id, e]));
  const usedEvidenceIds: string[] = [];

  const findingLines = capped.map(finding => {
    const lines = [`**${finding.researchQuestion}**`, `${STATUS_LABEL[finding.status]}：${finding.conclusion}`];
    finding.evidenceIds.forEach(id => {
      const evidence = evidenceById.get(id);
      if (!evidence) return;
      usedEvidenceIds.push(id);
      lines.push(renderEvidenceLine(evidence, usedEvidenceIds.length));
    });
    return lines.join('\n');
  });

  const omitted = displayable.length - capped.length;
  const boundaryLines = renderEvidenceBoundaryLines(researchOutput);

  const body = [
    '未能生成通过审查的完整回答，以下是研究环已查证的确定性摘要：',
    ...findingLines,
    ...(omitted > 0 ? [`（还有 ${omitted} 条已查证结论因篇幅未展示）`] : []),
    ...(boundaryLines.length > 0 ? ['**证据边界**', ...boundaryLines] : []),
  ].join('\n\n');

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body,
    evidenceIds: [...new Set(usedEvidenceIds)],
    coverage: 'partial',
  };
}
