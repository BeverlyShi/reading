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
/**
 * 主线 B：两态 → 三态。
 *
 * - `supported`：候选摘录能支撑这个维度；
 * - `missing`：还没拿到能支撑它的材料——**这是「继续搜」的状态**；
 * - `confirmed_absent`：证据**积极表明**所需内容不在当前政策允许的可及来源中（如「书里只说
 *   有 20 道题并引导去网站，题目本体不在书内」）。它是终止状态，不是缺口。
 *
 * 为什么必须有第三态：两态时模型没有任何「停止搜索」的表达通道——它第 1 轮就已经诊断出
 * 「书里没有」，但那条结论只能写进 analysis 自由文本，没有消费者读它做路由；协议上
 * required 维度只要不是 supported 就必须继续产 query，于是同一个缺口连发 3 条近似 query
 * 把预算烧光，最后 forced_closure。见 docs/agent-v2-检索取证与收口修复主线-20260811.md
 * §2.1「Busy Brain 段 1」。
 *
 * 与 ResearchProgressStatus 的 `blocked` 的区别：`blocked` 是 Runtime 从事实归约出来的
 * （来源穷尽、缺口尝试次数到顶），`confirmed_absent` 是判官看着证据下的语义结论，因此**必须
 * 带非空 supportingAliases**（那条缺席证明摘录），否则就是无凭据地宣布放弃。这条由
 * sufficiencyGate 的语义层强制。
 */
export type AnswerDimensionStatus = 'supported' | 'missing' | 'confirmed_absent';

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

/**
 * 主线 B：全部 required 维度都已「了结」——supported 或 confirmed_absent。这是「不必再检索」
 * 的判据，与 allRequiredSupported（「全部都拿到了」，判 coverage 是否 complete）分开：
 * 一个 confirmed_absent 的缺口继续搜是纯浪费预算，但它也不代表答案完整。
 *
 * 同样刻意不对「零 required 维度」判真，理由见 allRequiredSupported。
 */
export function allRequiredSettled(assessment: EvidenceAssessment): boolean {
  const required = requiredDimensions(assessment);
  return required.length > 0
    && required.every(d => d.status === 'supported' || d.status === 'confirmed_absent');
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
