/**
 * answer/answerGate.ts — Code Answer Gate（BEV-376；P0-1 裁剪：语义 Review 链与 Risk Gate 已删除）
 *
 * 纯代码、零模型调用。终端作答闸门：机械校验（session 状态、最少引用、引用合法性、
 * web_required 约束）全过即放行——不再有语义复核这道关口，也不再区分 low_risk/needs_review。
 *
 * 校验顺序与「任一失败即 mechanical_fail」的语义见类型定义与 runAnswerGate 头注释。
 * 引用合法性校验本身就会做「全合法才晋升」（research/citationPromotion.ts），本模块
 * 不重复这套逻辑，只在其基础上叠加"零引用""web_required"两条它管不到的规则，并把结果
 * 转成 Repair v2 能消费的结构化 issue。
 *
 * repairCount ≥ MAX_ANSWER_REPAIRS 时的特殊出口：修过一次仍机械失败，不再判 mechanical_fail
 * （状态机没有更多 repair 额度），而是看会话里有没有可用于降级摘要的 Evidence，转 fallback 或
 * no_evidence_blocked——这个判断需要额外查一次登记簿，故独立于"全部机械检查"之外。
 *
 * P0-4：额度耗尽之外还有第二道准入门槛——只有 issues 里含至少一个 LLM 能修的码
 * （LLM_REPAIRABLE_ISSUE_CODES）才进 mechanical_fail/repair；issues 全由其余码组成时视同
 * "repair 用不上"，同样走 fallback/no_evidence_blocked 出口（reason 前缀 repair_not_applicable，
 * 与额度耗尽的出口共用同一段代码，只是原因不同）。
 *
 * P0-5：上述两个出口（额度耗尽的定向修复后再次失败 / repair_not_applicable）在真正回落
 * 证据罗列（fallback）之前，先插入第三层失败处理——纯代码、零模型调用的降级发布
 * （degradeDraftV2.ts）：把验证失败引用（带 alias 的失败码）所在整句删掉，其余正文原样
 * 保留、coverage 降 partial，对降级稿重新跑一次完整机械校验，通过就按 pass 交付一份少
 * 几句话但仍成形的答案；删不动（没有 alias 可删，如 no_citations/web_required_missing）
 * 或删完一条引用都不剩（或重验仍失败，防御兜底）才继续落原有的 fallback/no_evidence_blocked
 * 出口。三层收口顺序：①代码自动修正（quote_orphan 过滤/coverage 归一化，本文件最上面）
 * →②LLM 定向修复（mechanical_fail，额度内且四类码准入）→③代码级降级发布（本节）
 * →④证据罗列 fallback。
 */

import type {
  CitationQuote, EvidenceV2Record, ResearchSessionV2, SearchCandidateRecord,
} from '../protocol';
import {
  validateAndPromoteCitations,
  type CitationPromotionRegistryDeps,
  type CitationValidationIssue,
  type PromotionOutcome,
} from '../research/citationPromotion';
import { filterCitationQuotesToDraft } from './citations';
import { degradeDraftByAliases } from './degradeDraftV2';
import { LLM_REPAIRABLE_ISSUE_CODES, MAX_ANSWER_REPAIRS } from './limits';

export type MechanicalIssueCode =
  | 'invalid_session_state'
  | 'no_citations'
  | 'web_required_missing'
  | CitationValidationIssue['code'];

export interface MechanicalIssue {
  code: MechanicalIssueCode;
  message: string;
  /**
   * P0-5：citation 校验类 issue 原样带过来的 alias（CitationValidationIssue.alias，
   * 'malformed' 码是空字符串）——供本文件末尾的代码级降级发布定位要删的句子。
   * no_citations/web_required_missing/invalid_session_state 没有对应的具体别名，不带此字段。
   */
  alias?: string;
}

export interface AnswerGateSubmission {
  coverage: 'complete' | 'partial';
  answerDraft: string;
  limitations?: string[];
  /** BEV-378 P0：随草稿一并提交的逐字引文依据，交给晋升链验真 */
  citationQuotes?: CitationQuote[];
}

export interface AnswerGateInput {
  session: ResearchSessionV2;
  submission: AnswerGateSubmission;
  repairCount: number;
}

/**
 * P0-3：Gate 内代码自动修正（零 LLM）留下的最小痕迹——不新增 trace schema，只在既有
 * AnswerGateOutcome.pass 分支挂两个可选字段，traceV2AnswerGate 原样把整个 outcome
 * 落 trace，autoFixes 因此自动可见，不需要另开一条 sink。
 */
export type AnswerGateAutoFix =
  /** citationQuotes 里多出的未引条目（quote_orphan）被直接过滤，未触发 LLM Repair */
  | 'quote_orphan_filtered'
  /** coverage='complete' 但 limitations 非空 → 代码降为 partial（limitations 原样保留） */
  | 'coverage_downgraded_to_partial'
  /** coverage='partial' 却缺 limitations（理论上不应出现，见 normalizeCoverageLimitations 头注释）→ 代码兜底补一条 */
  | 'partial_limitations_backfilled'
  /** P0-5：验证失败的引用所在整句被代码删除后，降级稿重验通过——按 pass 交付而非落 fallback */
  | 'degraded_publish';

export type AnswerGateOutcome =
  | {
    verdict: 'pass';
    promotion: PromotionOutcome;
    /**
     * 仅当发生过至少一次代码自动修正时才带上：pass 判定实际依据的是这份修正后的
     * submission，而非调用方传入的原始 submission。answerActorsV2.ts finalizeAnswer
     * 落库/渲染终稿必须改用它，否则会用回未过滤的引文清单（见本文件头注释与
     * validateAnswer 落点）。
     */
    fixedSubmission?: AnswerGateSubmission;
    autoFixes?: AnswerGateAutoFix[];
  }
  | { verdict: 'mechanical_fail'; issues: MechanicalIssue[] }
  /** repairCount ≥ 1 再次机械失败，但会话里已有可摘 Evidence（含本次晋升的） → 转兜底摘要 */
  | { verdict: 'fallback'; reason: string }
  /** repairCount ≥ 1 再次机械失败，且完全没有可摘 Evidence → 如实阻塞 */
  | { verdict: 'no_evidence_blocked'; message: string };

/**
 * evidenceByCandidateRef 直接声明返回完整 EvidenceV2Record（含 sourceType）——比
 * CitationPromotionRegistryDeps 里那个只保证 { id } 的窄签名更宽，函数返回类型协变，
 * 传给 validateAndPromoteCitations 时结构仍然兼容，本模块自己另需要 sourceType 做
 * web_required 判定，不必为此再打一次查询。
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
 * 机械层：只剩 session 状态这一条结构性规则。不含引用相关规则（见 runAnswerGate）。
 *
 * P0-1：coverage=partial 必须非空 limitations / coverage=complete 不得带 limitations 这两条
 * 互斥规则已删除——不再由 Gate 机械否决（不再判 mechanical_fail、不再消耗 repair 额度）。
 * P0-3：但两者仍需自洽，改为 Gate 内代码静默归一化（见 normalizeCoverageLimitations），
 * 而不是放任不一致的组合原样发布给用户。invalid_session_state（会话已是终态，如恢复重放
 * 场景）仍是唯一必须短路的结构性问题。
 */
function structuralIssues(input: AnswerGateInput): MechanicalIssue[] {
  const issues: MechanicalIssue[] = [];
  const { session } = input;

  if (session.status !== 'answer_pending') {
    issues.push({
      code: 'invalid_session_state',
      message: `会话状态为 ${session.status}，无法进入作答闸门校验`,
    });
  }

  return issues;
}

/**
 * P0-3：coverage='partial' 却拿不到任何内容性缺口时的兜底说明。理论上不应触达——
 * compose 侧 applyOutcomeDecision（composeServiceV2.ts）与 repair 侧 parseRepairOutput
 * （repairServiceV2.ts，parse 时即 fail closed）两条进 Gate 的路径都已保证 partial 必带
 * 非空 limitations——这里只是防御性兜底，防止未来新增的第三条路径悄悄破了这条不变量。
 */
const PARTIAL_LIMITATIONS_FALLBACK = '研究阶段收集到的证据只覆盖了问题的一部分，未覆盖的方面无法据现有材料回答';

/**
 * P0-5：代码级降级发布（degradeDraftV2.ts）删句后追加的固定说明。与 PARTIAL_LIMITATIONS_FALLBACK
 * 同风格——中文、说明"少了什么"，不复述具体被删的论断（那些论断本就未通过验证，没必要在终稿
 * 里留痕引导用户去找）。
 */
const DEGRADE_LIMITATION_NOTE = '部分论断因引文无法逐字核对已被移除';

/**
 * P0-3：coverage/limitations 互斥归一化（零 LLM，纯代码）。
 * - complete 且 limitations 非空 → 降为 partial（limitations 保留，语义仍自洽）；
 * - partial 却缺 limitations → 补一条通用说明（见 PARTIAL_LIMITATIONS_FALLBACK 头注释）。
 * 不修改 answerDraft/citationQuotes，返回值与入参不同引用时才真的发生过归一化。
 */
function normalizeCoverageLimitations(
  submission: AnswerGateSubmission,
): { submission: AnswerGateSubmission; autoFix?: AnswerGateAutoFix } {
  if (submission.coverage === 'complete' && submission.limitations && submission.limitations.length > 0) {
    return {
      submission: { ...submission, coverage: 'partial' },
      autoFix: 'coverage_downgraded_to_partial',
    };
  }
  if (submission.coverage === 'partial' && (!submission.limitations || submission.limitations.length === 0)) {
    return {
      submission: { ...submission, limitations: [PARTIAL_LIMITATIONS_FALLBACK] },
      autoFix: 'partial_limitations_backfilled',
    };
  }
  return { submission };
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

/**
 * P0-3：晋升失败但全部 issue 都是 quote_orphan（citationQuotes 里给了正文没引用的别名）——
 * 「正文已有合法引用、只是引文清单多出未引条目」的形状，不必为此消耗一次 LLM Repair 额度，
 * 直接把多余条目过滤掉，交调用方原样重跑一次晋升。
 *
 * 混有其他 quote 问题码（quote_missing/quote_too_short/quote_unverified）时不算这个形状——
 * 那意味着某个正文真正引用的别名本身有问题，过滤 orphan 条目解决不了它，仍走 mechanical_fail。
 *
 * 正文本身零引用时，citationQuotes 里的每条都会被判 quote_orphan（citedAliases 为空集），
 * 过滤后 citationQuotes 变空、resolved 也为空——调用方重跑晋升会得到 citations.length===0，
 * 落回下面「最少引用」分支判 no_citations，不会被本层悄悄吞掉。
 */
function isPureQuoteOrphanFailure(issues: CitationValidationIssue[]): boolean {
  return issues.length > 0 && issues.every(issue => issue.code === 'quote_orphan');
}

/**
 * P0-5：把「引用晋升 + quote_orphan 自动过滤重跑 + 最少引用 + web_required」这一整套完整
 * 机械校验收成一个可复用函数——runAnswerGate 主流程用它跑一次，末尾代码级降级发布对降级稿
 * 重验时也用它跑一次，两处必须是同一套判定逻辑，不能各写一份、悄悄漂移。
 */
interface CitationCheckOutcome {
  submission: AnswerGateSubmission;
  autoFix?: AnswerGateAutoFix;
  issues: MechanicalIssue[];
  /** issues 为空时必存在——校验全过时的晋升结果 */
  promotion?: PromotionOutcome;
}

async function evaluateCitations(
  deps: AnswerGateRegistryDeps,
  session: ResearchSessionV2,
  initialSubmission: AnswerGateSubmission,
  dryRun: boolean,
): Promise<CitationCheckOutcome> {
  let submission = initialSubmission;
  const issues: MechanicalIssue[] = [];
  let autoFix: AnswerGateAutoFix | undefined;

  let promotion = await validateAndPromoteCitations(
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

  if (!promotion.ok && isPureQuoteOrphanFailure(promotion.issues)) {
    const filteredQuotes = filterCitationQuotesToDraft(submission.answerDraft, submission.citationQuotes);
    const { citationQuotes: _droppedQuotes, ...submissionWithoutQuotes } = submission;
    submission = { ...submissionWithoutQuotes, ...(filteredQuotes ? { citationQuotes: filteredQuotes } : {}) };
    autoFix = 'quote_orphan_filtered';
    // 过滤后以修正后的 submission 续跑一次完整校验（全有全无：不能只信任"orphan 已清干净"，
    // 仍要让 validateAndPromoteCitations 把别名/验真链路重新走一遍，保证结论仍正确）。
    promotion = await validateAndPromoteCitations(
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
  }

  if (!promotion.ok) {
    promotion.issues.forEach(issue => issues.push({
      code: issue.code,
      message: issue.message,
      ...(issue.alias ? { alias: issue.alias } : {}),
    }));
    return { submission, autoFix, issues };
  }
  if (promotion.citations.length === 0) {
    // 最少引用规则：语法上一条合法标记都没有（否则会落进上面 promotion.ok=false 的分支）
    issues.push({
      code: 'no_citations',
      message: '答案正文至少需要一条合法引用（[[cite:src_N]]），不得零引用发布',
    });
    return { submission, autoFix, issues };
  }
  if (session.contract.sourceConstraint.mode === 'web_required') {
    // sourceTypesOf 改读候选真值后不再依赖本次晋升写库，dryRun 下同样成立。
    const sourceTypes = await sourceTypesOf(deps, session.researchSessionId, promotion.citations);
    if (!sourceTypes.includes('web')) {
      issues.push({
        code: 'web_required_missing',
        message: '本次研究要求至少引用一条网页来源证据，当前答案没有引用任何网页证据',
      });
      return { submission, autoFix, issues };
    }
  }
  return { submission, autoFix, issues, promotion };
}

export async function runAnswerGate(
  input: AnswerGateInput,
  deps: AnswerGateRegistryDeps,
  options: RunAnswerGateOptions = {},
): Promise<AnswerGateOutcome> {
  const { session, repairCount } = input;
  const issues: MechanicalIssue[] = structuralIssues(input);
  const autoFixes: AnswerGateAutoFix[] = [];

  // P0-3：coverage/limitations 互斥归一化先于引用校验做——它不影响 answerDraft/citationQuotes，
  // 谁先谁后对引用判定没有影响，放在最前面读起来更顺（先处理"表层字段自洽"，再处理正文）。
  const coverageNormalization = normalizeCoverageLimitations(input.submission);
  let submission = coverageNormalization.submission;
  if (coverageNormalization.autoFix) autoFixes.push(coverageNormalization.autoFix);

  // invalid_session_state 是唯一必须完全短路的结构性问题：会话已是终态（如恢复重放场景），
  // 绝不能带着它继续往下跑 validateAndPromoteCitations 真实写库。
  const hasInvalidSessionState = issues.some(issue => issue.code === 'invalid_session_state');
  if (!hasInvalidSessionState) {
    // structuralIssues 此时必为空数组（invalid_session_state 是它唯一可能产生的 issue，
    // 已在上面短路）——dryRun 只由调用方显式请求决定，不再有"结构性问题存在时退化为
    // dryRun"这层逻辑。
    const dryRun = options.forceDryRun === true;
    const checked = await evaluateCitations(deps, session, submission, dryRun);
    submission = checked.submission;
    if (checked.autoFix) autoFixes.push(checked.autoFix);
    issues.push(...checked.issues);

    if (issues.length === 0) {
      // P0-1：机械层全过即放行，不再有语义复核这道关口。
      // P0-3：只在真的发生过代码自动修正时才带 fixedSubmission/autoFixes——
      // finalizeAnswer 据此判断是否需要改用修正后的 submission（见 answerActorsV2.ts）。
      return {
        verdict: 'pass',
        promotion: checked.promotion!,
        ...(autoFixes.length > 0 ? { fixedSubmission: submission, autoFixes } : {}),
      };
    }
  }

  // P0-4：invalid_session_state 短路逻辑不受四类码准入门槛约束——它是唯一必须完全短路的
  // 结构性问题（见 structuralIssues 头注释），命中时 issues 里只会有它自己一条，仍照原口径
  // 只看 repairCount，不因为它不在 LLM_REPAIRABLE_ISSUE_CODES 里就被误判成 repair_not_applicable。
  const isLlmRepairable = hasInvalidSessionState
    || issues.some(issue => (LLM_REPAIRABLE_ISSUE_CODES as readonly string[]).includes(issue.code));

  // P0-4：修复额度 2 → 1（MAX_ANSWER_REPAIRS，见 limits.ts 头注释）叠加四类码准入——
  // 只有额度未耗尽且 issues 里确实含 LLM 能修的码时才再进一次 repair；混合形状（四类 +
  // 其他码并存）仍整体进 repair，修复输入携带全部 issues，不做筛选。
  if (repairCount < MAX_ANSWER_REPAIRS && isLlmRepairable) {
    return { verdict: 'mechanical_fail', issues };
  }
  const fallbackReason = isLlmRepairable
    ? issues.map(i => i.message).join('；')
    // 额度未耗尽也会走到这里：issues 全由 LLM 修不了/不值得修的码组成（unknown_alias 等），
    // 前缀标记原因，与"额度耗尽"的 fallback 区分开，供 trace 排查。
    : `repair_not_applicable：${issues.map(i => i.message).join('；')}`;

  // P0-5：第三层——代码级降级发布。走到这里说明定向修复额度已耗尽，或本轮 issues 里根本
  // 没有值得烧一次 LLM Repair 的码；在回落证据罗列之前，先试一次零模型调用的删句降级。
  // badAliases 只会来自带 alias 的失败码（见 MechanicalIssue.alias 头注释）——no_citations/
  // web_required_missing/invalid_session_state 都没有 alias，badAliases 恒空，天然跳过本层，
  // 直接照旧走到下面的 fallback/no_evidence_blocked 判定（P0-5 规则 5、6）。
  const badAliases = [...new Set(
    issues
      .map(issue => issue.alias)
      .filter((alias): alias is string => typeof alias === 'string' && alias.length > 0),
  )];
  if (badAliases.length > 0) {
    const degraded = degradeDraftByAliases({
      answerDraft: submission.answerDraft,
      citationQuotes: submission.citationQuotes,
      badAliases,
    });
    if (degraded) {
      if (degraded.remainingAliases.length === 0) {
        // 删完后一条合法引用都不剩——没有材料可发布，落证据罗列 fallback（reason 前缀区分）。
        return { verdict: 'fallback', reason: `degrade_no_citation_left：${fallbackReason}` };
      }
      const degradedSubmission: AnswerGateSubmission = {
        coverage: 'partial',
        answerDraft: degraded.answerDraft,
        limitations: [...(submission.limitations ?? []), DEGRADE_LIMITATION_NOTE],
        ...(degraded.citationQuotes ? { citationQuotes: degraded.citationQuotes } : {}),
      };
      // 降级稿是终稿候选（走到这一层已无后续 compose 改写它的机会），必须真实晋升写库，
      // 不能沿用外层 dryRun——否则 pass 判定与实际落库结果不一致。同一套完整机械校验
      // （evaluateCitations）重跑一遍：no_citations/web_required 等规则也要一并复核，
      // 不能只看引用晋升本身是否合法。
      const revalidated = await evaluateCitations(deps, session, degradedSubmission, false);
      if (revalidated.issues.length === 0) {
        return {
          verdict: 'pass',
          promotion: revalidated.promotion!,
          fixedSubmission: revalidated.submission,
          autoFixes: [...autoFixes, ...(revalidated.autoFix ? [revalidated.autoFix] : []), 'degraded_publish'],
        };
      }
      // 理论上删干净后不应再失败——防御性兜底，仍回落证据罗列（reason 前缀区分）。
      return { verdict: 'fallback', reason: `degrade_revalidate_failed：${fallbackReason}` };
    }
  }

  const evidence = await deps.evidenceForSession(session.researchSessionId);
  if (evidence.length > 0) {
    return { verdict: 'fallback', reason: fallbackReason };
  }
  // Evidence 表空不代表无可摘材料，退查一次 citable 候选（见本文件类型定义头注释）
  const citableCandidates = await deps.citableCandidatesForSession(session.researchSessionId);
  if (citableCandidates.length > 0) {
    return { verdict: 'fallback', reason: fallbackReason };
  }
  return {
    verdict: 'no_evidence_blocked',
    message: '回答未能通过作答闸门校验，且研究结果里没有可用于降级摘要的证据',
  };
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
  if (verdict === 'pass') {
    const promotion = outcome.promotion as Record<string, unknown> | undefined;
    if (!promotion || typeof promotion.ok !== 'boolean' || !Array.isArray(promotion.citations)) {
      throw new Error('AnswerGateOutcome.promotion is malformed');
    }
    // P0-3：fixedSubmission/autoFixes 均可选，只在真的发生过代码自动修正时才存在——
    // 存在时做最小形状校验，防御 JSON 往返导致的漂移，不深究 citationQuotes 条目结构
    // （与 promotion.citations 的浅校验同规矩）。
    if (outcome.fixedSubmission !== undefined) {
      const fixed = outcome.fixedSubmission as Record<string, unknown>;
      if (
        typeof fixed !== 'object' || fixed === null
        || (fixed.coverage !== 'complete' && fixed.coverage !== 'partial')
        || typeof fixed.answerDraft !== 'string'
      ) {
        throw new Error('AnswerGateOutcome.fixedSubmission is malformed');
      }
    }
    if (outcome.autoFixes !== undefined && !Array.isArray(outcome.autoFixes)) {
      throw new Error('AnswerGateOutcome.autoFixes must be an array');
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
