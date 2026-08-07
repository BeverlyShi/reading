/**
 * protocol/researchAssessment.ts — Evidence Assessment 结构化自评协议（P0-3，BEV-368 §8.3）
 *
 * Probe 冻结契约不含内容型证据维度——真实证据维度只能在 Turn 0 材料返回后，由 Researcher
 * 基于「用户问题 + 真实材料」动态建立（见 docs/agent-v2-retrieval-trace-issues-20260806.md
 * §8.3「设计取舍」）。协议载体是静态工具参数，不新增独立 assess_evidence 工具、不逐轮动态
 * 改写 system prompt 或冻结契约摘要——本文件只定义随 search_books/search_web/submit_answer
 * 一起提交的 assessment 结构本身（见 research/toolDefinitions.ts 头注释「协议载体」）。
 *
 * 首版裁剪：不做 §8.3 建议结构里的 provisionalClaims / unsupportedEssentialClaims——
 * answerDimensions + verdict 已经够机械校验用（gapId 合法性、全部 required 是否已
 * supported），claim 级结构会显著加大每轮上下文体积，收益暂不明确，留给后续独立评估
 * （见 docs 同节「建议 Assessment 结构」段落之后的裁剪说明）。
 */

export type AnswerDimensionNecessity = 'required' | 'optional';
export type AnswerDimensionStatus = 'supported' | 'missing';

export interface AnswerDimension {
  id: string;
  label: string;
  necessity: AnswerDimensionNecessity;
  status: AnswerDimensionStatus;
  /** 支持该维度的 src_N 别名列表；不代表引用资格，只是模型自评时指向的依据 */
  supportingAliases: string[];
}

export type EvidenceAssessmentVerdict = 'sufficient_complete' | 'sufficient_partial' | 'insufficient';

export interface EvidenceAssessment {
  answerDimensions: AnswerDimension[];
  verdict: EvidenceAssessmentVerdict;
}

/** sufficient_complete/sufficient_partial 都表示「可以收口」，只有 insufficient 才需要继续检索 */
export function isSufficientVerdict(verdict: EvidenceAssessmentVerdict): boolean {
  return verdict === 'sufficient_complete' || verdict === 'sufficient_partial';
}

export function requiredDimensions(assessment: EvidenceAssessment): AnswerDimension[] {
  return assessment.answerDimensions.filter(d => d.necessity === 'required');
}

/**
 * 全部 required 维度均已 supported。刻意不对「零 required 维度」的退化情形判真——
 * 空维度集合若被判定为「已满足」，会在模型尚未建立任何维度前就锁死一切检索，这不是
 * 「充分」，是「还没评估」，二者必须区分。
 */
export function allRequiredSupported(assessment: EvidenceAssessment): boolean {
  const required = requiredDimensions(assessment);
  return required.length > 0 && required.every(d => d.status === 'supported');
}

export function dimensionById(assessment: EvidenceAssessment, id: string): AnswerDimension | undefined {
  return assessment.answerDimensions.find(d => d.id === id);
}

export interface EvidenceAssessmentSummary {
  dimensionCount: number;
  requiredMissingCount: number;
  verdict: EvidenceAssessmentVerdict;
}

/** trace 摘要：只记维度数/缺口数/verdict，不整体复制 assessment（体积） */
export function summarizeAssessment(assessment: EvidenceAssessment): EvidenceAssessmentSummary {
  return {
    dimensionCount: assessment.answerDimensions.length,
    requiredMissingCount: requiredDimensions(assessment).filter(d => d.status === 'missing').length,
    verdict: assessment.verdict,
  };
}
