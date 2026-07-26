/**
 * answer/fallbackSummary.ts — 确定性证据摘要（BEV-364 决策三）
 *
 * Repair 后第二次 review 仍未通过 → 不再进 failing，改由本模块纯代码渲染一份降级摘要。
 * 不调模型：Composer 已经两次没能写出站得住的正文，再调一次没有理由相信第三次会不同，
 * `summarizing_evidence` 状态存在的意义就是"模型已两次失信后仍有确定性交付"。
 *
 * 可展示判定（放宽自旧口径"只取 supported / contradicted"）：
 *  - supported / contradicted：一律展示；
 *  - inconclusive：有结论文本、或至少有一条能在 evidenceLedger 里解析到的证据时也展示——
 *    "未找到 / 未得出明确结论"本身就是对用户有价值的如实交付；
 *  - 一条 finding 都不可展示但 evidenceLedger 非空 → 退一步渲染"已查到的证据"清单；
 *  - 只有 findings 与 evidenceLedger 都拿不出东西时才返回 null，调用方（fallbackActor）
 *    据此抛 NoFallbackEvidenceError 转 failing（可重试）。
 * 放宽的理由：能走到 summarizing_evidence 的 run 恰恰多是研究稀薄、findings 全 inconclusive
 * 的场景，旧口径让兜底在最需要它的时候必然为空，用户只看到一句失败提示。
 *
 * 引用口径与 renderAnswer.ts 一致（BEV-366）：结论行尾追加 [C n] 角标（按全篇首次出现顺序
 * 编号、同一证据复用同一编号），证据本体结构化进 FinalAnswer.evidence 交给 UI 渲染，
 * 正文不再拼来源行。
 *
 * 交付的 FinalAnswer.coverage 恒为 'partial'：即使研究覆盖是 complete，这里给的也只是
 * 降级摘要而非完整回答，对用户诚实的口径是 partial（作答环只能缩小或保留研究结论）。
 */

import { AGENT_V2_SCHEMA_VERSION, type Evidence, type FinalAnswer, type ResearchOutput } from '../protocol';
import { FALLBACK_SUMMARY_MAX_EVIDENCE, FALLBACK_SUMMARY_MAX_FINDINGS } from './limits';
import { renderEvidenceBoundaryLines } from './renderAnswer';

const STATUS_LABEL: Record<'supported' | 'contradicted' | 'inconclusive', string> = {
  supported: '证据支持',
  contradicted: '存在矛盾证据',
  inconclusive: '未得出明确结论',
};

/** 兜底摘要没有可摘证据时由 fallbackActor 抛出；状态机据此给出"研究结果里没有可用证据"的失败口径 */
export class NoFallbackEvidenceError extends Error {
  constructor(taskId: string) {
    super(`No displayable finding or evidence to summarize for task: ${taskId}`);
    this.name = 'NoFallbackEvidenceError';
  }
}

export function buildFallbackSummary(researchOutput: ResearchOutput): FinalAnswer | null {
  const evidenceById = new Map(researchOutput.evidenceLedger.map(e => [e.id, e]));
  const displayable = researchOutput.findings.filter(
    finding =>
      finding.status !== 'inconclusive' ||
      finding.conclusion.trim() !== '' ||
      finding.evidenceIds.some(id => evidenceById.has(id)),
  );

  // 角标编号：按全篇首次出现顺序派发，同一证据重复引用复用同一编号
  const citationNumbers = new Map<string, number>();
  const citationMarkers = (evidenceIds: string[]): string =>
    [...new Set(evidenceIds)]
      .filter(id => evidenceById.has(id))
      .map(id => {
        const existing = citationNumbers.get(id);
        if (existing !== undefined) return existing;
        const next = citationNumbers.size + 1;
        citationNumbers.set(id, next);
        return next;
      })
      .map(n => `[C${n}]`)
      .join('');

  let sections: string[];
  if (displayable.length > 0) {
    const capped = displayable.slice(0, FALLBACK_SUMMARY_MAX_FINDINGS);
    const findingLines = capped.map(finding => {
      // conclusion 可能为空（inconclusive 但挂着证据的 finding），此时不留一个悬空的冒号
      const conclusion = finding.conclusion.trim() === '' ? '' : `：${finding.conclusion}`;
      const head = `**${finding.researchQuestion}**`;
      if (finding.status !== 'inconclusive') {
        return [head, `${STATUS_LABEL[finding.status]}${conclusion}${citationMarkers(finding.evidenceIds)}`].join('\n');
      }
      // inconclusive 的证据支持不了"未得出结论"这句话本身，角标另起一行挂在证据自己的 claim 上，
      // 否则等于把无关证据标成该论断的依据（正是 review 的 unsupported_claim 要挡的东西）
      const evidenceLines = [...new Set(finding.evidenceIds)]
        .map(id => evidenceById.get(id))
        .filter((e): e is Evidence => e !== undefined)
        .map(e => `- ${e.claim}${citationMarkers([e.id])}`);
      return [
        head,
        `${STATUS_LABEL[finding.status]}${conclusion}`,
        ...(evidenceLines.length > 0 ? ['已查到的相关证据：', ...evidenceLines] : []),
      ].join('\n');
    });
    const omitted = displayable.length - capped.length;
    sections = [
      // 不写"确定性摘要"——可展示集合已含 inconclusive，那不是确定性结论
      '未能生成通过审查的完整回答，以下是研究环的查证结果：',
      ...findingLines,
      ...(omitted > 0 ? [`（还有 ${omitted} 条结论因篇幅未展示）`] : []),
    ];
  } else if (researchOutput.evidenceLedger.length > 0) {
    const evidenceLines = researchOutput.evidenceLedger
      .slice(0, FALLBACK_SUMMARY_MAX_EVIDENCE)
      .map(evidence => `- ${evidence.claim}${citationMarkers([evidence.id])}`);
    sections = [
      '未能生成通过审查的完整回答，研究环也未得出明确结论，以下是已查到的相关证据：',
      evidenceLines.join('\n'),
    ];
  } else {
    return null;
  }

  const boundaryLines = renderEvidenceBoundaryLines(researchOutput);
  const usedEvidence = [...citationNumbers.keys()]
    .map(id => evidenceById.get(id))
    .filter((e): e is Evidence => e !== undefined);

  const body = [
    ...sections,
    ...(boundaryLines.length > 0 ? ['**证据边界**', ...boundaryLines] : []),
  ].join('\n\n');

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body,
    evidenceIds: usedEvidence.map(e => e.id),
    coverage: 'partial',
    ...(usedEvidence.length > 0 ? { evidence: usedEvidence } : {}),
  };
}
