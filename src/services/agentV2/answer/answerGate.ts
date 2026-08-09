/**
 * answer/answerGate.ts — Code Answer Gate + Risk Gate（BEV-376）
 *
 * 纯代码、零模型调用。终端作答闸门的第一道关口：机械校验（session 状态、coverage/
 * limitations 互斥必填、最少引用、引用合法性、web_required 约束）全过后，再用一组
 * 纯代码信号判定这份答案要不要过语义复核（Risk Gate）。
 *
 * 校验顺序与「任一失败即 mechanical_fail」的语义见类型定义与 runAnswerGate 头注释。
 * 引用合法性校验本身就会做「全合法才晋升」（research/citationPromotion.ts），本模块
 * 不重复这套逻辑，只在其基础上叠加"零引用""web_required"两条它管不到的规则，并把结果
 * 转成 Repair v2 能消费的结构化 issue。
 *
 * repairCount ≥ 1 时的特殊出口：修过一次仍机械失败，不再判 mechanical_fail（状态机没有
 * 第二次 repair 额度），而是看会话里有没有可用于降级摘要的 Evidence，转 fallback 或
 * no_evidence_blocked——这个判断需要额外查一次登记簿，故独立于"全部机械检查"之外。
 */

import type {
  CitationQuote, EvidenceV2Record, PackageTrigger, ResearchSessionV2, SearchCandidateRecord,
  SubmissionOrigin,
} from '../protocol';
import {
  validateAndPromoteCitations,
  type CitationPromotionRegistryDeps,
  type CitationValidationIssue,
  type PromotionOutcome,
} from '../research/citationPromotion';
import {
  ANSWER_GATE_LOW_RISK_MAX_ANSWER_LENGTH,
  ANSWER_GATE_LOW_RISK_MAX_CITATIONS,
  ANSWER_GATE_LOW_RISK_MAX_TURNS,
  ANSWER_GATE_LOW_RISK_MIN_CITATIONS,
} from './limits';

export type MechanicalIssueCode =
  | 'invalid_session_state'
  | 'missing_limitations'
  | 'unexpected_limitations'
  | 'no_citations'
  | 'web_required_missing'
  | CitationValidationIssue['code'];

export interface MechanicalIssue {
  code: MechanicalIssueCode;
  message: string;
}

export interface AnswerGateInput {
  session: ResearchSessionV2;
  submission: {
    coverage: 'complete' | 'partial';
    answerDraft: string;
    limitations?: string[];
    /** BEV-378 P0：随草稿一并提交的逐字引文依据，交给晋升链验真 */
    citationQuotes?: CitationQuote[];
  };
  stats: {
    turnCount: number;
    rejectedCallCount: number;
    /**
     * P0-4b（BEV-368 §8.5）：由调用方（answerActorsV2.ts submissionOriginOf）从持久化
     * session.submissionOrigin 读出，老会话（该列为 NULL）兜底扫描 transcript（见
     * research/loopDriver.ts inferSubmissionOriginFromTranscript）。
     *
     * 证据边界收口修复：submissionOrigin 不再驱动任何机械否决——system_fallback（系统代
     * 提交）与 researcher（模型正常提交）在机械层受完全相同的 coverage/limitations 规则，
     * coverage 是否 complete 完全交给 compose 依据终稿与证据自判（composeServiceV2.ts
     * 规则 5），不再以"谁提交的"预设答案充分性。submissionOrigin 只继续参与 Risk Gate 的
     * noRejectedNoForced 信号（riskGateVerdict）——那是"要不要走语义复核"的路由判断，
     * 与"complete/partial 是否合法"的机械判断是两回事。
     */
    submissionOrigin: SubmissionOrigin;
    /**
     * WP-12（§3.8）：与 submissionOrigin 正交的「为何退出研究」。二者不能混为一个风险信号——
     * 正常的 `evidence_agent + gate_sufficient` 是常规路径，不该因为旧字段只能填
     * system_fallback 就强制加一次 Review（见 riskGateVerdict 的规则表）。
     */
    packageTrigger: PackageTrigger;
  };
  repairCount: number;
}

export type AnswerGateOutcome =
  | { verdict: 'low_risk'; promotion: PromotionOutcome }
  | { verdict: 'needs_review'; promotion: PromotionOutcome }
  | { verdict: 'mechanical_fail'; issues: MechanicalIssue[] }
  /** repairCount ≥ 1 再次机械失败，但会话里已有可摘 Evidence（含本次晋升的） → 转兜底摘要 */
  | { verdict: 'fallback'; reason: string }
  /** repairCount ≥ 1 再次机械失败，且完全没有可摘 Evidence → 如实阻塞 */
  | { verdict: 'no_evidence_blocked'; message: string };

/**
 * evidenceByCandidateRef 直接声明返回完整 EvidenceV2Record（含 sourceType）——比
 * CitationPromotionRegistryDeps 里那个只保证 { id } 的窄签名更宽，函数返回类型协变，
 * 传给 validateAndPromoteCitations 时结构仍然兼容，本模块自己另需要 sourceType 做
 * Risk Gate / web_required 判定，不必为此再打一次查询。
 */
export interface AnswerGateRegistryDeps extends Omit<CitationPromotionRegistryDeps, 'evidenceByCandidateRef'> {
  evidenceByCandidateRef: (
    researchSessionId: string,
    candidateRef: string,
  ) => Promise<EvidenceV2Record | null>;
  evidenceForSession: (researchSessionId: string) => Promise<EvidenceV2Record[]>;
  /**
   * BEV-368 E3：Evidence 表为空不等于「没有可摘材料」——零合法引用（如格式错误未晋升）
   * 时 Evidence 表恒空，但登记簿里可能已有 citable=true 候选（同 research/loopDriver.ts
   * systemForcedSubmit 的证据源）。repairCount ≥ 1 再次机械失败时退查一次，避免把
   * "引用没写对格式"误判成"研究结果里没有可用证据"。
   */
  citableCandidatesForSession: (researchSessionId: string) => Promise<SearchCandidateRecord[]>;
  /**
   * 候选是 sourceType 的第一手真值（Evidence.sourceType 本就是晋升时从它复制的）。走候选而不
   * 走 Evidence，来源类型判定在 dryRun（未晋升写库）下同样成立——web_required 检查因此不再
   * 依赖"这一轮真的写了库"。
   */
  candidateByRef: (
    researchSessionId: string,
    candidateRef: string,
  ) => Promise<SearchCandidateRecord | null>;
}

async function sourceTypesOf(
  deps: AnswerGateRegistryDeps,
  researchSessionId: string,
  citations: PromotionOutcome['citations'],
): Promise<Array<'book' | 'web'>> {
  const types: Array<'book' | 'web'> = [];
  for (const citation of citations) {
    const candidate = await deps.candidateByRef(researchSessionId, citation.candidateRef);
    if (candidate) types.push(candidate.sourceType);
  }
  return types;
}

/**
 * 机械层：session 状态、coverage/limitations 互斥必填。不含引用相关规则（见 runAnswerGate）。
 *
 * 证据边界收口修复：这里曾经有第三条规则——submissionOrigin==='system_fallback' 时机械否决
 * coverage='complete'（system_fallback_complete）。该规则已删除：强制收口只负责"停止检索"，
 * 不再对"答案充分性"发表意见；coverage 是否 complete 完全交给 compose 依据终稿与证据自判
 * （composeServiceV2.ts 规则 5）。partial 必须非空 limitations、complete 不得带 limitations
 * 这两条机械规则与提交来源无关，继续保留。
 */
function structuralIssues(input: AnswerGateInput): MechanicalIssue[] {
  const issues: MechanicalIssue[] = [];
  const { session, submission } = input;

  if (session.status !== 'answer_pending') {
    issues.push({
      code: 'invalid_session_state',
      message: `会话状态为 ${session.status}，无法进入作答闸门校验`,
    });
  }

  if (submission.coverage === 'partial') {
    if (!submission.limitations || submission.limitations.length === 0) {
      issues.push({
        code: 'missing_limitations',
        message: 'coverage=partial 必须附带非空 limitations，说明未覆盖到的部分',
      });
    }
  } else if (submission.limitations && submission.limitations.length > 0) {
    issues.push({
      code: 'unexpected_limitations',
      message: 'coverage=complete 不得附带 limitations',
    });
  }

  return issues;
}

export interface RunAnswerGateOptions {
  /**
   * 强制以 dryRun 跑引用晋升：判定逻辑与 verdict 完全不变，只跳过 Evidence 落库。
   * answerActorsV2.ts validateAnswer 在「这次过闸之后还可能进 compose 重写终稿」时置真——
   * 草稿引用先真实晋升、compose 又把它们改掉的话，被丢弃的引用会在 Evidence 表里留下无人
   * 回收的孤儿行（citationPromotion.ts 头注释的「半套 Evidence 残留」正是全有全无设计要避免
   * 的），并污染 fallbackAnswerV2 全量读取的 evidenceForSession。
   */
  forceDryRun?: boolean;
}

export async function runAnswerGate(
  input: AnswerGateInput,
  deps: AnswerGateRegistryDeps,
  options: RunAnswerGateOptions = {},
): Promise<AnswerGateOutcome> {
  const { session, submission, repairCount } = input;
  const issues: MechanicalIssue[] = structuralIssues(input);

  // invalid_session_state 是唯一必须完全短路的结构性问题：会话已是终态（如恢复重放场景），
  // 绝不能带着它继续往下跑 validateAndPromoteCitations 真实写库。
  //
  // 其余结构性 issue（missing_limitations / unexpected_limitations / forced_closure_complete）
  // 存在时不再短路——仍执行引用校验，但以 dryRun 模式跳过写库，把引用类 issue 合并进同一次
  // mechanical_fail.issues，让 repair 一次看到全部问题（BEV-377 P1-3：修复前逐轮只报一类
  // 问题，第一次修完 coverage、第二次才暴露引用问题时 repairCount 已耗尽，直接 fallback）。
  const hasInvalidSessionState = issues.some(issue => issue.code === 'invalid_session_state');
  if (!hasInvalidSessionState) {
    const dryRun = options.forceDryRun === true || issues.length > 0;
    const promotion = await validateAndPromoteCitations(
      {
        sessionId: session.researchSessionId,
        conversationId: session.conversationId,
        contract: session.contract,
        answerDraft: submission.answerDraft,
        ...(submission.citationQuotes ? { citationQuotes: submission.citationQuotes } : {}),
      },
      deps,
      { dryRun },
    );

    if (!promotion.ok) {
      promotion.issues.forEach(issue => issues.push({ code: issue.code, message: issue.message }));
    } else if (promotion.citations.length === 0) {
      // 最少引用规则：语法上一条合法标记都没有（否则会落进上面 promotion.ok=false 的分支）
      issues.push({
        code: 'no_citations',
        message: '答案正文至少需要一条合法引用（[[cite:src_N]]），不得零引用发布',
      });
    } else if (session.contract.sourceConstraint.mode === 'web_required') {
      // sourceTypesOf 改读候选真值后不再依赖本次晋升写库，dryRun 下同样成立——这也补上了
      // BEV-377 P1-3 的残留：结构性 issue 与 web_required_missing 现在能在同一轮
      // mechanical_fail 里一起暴露，repair 一次看全。
      const sourceTypes = await sourceTypesOf(deps, session.researchSessionId, promotion.citations);
      if (!sourceTypes.includes('web')) {
        issues.push({
          code: 'web_required_missing',
          message: '本次研究要求至少引用一条网页来源证据，当前答案没有引用任何网页证据',
        });
      }
    }

    if (issues.length === 0) {
      // 机械层全过，进入 Risk Gate（纯代码信号，全部满足才判 low_risk）
      return riskGateVerdict(input, deps, promotion);
    }
  }

  // BEV-360：repair 总额度 1→2（与 workflowMachine.ts reviewing_answer 的守卫同步）
  if (repairCount < 2) {
    return { verdict: 'mechanical_fail', issues };
  }
  const evidence = await deps.evidenceForSession(session.researchSessionId);
  if (evidence.length > 0) {
    return { verdict: 'fallback', reason: issues.map(i => i.message).join('；') };
  }
  // Evidence 表空不代表无可摘材料，退查一次 citable 候选（见本文件类型定义头注释）
  const citableCandidates = await deps.citableCandidatesForSession(session.researchSessionId);
  if (citableCandidates.length > 0) {
    return { verdict: 'fallback', reason: issues.map(i => i.message).join('；') };
  }
  return {
    verdict: 'no_evidence_blocked',
    message: '回答未能通过作答闸门校验，且研究结果里没有可用于降级摘要的证据',
  };
}

/**
 * WP-12（§3.8）：提交来源 × 退出原因的 Risk Gate 规则表（只影响"要不要走语义复核"，
 * 与机械层判定无关）：
 *
 * | submissionOrigin  | packageTrigger    | 处理 |
 * |---|---|---|
 * | evidence_agent    | gate_sufficient   | 常规路径，不加码复核（其余低风险信号满足即 low_risk） |
 * | evidence_agent    | guard_limit       | 同上——guard 收口的答案通常是 partial，本就过不了 completeNoLimitations |
 * | evidence_agent    | protocol_fallback | 视同风险，转 needs_review |
 * | legacy_researcher | 任意              | 维持现状待遇：只受 rejectedCallCount 等既有信号影响 |
 * | system_fallback   | 任意              | 维持现状风险处理：系统代提交一律转 needs_review |
 */
function noRejectedNoForcedOf(stats: AnswerGateInput['stats']): boolean {
  return stats.rejectedCallCount === 0
    && stats.submissionOrigin !== 'system_fallback'
    && stats.packageTrigger !== 'protocol_fallback';
}

async function riskGateVerdict(
  input: AnswerGateInput,
  deps: AnswerGateRegistryDeps,
  promotion: PromotionOutcome,
): Promise<AnswerGateOutcome> {
  const { submission, stats } = input;
  const sourceTypes = await sourceTypesOf(deps, input.session.researchSessionId, promotion.citations);
  // BEV-380：web 摘要现已逐字落库（BEV-379）+ 引用合法性有机械校验兜底（citationPromotion.ts），
  // 单一 web 来源短答案不再比单一 book 来源风险更高——放宽为"来源类型单一即可"（全 book 或全
  // web），混合来源（book+web）信号仍不单一，照旧转语义复核。
  const singleSourceType = sourceTypes.length > 0 && sourceTypes.every(t => t === sourceTypes[0]);
  const citationCountInRange = promotion.citations.length >= ANSWER_GATE_LOW_RISK_MIN_CITATIONS
    && promotion.citations.length <= ANSWER_GATE_LOW_RISK_MAX_CITATIONS;
  const completeNoLimitations = submission.coverage === 'complete'
    && (!submission.limitations || submission.limitations.length === 0);
  const noRejectedNoForced = noRejectedNoForcedOf(stats);
  const turnCountOk = stats.turnCount <= ANSWER_GATE_LOW_RISK_MAX_TURNS;
  const lengthOk = submission.answerDraft.length <= ANSWER_GATE_LOW_RISK_MAX_ANSWER_LENGTH;

  const lowRisk = singleSourceType
    && citationCountInRange
    && completeNoLimitations
    && noRejectedNoForced
    && turnCountOk
    && lengthOk;

  return { verdict: lowRisk ? 'low_risk' : 'needs_review', promotion };
}

/**
 * AnswerGateOutcome 的落库校验：与 protocol/validation.ts 的 assertXXX 同规矩（判不改），
 * 只是留在本文件而非 protocol/ 下——这不是模型 I/O 契约，是纯代码计算结果的落库形状，
 * 校验目的是防御 JSON 往返（SqlAgentRepository 落库再读回）导致的形状漂移，不是校验模型输出。
 */
export function assertAnswerGateOutcome(value: unknown): asserts value is AnswerGateOutcome {
  if (typeof value !== 'object' || value === null) {
    throw new Error('AnswerGateOutcome must be an object');
  }
  const outcome = value as Record<string, unknown>;
  const verdict = outcome.verdict;
  if (verdict === 'low_risk' || verdict === 'needs_review') {
    const promotion = outcome.promotion as Record<string, unknown> | undefined;
    if (!promotion || typeof promotion.ok !== 'boolean' || !Array.isArray(promotion.citations)) {
      throw new Error('AnswerGateOutcome.promotion is malformed');
    }
    return;
  }
  if (verdict === 'mechanical_fail') {
    if (!Array.isArray(outcome.issues)) throw new Error('AnswerGateOutcome.issues must be an array');
    return;
  }
  if (verdict === 'fallback') {
    if (typeof outcome.reason !== 'string') throw new Error('AnswerGateOutcome.reason must be a string');
    return;
  }
  if (verdict === 'no_evidence_blocked') {
    if (typeof outcome.message !== 'string') throw new Error('AnswerGateOutcome.message must be a string');
    return;
  }
  throw new Error(`invalid AnswerGateOutcome.verdict: ${String(verdict)}`);
}
