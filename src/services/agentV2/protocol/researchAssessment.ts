/**
 * protocol/researchAssessment.ts — Evidence Assessment 结构化自评协议（P0-3，BEV-368 §8.3）
 *
 * 生命周期（#10「Probe 入口契约」起）：**Probe 建立维度，Researcher 更新状态**。Probe 在
 * begin_research 中给出完整的初始检查表——尚未看到任何材料，因此全部维度 status=missing、
 * supportingAliases 为空、verdict=insufficient（校验见 probe/normalize.ts）；Turn 0 完成后，
 * Researcher 沿用同一批维度 id，只把有证据的维度改成 supported 并登记 aliases，不重建维度集合。
 * 冻结契约本身仍不含内容型证据维度（TaskContract 不变）。协议载体是静态工具参数，
 * 不新增独立 assess_evidence 工具、不逐轮动态改写 system prompt 或冻结契约摘要——本文件只定义
 * 随 begin_research/submit_answer 提交的 assessment 结构本身；旧搜索 transcript 继续兼容读取
 * （见 research/toolDefinitions.ts 头注释「协议载体」）。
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

/**
 * 由入口 definition + transcript/attempt 事实确定性归约出的研究进展。它不是模型协议：
 * assessment 只能提议跃迁，不能直接覆盖这里的状态。
 */
export type ResearchProgressStatus = AnswerDimensionStatus | 'blocked';

export interface ResearchProgressDimension {
  id: string;
  label: string;
  necessity: AnswerDimensionNecessity;
  status: ResearchProgressStatus;
  supportingAliases: string[];
  attempts: number;
  lastUpdatedTurn: number;
}

export interface ResearchProgress {
  answerDimensions: ResearchProgressDimension[];
}

/** Researcher 对 canonical progress 的增量更新；维度定义仍只属于 begin_research。 */
export interface ResearchProgressPatch {
  dimensionId: string;
  supportingAliases: string[];
}

export interface ResearchProgressUpdate {
  patches: ResearchProgressPatch[];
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

/** Turn 0 初始 assessment 的三种非法形态（见 checkInitialAssessment） */
export type InitialAssessmentIssue =
  | { kind: 'status_not_missing'; dimensionId: string }
  | { kind: 'aliases_not_empty'; dimensionId: string }
  | { kind: 'verdict_not_insufficient'; verdict: EvidenceAssessmentVerdict };

/**
 * #10：Turn 0 的初始 assessment 只描述「回答需要哪些证据」，不是充分性结论——此时一条材料都
 * 还没返回，任何 supported / 非空 supportingAliases / 非 insufficient 的 verdict 都是把未知
 * 状态伪装成已评估结果。合法即返回 null；违规返回第一处问题，由调用方（research/tools/
 * toolGate.ts 第 10 道闸）转成拒绝码 invalid_initial_assessment。
 *
 * 「gapId 必须指向 required+missing 维度」不在这里判——那条对所有轮次一视同仁，仍由
 * checkAssessmentForSearchCall 统一负责（gap_not_open）。
 */
export function checkInitialAssessment(assessment: EvidenceAssessment): InitialAssessmentIssue | null {
  for (const dimension of assessment.answerDimensions) {
    if (dimension.status !== 'missing') {
      return { kind: 'status_not_missing', dimensionId: dimension.id };
    }
    if (dimension.supportingAliases.length > 0) {
      return { kind: 'aliases_not_empty', dimensionId: dimension.id };
    }
  }
  if (assessment.verdict !== 'insufficient') {
    return { kind: 'verdict_not_insufficient', verdict: assessment.verdict };
  }
  return null;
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
