/**
 * Agent V2 离线 trace 评测：只归约结构化字段，不读取正文做关键词分类。
 * Research 与 Final Answer 分开计算，答案阶段的失败不会回写研究终局结论。
 */
import type { TraceRecord } from '../aiChatTraceSink';
import {
  TRACE_SCHEMA_VERSION_V2,
  closureReasonForGuardDimension,
  type ClosureReason,
} from '../agentV2/protocol';

export type EvaluationUnknown = 'unknown';

/**
 * 指标版本（方案 §3.10）：v2 = 这次运行落了 Trace v2 相位事件，取证/revision 口径可用；
 * v1 = 只有历史事件，同名指标的口径不同。**两版指标不得直接拼接成趋势**——归约请走
 * summarizeResearchMetricsByVersion，它按版本分组，不跨版本求和。
 */
export type MetricVersion = 'v1' | 'v2';

export interface TraceEvaluationIdentity {
  conversationId: string | EvaluationUnknown;
  taskId: string | EvaluationUnknown;
  runId: string | EvaluationUnknown;
}

export interface RequiredDimensionCoverage {
  supported: number;
  missing: number;
  total: number;
  ratio: number;
}

export interface ResearchTerminalEvaluation extends TraceEvaluationIdentity {
  terminal: 'model_submit' | 'forced' | 'blocked' | EvaluationUnknown;
  closureReason: ClosureReason | EvaluationUnknown;
  coverage: 'complete' | 'partial' | EvaluationUnknown;
  /** 本组记录的指标版本，四个计数口径都必须按它分组解读 */
  metricVersion: MetricVersion;
  /** transcript turn 口径：research_turn_started / transcript entry 的最大轮次 +1（v1/v2 同源，语义冻结） */
  turnCount: number | EvaluationUnknown;
  /** 取证口径：Trace v2 的 acquiring 相位事件数；v1 没有同口径事实，恒 unknown（不得拿 turnCount 顶替） */
  acquisitionCount: number | EvaluationUnknown;
  /** 评估口径：sufficiency_gate_io 落盘条数（fresh 才落，缓存重放不重复计），v1/v2 同源 */
  assessmentCount: number | EvaluationUnknown;
  /** revision 口径：Trace v2 相位事件里出现过的不同 evidenceRevisionId 数；v1 恒 unknown */
  revisionCount: number | EvaluationUnknown;
  searchCount: number | EvaluationUnknown;
  requiredDimensionCoverage: RequiredDimensionCoverage | EvaluationUnknown;
  processVerdict: 'pass' | 'partial' | 'fail' | EvaluationUnknown;
}

export interface FinalAnswerEvaluation extends TraceEvaluationIdentity {
  /**
   * P0-1：'salvage'（草稿抢救终局）已随语义 Review 链一并删除，新链路不再产生——同
   * traceAdapter.ts AnswerFinalizeTraceInfo.destination 的处置，字面量保留在类型里只为
   * 历史 trace（P0-1 之前落库）回放时仍能被正确归类，不当成 unknown 摊薄统计。
   */
  destination:
    | 'finalize'
    | 'salvage'
    | 'fallback'
    | 'no_evidence_blocked'
    | 'failed'
    | EvaluationUnknown;
  coverage: 'complete' | 'partial' | EvaluationUnknown;
  answerVerdict: 'pass' | 'partial' | 'fail' | EvaluationUnknown;
  /**
   * P0-1：语义 Review 一环（answerActorsV2.ts reviewAnswer 及其 answer_review_io trace）
   * 已整体删除，运行时不再产生该记录。以下六个 review 系字段（连同 reviewSummary 的解析
   * 逻辑）保留，只为历史 trace（P0-1 之前落库）回放时仍能算出真实值——**新 trace 恒为
   * 'unknown'**（reviewSummary 找不到 answer_review_io 记录自然返回 null），不代表新链路
   * 里"审查通过/无问题"，只是这道关口已经不存在。没有面板/报表消费这几个字段（仅本文件
   * 自产自消 + 自身单测），故不必再新增消费方兼容负担。
   */
  reviewAttemptCount: number | EvaluationUnknown;
  reviewIssueCount: number | EvaluationUnknown;
  blockingReviewIssueCount: number | EvaluationUnknown;
  advisoryReviewIssueCount: number | EvaluationUnknown;
  reviewIssueCategories: Record<string, number> | EvaluationUnknown;
  reviewDegraded: boolean | EvaluationUnknown;
  repairAttemptCount: number | EvaluationUnknown;
  /**
   * P0-1 新增 'degraded'：destination='finalize' 且发生过 repair，但最终是 Gate 第三层
   * 代码级降级发布（autoFixes 含 'degraded_publish'，见 answer/answerGate.ts 头注释三层
   * 收口顺序）兜住的——不是 LLM 定向修复本身把答案改对了，与真正 'succeeded' 区分开。
   */
  repairOutcome: 'succeeded' | 'failed' | 'degraded' | 'not_run' | EvaluationUnknown;
  /** P0-1：收窄为仅 Gate 口径（answer_gate_io 的 issues + promotion.issues），不再混入已删除的语义 Review 分类。 */
  citationIssueCount: number | EvaluationUnknown;
  /** 数据源（语义 Review checks 分类）已随 Review 链删除，同 review 系字段：新 trace 恒为 unknown，仅供历史 trace 回放。 */
  fabricationIssueCount: number | EvaluationUnknown;
  unsupportedSynthesisIssueCount: number | EvaluationUnknown;
  absenceHandlingIssueCount: number | EvaluationUnknown;
  /**
   * P0-1 新增：Gate 内代码自动修正（AnswerGateAutoFix，见 answer/answerGate.ts）各类型在
   * verdict='pass' 记录里出现的次数——quote_orphan_filtered / coverage_downgraded_to_partial /
   * partial_limitations_backfilled / degraded_publish。供"引文为真但不支持论断"离线抽检
   * 前的基础观测：哪类自动修正在高频发生。没有 answer_gate_io 记录时为 unknown。
   */
  autoFixCounts: Record<string, number> | EvaluationUnknown;
  /** P0-1 新增：= autoFixCounts['degraded_publish'] ?? 0，单列一份方便直接读，不必每次都从 map 里取键。 */
  degradedPublishCount: number | EvaluationUnknown;
}

export interface AgentV2TraceEvaluation {
  identity: TraceEvaluationIdentity;
  research: ResearchTerminalEvaluation;
  finalAnswer: FinalAnswerEvaluation;
}

type JsonRecord = Record<string, unknown>;

const UNKNOWN: EvaluationUnknown = 'unknown';
const FINAL_DESTINATIONS = new Set([
  'finalize',
  'salvage',
  'fallback',
  'no_evidence_blocked',
]);
// P0-1：citationIssueCount 现在只读 Gate 口径（MechanicalIssueCode / CitationValidationIssue），
// 'citation_mismatch' 是已删除的语义 Review 专属码，Gate 从不产出——留在集合里不影响判定
// （gate.codes 里永远不会出现它），只是不必单独摘掉。
const CITATION_ISSUE_CODES = new Set([
  'citation_mismatch',
  'no_citations',
  'unknown_alias',
  'not_citable',
  'cross_session',
  'source_forbidden',
  'malformed',
  'malformed_citation',
  'quote_missing',
  'quote_orphan',
  'quote_too_short',
  'quote_unverified',
]);

function object(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function last<T>(values: T[]): T | undefined {
  return values.length > 0 ? values[values.length - 1] : undefined;
}

function runtimeEvent(record: TraceRecord): JsonRecord | null {
  return object(record.runtimeEvent);
}

function identityOf(records: TraceRecord[]): TraceEvaluationIdentity {
  const first = (select: (record: TraceRecord) => string | undefined) => {
    for (const record of records) {
      const value = select(record);
      if (value) return value;
    }
    return UNKNOWN;
  };
  return {
    conversationId: first(record => record.conversationId),
    taskId: first(record => record.taskId ?? text(runtimeEvent(record)?.taskId)),
    runId: first(record => record.runId ?? text(runtimeEvent(record)?.runId)),
  };
}

function eventRecords(records: TraceRecord[], type: string): JsonRecord[] {
  return records
    .map(runtimeEvent)
    .filter((event): event is JsonRecord => event?.type === type);
}

function latestAssessment(records: TraceRecord[]): JsonRecord | null {
  let latest: JsonRecord | null = null;
  for (const record of records) {
    if (record.kind !== 'research_transcript') continue;
    const entry = object(record.transcriptEntry);
    if (!entry || !Array.isArray(entry.toolCalls)) continue;
    for (const rawCall of entry.toolCalls) {
      const call = object(rawCall);
      const assessment = object(object(call?.input)?.assessment);
      if (assessment) latest = assessment;
    }
  }
  return latest;
}

function dimensionCoverage(records: TraceRecord[]): RequiredDimensionCoverage | EvaluationUnknown {
  const assessment = latestAssessment(records);
  if (!assessment || !Array.isArray(assessment.answerDimensions)) return UNKNOWN;
  const required = assessment.answerDimensions
    .map(object)
    .filter((dimension): dimension is JsonRecord => dimension?.necessity === 'required');
  if (required.length === 0) return UNKNOWN;
  if (required.some(dimension => dimension.status !== 'supported' && dimension.status !== 'missing')) {
    return UNKNOWN;
  }
  const supported = required.filter(dimension => dimension.status === 'supported').length;
  const missing = required.length - supported;
  return { supported, missing, total: required.length, ratio: supported / required.length };
}

function assessmentClosureReason(records: TraceRecord[]): ClosureReason | EvaluationUnknown {
  const verdict = text(latestAssessment(records)?.verdict);
  return verdict === 'sufficient_complete' || verdict === 'sufficient_partial'
    ? 'semantic_sufficient'
    : UNKNOWN;
}

function forcedClosureReason(records: TraceRecord[]): ClosureReason | EvaluationUnknown {
  const forced = eventRecords(records, 'research_forced_closure');
  const reason = text(last(forced)?.reason);
  if (!reason) return UNKNOWN;
  const mapped = closureReasonForGuardDimension(reason);
  if (mapped) return mapped;
  const persistedReasons = new Set<ClosureReason>([
    'search_budget', 'read_budget', 'turn_limit', 'elapsed_time', 'no_progress',
    'semantic_sufficient', 'sources_exhausted',
  ]);
  return persistedReasons.has(reason as ClosureReason) ? reason as ClosureReason : UNKNOWN;
}

function researchCounts(records: TraceRecord[]): {
  turnCount: number | EvaluationUnknown;
  searchCount: number | EvaluationUnknown;
} {
  const turns = eventRecords(records, 'research_turn_started')
    .map(event => event.turnIndex)
    .filter((value): value is number => Number.isInteger(value) && Number(value) >= 0);
  const toolStarts = eventRecords(records, 'research_tool_started');
  let maxTurn = -1;
  let transcriptSearchCount = 0;
  let transcriptObserved = false;
  for (const record of records) {
    if (record.kind !== 'research_transcript') continue;
    const entry = object(record.transcriptEntry);
    if (!entry) continue;
    transcriptObserved = true;
    if (Number.isInteger(entry.turnIndex) && Number(entry.turnIndex) >= 0) {
      maxTurn = Math.max(maxTurn, Number(entry.turnIndex));
    }
    if (entry.kind !== 'assistant' || !Array.isArray(entry.toolCalls)) continue;
    transcriptSearchCount += entry.toolCalls.filter(rawCall => {
      const tool = object(rawCall)?.tool;
      return tool === 'search_books' || tool === 'search_web';
    }).length;
  }
  return {
    turnCount: turns.length > 0
      ? Math.max(...turns) + 1
      : transcriptObserved && maxTurn >= 0 ? maxTurn + 1 : UNKNOWN,
    searchCount: toolStarts.length > 0
      ? toolStarts.filter(event => event.tool === 'search_books' || event.tool === 'search_web').length
      : transcriptObserved ? transcriptSearchCount : UNKNOWN,
  };
}

/**
 * Trace v2 的相位事件（§3.10）。只认带 traceSchemaVersion≥2 的记录：没有这个字段的一律按
 * v1 处理，不去猜历史事件的语义（`research_turn_started` 的口径原样冻结）。
 */
function phaseEventRecords(records: TraceRecord[]): JsonRecord[] {
  return eventRecords(records, 'research_agent_phase_started')
    .filter(event => Number(event.traceSchemaVersion) >= TRACE_SCHEMA_VERSION_V2);
}

/**
 * 四个计数口径分开算，任何一个都不替代另一个（§3.10 工程验收：turn、acquisition、
 * assessment、revision 口径不混用）。v1 拿不到的口径给 unknown，绝不用近似值填。
 */
function loopCounts(records: TraceRecord[], metricVersion: MetricVersion, hasResearchActivity: boolean): {
  acquisitionCount: number | EvaluationUnknown;
  assessmentCount: number | EvaluationUnknown;
  revisionCount: number | EvaluationUnknown;
} {
  const assessmentCount = hasResearchActivity
    ? records.filter(record => record.kind === 'sufficiency_gate_io').length
    : UNKNOWN;
  if (metricVersion !== 'v2') {
    return { acquisitionCount: UNKNOWN, assessmentCount, revisionCount: UNKNOWN };
  }
  const phases = phaseEventRecords(records);
  const revisions = new Set(
    phases.map(event => text(event.evidenceRevisionId)).filter((id): id is string => Boolean(id)),
  );
  return {
    acquisitionCount: phases.filter(event => event.phase === 'acquiring').length,
    assessmentCount,
    revisionCount: revisions.size,
  };
}

export function evaluateResearchTerminal(
  records: TraceRecord[],
  identity = identityOf(records),
): ResearchTerminalEvaluation {
  const pending = eventRecords(records, 'research_answer_pending');
  const forced = eventRecords(records, 'research_forced_closure');
  const hasResearchActivity = eventRecords(records, 'research_loop_started').length > 0
    || eventRecords(records, 'research_turn_started').length > 0
    || records.some(record => record.kind === 'research_transcript');
  const blocked = eventRecords(records, 'task_blocked').length > 0;
  const terminal = pending.length > 0
    ? forced.length > 0 ? 'forced' as const : 'model_submit' as const
    : blocked && hasResearchActivity ? 'blocked' as const : UNKNOWN;
  const pendingCoverage = text(last(pending)?.coverage);
  const coverage = pendingCoverage === 'complete' || pendingCoverage === 'partial'
    ? pendingCoverage
    : UNKNOWN;
  const requiredDimensionCoverage = dimensionCoverage(records);
  const { turnCount, searchCount } = researchCounts(records);
  const metricVersion: MetricVersion = phaseEventRecords(records).length > 0 ? 'v2' : 'v1';
  const { acquisitionCount, assessmentCount, revisionCount } =
    loopCounts(records, metricVersion, hasResearchActivity);

  let processVerdict: ResearchTerminalEvaluation['processVerdict'] = UNKNOWN;
  if (terminal === 'blocked') processVerdict = 'fail';
  if (terminal === 'forced') processVerdict = 'partial';
  if (terminal === 'model_submit' && requiredDimensionCoverage !== UNKNOWN) {
    processVerdict = requiredDimensionCoverage.missing === 0 && coverage === 'complete'
      ? 'pass'
      : 'partial';
  }

  return {
    ...identity,
    terminal,
    closureReason: terminal === 'forced'
      ? forcedClosureReason(records)
      : terminal === 'model_submit' ? assessmentClosureReason(records) : UNKNOWN,
    coverage,
    metricVersion,
    turnCount,
    acquisitionCount,
    assessmentCount,
    revisionCount,
    searchCount,
    requiredDimensionCoverage,
    processVerdict,
  };
}

function issueCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => text(object(item)?.code)).filter((code): code is string => Boolean(code));
}

function gateOutcomes(records: TraceRecord[]): JsonRecord[] {
  return records
    .filter(record => record.kind === 'answer_gate_io')
    .map(record => object(record.answerGateOutcome))
    .filter((outcome): outcome is JsonRecord => outcome !== null);
}

function gateIssueCodes(outcomes: JsonRecord[]): { known: boolean; codes: string[] } {
  const codes: string[] = [];
  for (const outcome of outcomes) {
    codes.push(...issueCodes(outcome.issues));
    codes.push(...issueCodes(object(outcome.promotion)?.issues));
  }
  return { known: outcomes.length > 0, codes };
}

/**
 * P0-1：Gate 内代码自动修正（AnswerGateAutoFix）出现次数——autoFixes 只挂在 verdict='pass'
 * 分支（见 answer/answerGate.ts），mechanical_fail/fallback/no_evidence_blocked 记录没有这个
 * 字段，天然被跳过。counts 为空对象仍是"已知"（真的没发生过自动修正），与没有 answer_gate_io
 * 记录时的 unknown 区分开。
 */
function gateAutoFixSummary(outcomes: JsonRecord[]): { known: boolean; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  for (const outcome of outcomes) {
    if (outcome.verdict !== 'pass' || !Array.isArray(outcome.autoFixes)) continue;
    for (const fix of outcome.autoFixes) {
      const code = text(fix);
      if (code) counts[code] = (counts[code] ?? 0) + 1;
    }
  }
  return { known: outcomes.length > 0, counts };
}

function reviewSummary(records: TraceRecord[]) {
  const results = records
    .filter(record => record.kind === 'answer_review_io')
    .map(record => object(record.answerReviewResult))
    .filter((result): result is JsonRecord => result !== null && Array.isArray(result.checks));
  if (results.length === 0) return null;

  const checks = results.flatMap(result => result.checks as unknown[]).map(object).filter(Boolean) as JsonRecord[];
  const categories: Record<string, number> = {};
  let severityKnown = true;
  let blocking = 0;
  let advisory = 0;
  for (const check of checks) {
    const code = text(check.code);
    if (code) categories[code] = (categories[code] ?? 0) + 1;
    if (check.severity === 'material') blocking += 1;
    else if (check.severity === 'minor') advisory += 1;
    else severityKnown = false;
  }
  return {
    attempts: results.length,
    count: checks.length,
    blocking: severityKnown ? blocking : UNKNOWN,
    advisory: severityKnown ? advisory : UNKNOWN,
    categories,
    degraded: results.some(result => result.degraded === true),
  };
}

function countCategory(categories: Record<string, number>, code: string): number {
  return categories[code] ?? 0;
}

export function evaluateFinalAnswer(
  records: TraceRecord[],
  identity = identityOf(records),
): FinalAnswerEvaluation {
  const finalizeInfos = records
    .filter(record => record.kind === 'answer_finalize')
    .map(record => object(record.answerFinalizeInfo))
    .filter((info): info is JsonRecord => info !== null);
  const finalizeInfo = last(finalizeInfos);
  const rawDestination = text(finalizeInfo?.destination);
  const hasAnswerActivity = records.some(record =>
    record.kind === 'answer_gate_io'
    || record.kind === 'answer_review_io'
    || record.kind === 'answer_repair_io'
    || record.kind === 'answer_finalize');
  const taskFailed = eventRecords(records, 'task_failed').length > 0;
  const destination = rawDestination && FINAL_DESTINATIONS.has(rawDestination)
    ? rawDestination as FinalAnswerEvaluation['destination']
    : taskFailed && hasAnswerActivity ? 'failed' as const : UNKNOWN;
  const rawCoverage = text(finalizeInfo?.coverage);
  const coverage = rawCoverage === 'complete' || rawCoverage === 'partial' ? rawCoverage : UNKNOWN;
  const review = reviewSummary(records);
  const outcomes = gateOutcomes(records);
  const gate = gateIssueCodes(outcomes);
  const autoFix = gateAutoFixSummary(outcomes);
  const repairRecords = records.filter(record =>
    record.kind === 'answer_repair_io' && object(record.answerRepairInfo));
  const repairAttemptCount = hasAnswerActivity ? repairRecords.length : UNKNOWN;

  let repairOutcome: FinalAnswerEvaluation['repairOutcome'] = UNKNOWN;
  if (repairAttemptCount !== UNKNOWN) {
    if (repairAttemptCount === 0) repairOutcome = 'not_run';
    else if (destination === 'finalize') {
      repairOutcome = (autoFix.counts.degraded_publish ?? 0) > 0 ? 'degraded' : 'succeeded';
    } else if (
      destination === 'fallback'
      || destination === 'salvage'
      || destination === 'no_evidence_blocked'
      || destination === 'failed'
    ) repairOutcome = 'failed';
  }

  let answerVerdict: FinalAnswerEvaluation['answerVerdict'] = UNKNOWN;
  if (destination === 'finalize' && coverage === 'complete') answerVerdict = 'pass';
  else if (
    (destination === 'finalize' && coverage === 'partial')
    || destination === 'fallback'
    || destination === 'salvage'
  ) answerVerdict = 'partial';
  else if (destination === 'no_evidence_blocked' || destination === 'failed') answerVerdict = 'fail';

  const categories = review?.categories;
  // P0-1：只读 Gate 口径（answer_gate_io 的 issues + promotion.issues），不再要求 review
  // 存在——语义 Review 链已删除，新 trace 永远没有 answer_review_io，若仍要求 review 非空
  // 才计算，citationIssueCount 会对全部新 trace 永久 unknown（回归），故与 review 解耦。
  const citationIssueCount = gate.known
    ? gate.codes.filter(code => CITATION_ISSUE_CODES.has(code)).length
    : UNKNOWN;

  return {
    ...identity,
    destination,
    coverage,
    answerVerdict,
    reviewAttemptCount: review?.attempts ?? UNKNOWN,
    reviewIssueCount: review?.count ?? UNKNOWN,
    blockingReviewIssueCount: review?.blocking ?? UNKNOWN,
    advisoryReviewIssueCount: review?.advisory ?? UNKNOWN,
    reviewIssueCategories: categories ?? UNKNOWN,
    reviewDegraded: review?.degraded ?? UNKNOWN,
    repairAttemptCount,
    repairOutcome,
    citationIssueCount,
    fabricationIssueCount: categories ? countCategory(categories, 'fabricated_fact') : UNKNOWN,
    unsupportedSynthesisIssueCount: categories
      ? countCategory(categories, 'unsupported_synthesis')
      : UNKNOWN,
    absenceHandlingIssueCount: categories ? countCategory(categories, 'absence_handling') : UNKNOWN,
    autoFixCounts: autoFix.known ? autoFix.counts : UNKNOWN,
    degradedPublishCount: autoFix.known ? (autoFix.counts.degraded_publish ?? 0) : UNKNOWN,
  };
}

function groupKey(record: TraceRecord): string {
  const event = runtimeEvent(record);
  return JSON.stringify([
    record.conversationId ?? UNKNOWN,
    record.taskId ?? text(event?.taskId) ?? UNKNOWN,
    record.runId ?? text(event?.runId) ?? UNKNOWN,
  ]);
}

/** 按 conversation/task/run 精确分组；缺失的关联字段保留为 unknown，不跨组猜测补齐。 */
export function evaluateAgentV2TraceRecords(records: TraceRecord[]): AgentV2TraceEvaluation[] {
  const groups = new Map<string, TraceRecord[]>();
  for (const record of records) {
    const key = groupKey(record);
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }
  return [...groups.values()].map(group => {
    const identity = identityOf(group);
    return {
      identity,
      research: evaluateResearchTerminal(group, identity),
      finalAnswer: evaluateFinalAnswer(group, identity),
    };
  });
}

/** 一个口径的归约结果：合计 + 真正贡献了数值的运行数（unknown 不计入，也不当 0 计）。 */
export interface MetricAggregate {
  total: number;
  samples: number;
}

export interface MetricVersionSummary {
  metricVersion: MetricVersion;
  runCount: number;
  turn: MetricAggregate;
  acquisition: MetricAggregate;
  assessment: MetricAggregate;
  revision: MetricAggregate;
}

function accumulate(aggregate: MetricAggregate, value: number | EvaluationUnknown): void {
  if (value === UNKNOWN) return;
  aggregate.total += value;
  aggregate.samples += 1;
}

function emptySummary(metricVersion: MetricVersion): MetricVersionSummary {
  return {
    metricVersion,
    runCount: 0,
    turn: { total: 0, samples: 0 },
    acquisition: { total: 0, samples: 0 },
    assessment: { total: 0, samples: 0 },
    revision: { total: 0, samples: 0 },
  };
}

/**
 * 按 metricVersion 分组归约研究环指标（§3.10 工程验收）。
 *
 * 为什么必须分组：v1 只有 transcript turn 口径，v2 才有取证/revision 口径，同名指标在两版
 * 里数的不是同一件事——把两版直接拼成一条趋势线，得到的斜率是口径切换本身，不是行为变化。
 * 返回值恒按 v1、v2 的顺序，只包含实际出现过的版本；每个口径各带 samples，unknown 的运行
 * 既不进 total 也不进 samples（不被当成 0 拉低均值）。
 */
export function summarizeResearchMetricsByVersion(
  evaluations: AgentV2TraceEvaluation[],
): MetricVersionSummary[] {
  const summaries = new Map<MetricVersion, MetricVersionSummary>();
  for (const evaluation of evaluations) {
    const { metricVersion } = evaluation.research;
    const summary = summaries.get(metricVersion) ?? emptySummary(metricVersion);
    summary.runCount += 1;
    accumulate(summary.turn, evaluation.research.turnCount);
    accumulate(summary.acquisition, evaluation.research.acquisitionCount);
    accumulate(summary.assessment, evaluation.research.assessmentCount);
    accumulate(summary.revision, evaluation.research.revisionCount);
    summaries.set(metricVersion, summary);
  }
  return (['v1', 'v2'] as const)
    .map(version => summaries.get(version))
    .filter((summary): summary is MetricVersionSummary => summary !== undefined);
}
