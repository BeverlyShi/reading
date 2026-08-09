/**
 * Agent V2 离线 trace 评测：只归约结构化字段，不读取正文做关键词分类。
 * Research 与 Final Answer 分开计算，答案阶段的失败不会回写研究终局结论。
 */
import type { TraceRecord } from '../aiChatTraceSink';
import {
  closureReasonForGuardDimension,
  type ClosureReason,
} from '../agentV2/protocol';

export type EvaluationUnknown = 'unknown';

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
  turnCount: number | EvaluationUnknown;
  searchCount: number | EvaluationUnknown;
  requiredDimensionCoverage: RequiredDimensionCoverage | EvaluationUnknown;
  processVerdict: 'pass' | 'partial' | 'fail' | EvaluationUnknown;
}

export interface FinalAnswerEvaluation extends TraceEvaluationIdentity {
  destination:
    | 'finalize'
    | 'salvage'
    | 'fallback'
    | 'no_evidence_blocked'
    | 'failed'
    | EvaluationUnknown;
  coverage: 'complete' | 'partial' | EvaluationUnknown;
  answerVerdict: 'pass' | 'partial' | 'fail' | EvaluationUnknown;
  reviewAttemptCount: number | EvaluationUnknown;
  reviewIssueCount: number | EvaluationUnknown;
  blockingReviewIssueCount: number | EvaluationUnknown;
  advisoryReviewIssueCount: number | EvaluationUnknown;
  reviewIssueCategories: Record<string, number> | EvaluationUnknown;
  reviewDegraded: boolean | EvaluationUnknown;
  repairAttemptCount: number | EvaluationUnknown;
  repairOutcome: 'succeeded' | 'failed' | 'not_run' | EvaluationUnknown;
  citationIssueCount: number | EvaluationUnknown;
  fabricationIssueCount: number | EvaluationUnknown;
  unsupportedSynthesisIssueCount: number | EvaluationUnknown;
  absenceHandlingIssueCount: number | EvaluationUnknown;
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
    turnCount,
    searchCount,
    requiredDimensionCoverage,
    processVerdict,
  };
}

function issueCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => text(object(item)?.code)).filter((code): code is string => Boolean(code));
}

function gateIssueCodes(records: TraceRecord[]): { known: boolean; codes: string[] } {
  const outcomes = records
    .filter(record => record.kind === 'answer_gate_io')
    .map(record => object(record.answerGateOutcome))
    .filter((outcome): outcome is JsonRecord => outcome !== null);
  const codes: string[] = [];
  for (const outcome of outcomes) {
    codes.push(...issueCodes(outcome.issues));
    codes.push(...issueCodes(object(outcome.promotion)?.issues));
  }
  return { known: outcomes.length > 0, codes };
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
  const gate = gateIssueCodes(records);
  const repairRecords = records.filter(record =>
    record.kind === 'answer_repair_io' && object(record.answerRepairInfo));
  const repairAttemptCount = hasAnswerActivity ? repairRecords.length : UNKNOWN;

  let repairOutcome: FinalAnswerEvaluation['repairOutcome'] = UNKNOWN;
  if (repairAttemptCount !== UNKNOWN) {
    if (repairAttemptCount === 0) repairOutcome = 'not_run';
    else if (destination === 'finalize') repairOutcome = 'succeeded';
    else if (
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
  const citationIssueCount = review && gate.known
    ? countCategory(categories!, 'citation_mismatch')
      + gate.codes.filter(code => CITATION_ISSUE_CODES.has(code)).length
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
