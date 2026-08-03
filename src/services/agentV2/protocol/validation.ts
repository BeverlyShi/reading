import type {
  AnswerDraft,
  AnswerRepairOutput,
  FinalAnswer,
  SemanticReviewCheckCode,
  SemanticReviewResult,
} from './answer';
import { isJsonRecord, isNonEmptyString, isStringArray, type JsonRecord } from './primitives';
import type { PendingDecision, ProbeDecision } from './probe';
import type {
  RejectionCode,
  ResearchSessionV2,
  ResearcherAssistantTurn,
  ResearcherLoopOutcome,
  SearchAttemptRecord,
  SearchCandidateRecord,
  SearchToolResult,
  SubmitAnswerArgs,
  TranscriptEntry,
} from './registry';
import type { ResearchPhaseResult } from './research';
import { AGENT_V2_SCHEMA_VERSION } from './shared';

export class ProtocolValidationError extends Error {
  constructor(public readonly protocol: string, public readonly detail: string) {
    super(`Invalid ${protocol}: ${detail}`);
    this.name = 'ProtocolValidationError';
  }
}

function record(value: unknown, protocol: string): JsonRecord {
  if (!isJsonRecord(value)) {
    throw new ProtocolValidationError(protocol, 'expected an object');
  }
  return value;
}

function schema(value: JsonRecord, protocol: string): void {
  if (value.schemaVersion !== AGENT_V2_SCHEMA_VERSION) {
    throw new ProtocolValidationError(protocol, 'unsupported schemaVersion');
  }
}

function string(value: unknown, protocol: string, field: string): asserts value is string {
  if (!isNonEmptyString(value)) {
    throw new ProtocolValidationError(protocol, `${field} must be a non-empty string`);
  }
}

function stringArray(value: unknown, protocol: string, field: string): asserts value is string[] {
  if (!isStringArray(value)) {
    throw new ProtocolValidationError(protocol, `${field} must be a string array`);
  }
}

function optionalString(value: unknown, protocol: string, field: string): void {
  if (value !== undefined) string(value, protocol, field);
}

/**
 * BEV-378 P0：citationQuotes 的共用校验（submit_answer 参数 / 研究环终态 / compose·repair 输出
 * 三处同形状）。undefined 放行——存量 operation JSON 与旧 transcript 重放读不到该字段，
 * 「缺失」由作答闸门判 quote_missing 并走 repair，不在协议层炸掉整条恢复链路。
 */
function optionalCitationQuotes(value: unknown, protocol: string, field: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    throw new ProtocolValidationError(protocol, `${field} must be an array`);
  }
  value.forEach((entry, index) => {
    const item = record(entry, protocol);
    string(item.alias, protocol, `${field}[${index}].alias`);
    string(item.quote, protocol, `${field}[${index}].quote`);
  });
}

function objectArray(
  value: unknown,
  protocol: string,
  field: string,
  validate: (item: unknown) => void,
): void {
  if (!Array.isArray(value)) {
    throw new ProtocolValidationError(protocol, `${field} must be an array`);
  }
  value.forEach(validate);
}

function scopeTarget(value: unknown, protocol: string): void {
  const target = record(value, protocol);
  if (![
    'selected_text',
    'current_book',
    'prior_turn',
    'named_book',
    'current_topic',
  ].includes(String(target.type))) {
    throw new ProtocolValidationError(protocol, 'invalid scope target type');
  }
  string(target.ref, protocol, 'scopeTarget.ref');
  string(target.label, protocol, 'scopeTarget.label');
}

function sourceConstraint(value: unknown, protocol: string): void {
  const source = record(value, protocol);
  if (!['none', 'book_only', 'web_required', 'no_retrieval'].includes(String(source.mode))) {
    throw new ProtocolValidationError(protocol, 'invalid sourceConstraint');
  }
}

/** AnswerRequirement 形状校验：ResearchOutput（v1）与 ProbeDecision investigate（BEV-360）共用 */
function answerRequirement(value: unknown, protocol: string): void {
  const requirement = record(value, protocol);
  if (!['language', 'format', 'length', 'depth', 'structure', 'source', 'time'].includes(String(requirement.type))) {
    throw new ProtocolValidationError(protocol, 'invalid answer requirement type');
  }
  string(requirement.value, protocol, 'answerRequirement.value');
}

function resolvedScope(value: unknown, protocol: string, ambiguousAllowed: boolean): void {
  const scope = record(value, protocol);
  if (!['none', 'resolved', 'ambiguous'].includes(String(scope.status))) {
    throw new ProtocolValidationError(protocol, 'invalid resolvedScope status');
  }
  if (!ambiguousAllowed && scope.status === 'ambiguous') {
    throw new ProtocolValidationError(protocol, 'ambiguous scope cannot advance');
  }
  const targets = scope.status === 'ambiguous' ? scope.candidates : scope.targets;
  if (scope.status !== 'none' && !Array.isArray(targets)) {
    throw new ProtocolValidationError(protocol, 'resolvedScope targets are required');
  }
  if (Array.isArray(targets)) targets.forEach(item => scopeTarget(item, protocol));
  if (
    scope.status === 'resolved'
    && !['high', 'low'].includes(String(scope.confidence))
  ) {
    throw new ProtocolValidationError(protocol, 'invalid scope confidence');
  }
}

export function assertProbeDecision(value: unknown): asserts value is ProbeDecision {
  const protocol = 'ProbeDecision';
  const decision = record(value, protocol);
  schema(decision, protocol);
  if (!['direct', 'investigate', 'restricted', 'clarify'].includes(String(decision.kind))) {
    throw new ProtocolValidationError(protocol, 'invalid kind');
  }
  sourceConstraint(decision.sourceConstraint, protocol);
  if (decision.kind === 'clarify') {
    if (decision.resolvedQuestion !== null) {
      throw new ProtocolValidationError(protocol, 'clarify must not resolve the question');
    }
    resolvedScope(decision.resolvedScope, protocol, true);
    string(decision.clarificationQuestion, protocol, 'clarificationQuestion');
    return;
  }
  string(decision.resolvedQuestion, protocol, 'resolvedQuestion');
  resolvedScope(decision.resolvedScope, protocol, false);
  if (
    decision.kind === 'direct'
    // evidence_boundary：BEV-361 新增，restricted 保持不检索后的回收形态（见 probe.ts）
    && ![
      'conversation',
      'transformation',
      'provided_text',
      'creative',
      'system_context',
      'evidence_boundary',
    ].includes(String(decision.basis))
  ) {
    throw new ProtocolValidationError(protocol, 'invalid direct basis');
  }
  if (decision.kind === 'restricted') {
    const constraint = record(decision.sourceConstraint, protocol);
    if (constraint.mode !== 'no_retrieval') {
      throw new ProtocolValidationError(protocol, 'restricted requires no_retrieval');
    }
    if (decision.reason !== 'evidence_required_but_retrieval_forbidden') {
      throw new ProtocolValidationError(protocol, 'invalid restricted reason');
    }
  }
  // BEV-369：首轮改路由工具后新增的可选字段——旧落库数据没有这两个字段，
  // 恢复重放（只过外形校验）必须继续通过，故只在字段存在时才校验形状。
  if (decision.kind === 'direct' && decision.answerDraft !== undefined) {
    string(decision.answerDraft, protocol, 'answerDraft');
  }
  if (decision.kind === 'investigate' && decision.initialSearchCalls !== undefined) {
    objectArray(decision.initialSearchCalls, protocol, 'initialSearchCalls', value => {
      const call = record(value, protocol);
      string(call.toolUseId, protocol, 'initialSearchCalls.toolUseId');
      if (!['search_books', 'search_web'].includes(String(call.tool))) {
        throw new ProtocolValidationError(protocol, 'invalid initialSearchCalls.tool');
      }
      record(call.input, protocol);
    });
  }
  if (decision.kind === 'investigate' && decision.answerRequirements !== undefined) {
    objectArray(decision.answerRequirements, protocol, 'answerRequirements', value =>
      answerRequirement(value, protocol));
  }
}

function evidence(value: unknown, evidenceIds: Set<string>): void {
  const protocol = 'ResearchOutput';
  const item = record(value, protocol);
  string(item.id, protocol, 'evidence.id');
  string(item.questionId, protocol, 'evidence.questionId');
  string(item.claim, protocol, 'evidence.claim');
  if (!['supports', 'contradicts'].includes(String(item.relation))) {
    throw new ProtocolValidationError(protocol, 'invalid evidence relation');
  }
  if (item.sourceType === 'book') {
    string(item.bookRef, protocol, 'bookEvidence.bookRef');
    string(item.bookTitle, protocol, 'bookEvidence.bookTitle');
    optionalString(item.chapterTitle, protocol, 'bookEvidence.chapterTitle');
    string(item.quote, protocol, 'bookEvidence.quote');
    const locator = record(item.locator, protocol);
    string(locator.cfiStart, protocol, 'bookEvidence.locator.cfiStart');
    optionalString(locator.cfiEnd, protocol, 'bookEvidence.locator.cfiEnd');
  } else if (item.sourceType === 'web') {
    string(item.url, protocol, 'webEvidence.url');
    string(item.title, protocol, 'webEvidence.title');
    string(item.accessedAt, protocol, 'webEvidence.accessedAt');
    optionalString(item.publisher, protocol, 'webEvidence.publisher');
    optionalString(item.publishedAt, protocol, 'webEvidence.publishedAt');
    optionalString(item.excerpt, protocol, 'webEvidence.excerpt');
  } else {
    throw new ProtocolValidationError(protocol, 'invalid evidence sourceType');
  }
  if (evidenceIds.has(item.id)) {
    throw new ProtocolValidationError(protocol, `duplicate evidence id ${item.id}`);
  }
  evidenceIds.add(item.id);
}

function researchOutput(value: unknown): void {
  const protocol = 'ResearchOutput';
  const output = record(value, protocol);
  schema(output, protocol);
  const task = record(output.task, protocol);
  string(task.resolvedQuestion, protocol, 'task.resolvedQuestion');
  sourceConstraint(task.sourceConstraint, protocol);
  objectArray(task.resolvedScope, protocol, 'task.resolvedScope', item =>
    scopeTarget(item, protocol));
  objectArray(task.answerRequirements, protocol, 'task.answerRequirements', value =>
    answerRequirement(value, protocol));
  if (!Array.isArray(output.evidenceLedger) || !Array.isArray(output.findings)) {
    throw new ProtocolValidationError(protocol, 'findings and evidenceLedger are required');
  }
  const evidenceIds = new Set<string>();
  output.evidenceLedger.forEach(item => evidence(item, evidenceIds));
  output.findings.forEach(value => {
    const finding = record(value, protocol);
    string(finding.questionId, protocol, 'finding.questionId');
    string(finding.researchQuestion, protocol, 'finding.researchQuestion');
    string(finding.conclusion, protocol, 'finding.conclusion');
    stringArray(finding.evidenceIds, protocol, 'finding.evidenceIds');
    if (!['supported', 'contradicted', 'inconclusive'].includes(String(finding.status))) {
      throw new ProtocolValidationError(protocol, 'invalid finding status');
    }
    if (finding.evidenceIds.some(id => !evidenceIds.has(id))) {
      throw new ProtocolValidationError(protocol, 'finding references unknown evidence');
    }
  });
  const coverage = record(output.coverage, protocol);
  if (!['complete', 'partial'].includes(String(coverage.status))) {
    throw new ProtocolValidationError(protocol, 'invalid coverage status');
  }
  stringArray(coverage.unresolvedQuestionIds, protocol, 'coverage.unresolvedQuestionIds');
  stringArray(coverage.gaps, protocol, 'coverage.gaps');
  stringArray(coverage.limitations, protocol, 'coverage.limitations');
  objectArray(coverage.conflicts, protocol, 'coverage.conflicts', value => {
    const conflict = record(value, protocol);
    string(conflict.description, protocol, 'coverage.conflict.description');
    stringArray(conflict.evidenceIds, protocol, 'coverage.conflict.evidenceIds');
    if (conflict.evidenceIds.some(id => !evidenceIds.has(id))) {
      throw new ProtocolValidationError(protocol, 'conflict references unknown evidence');
    }
  });
}

export function assertResearchPhaseResult(value: unknown): asserts value is ResearchPhaseResult {
  const protocol = 'ResearchPhaseResult';
  const result = record(value, protocol);
  schema(result, protocol);
  if (result.kind === 'completed') {
    researchOutput(result.output);
    return;
  }
  if (result.kind === 'needs_clarification') {
    string(result.clarificationQuestion, protocol, 'clarificationQuestion');
    string(result.stateRef, protocol, 'stateRef');
    return;
  }
  if (result.kind === 'blocked') {
    if (![
      'source_unavailable',
      'tool_unavailable',
      'budget_exhausted',
      'required_material_missing',
      'research_failed',
    ].includes(String(result.reasonCode))) {
      throw new ProtocolValidationError(protocol, 'invalid blocked reasonCode');
    }
    string(result.message, protocol, 'message');
    if (typeof result.retryable !== 'boolean') {
      throw new ProtocolValidationError(protocol, 'retryable must be boolean');
    }
    return;
  }
  throw new ProtocolValidationError(protocol, 'invalid kind');
}

export function assertAnswerDraft(value: unknown): asserts value is AnswerDraft {
  const protocol = 'AnswerDraft';
  const draft = record(value, protocol);
  schema(draft, protocol);
  string(draft.body, protocol, 'body');
}

export function assertFinalAnswer(value: unknown): asserts value is FinalAnswer {
  const protocol = 'FinalAnswer';
  const answer = record(value, protocol);
  schema(answer, protocol);
  string(answer.body, protocol, 'body');
  stringArray(answer.evidenceIds, protocol, 'evidenceIds');
  if (!['complete', 'partial'].includes(String(answer.coverage))) {
    throw new ProtocolValidationError(protocol, 'invalid coverage');
  }
  // BEV-366：evidence 为代码从 ledger 复制的已用子集，只做外形检查
  if (answer.evidence !== undefined && !Array.isArray(answer.evidence)) {
    throw new ProtocolValidationError(protocol, 'evidence must be an array when present');
  }
}

export function assertPendingDecision(value: unknown): asserts value is PendingDecision {
  const protocol = 'PendingDecision';
  const decision = record(value, protocol);
  schema(decision, protocol);
  string(decision.id, protocol, 'id');
  string(decision.taskId, protocol, 'taskId');
  string(decision.taskRef, protocol, 'taskRef');
  string(decision.question, protocol, 'question');
  string(decision.sourceOperationId, protocol, 'sourceOperationId');
  string(decision.createdAt, protocol, 'createdAt');
  if (!['clarify', 'restricted'].includes(String(decision.kind))) {
    throw new ProtocolValidationError(protocol, 'invalid kind');
  }
  if (!Number.isInteger(decision.nextProbeAttempt) || Number(decision.nextProbeAttempt) < 1) {
    throw new ProtocolValidationError(protocol, 'nextProbeAttempt must be positive');
  }
  objectArray(decision.options, protocol, 'options', value => {
    const option = record(value, protocol);
    string(option.id, protocol, 'option.id');
    string(option.label, protocol, 'option.label');
    optionalString(option.description, protocol, 'option.description');
    if (option.targetRefs !== undefined) {
      stringArray(option.targetRefs, protocol, 'option.targetRefs');
    }
  });
  if (decision.resolvedAt !== undefined) {
    string(decision.resolvedAt, protocol, 'resolvedAt');
    string(decision.resolutionIdempotencyKey, protocol, 'resolutionIdempotencyKey');
    const resolution = record(decision.resolution, protocol);
    optionalString(resolution.optionId, protocol, 'resolution.optionId');
    optionalString(resolution.freeText, protocol, 'resolution.freeText');
    if (resolution.optionId === undefined && resolution.freeText === undefined) {
      throw new ProtocolValidationError(protocol, 'resolution must contain a value');
    }
  }
}

// ── 证据登记簿 / Transcript（BEV-370）─────────────────────────────────────

export function assertResearchSessionV2(value: unknown): asserts value is ResearchSessionV2 {
  const protocol = 'ResearchSessionV2';
  const session = record(value, protocol);
  schema(session, protocol);
  string(session.researchSessionId, protocol, 'researchSessionId');
  string(session.taskId, protocol, 'taskId');
  string(session.conversationId, protocol, 'conversationId');
  if (![
    'active', 'answer_pending', 'completed', 'partial', 'blocked', 'cancelled',
  ].includes(String(session.status))) {
    throw new ProtocolValidationError(protocol, 'invalid status');
  }
  record(session.contract, protocol);
  const limits = record(session.budgetLimits, protocol);
  if (typeof limits.searchCalls !== 'number' || typeof limits.pageReads !== 'number') {
    throw new ProtocolValidationError(protocol, 'invalid budgetLimits');
  }
  if (typeof session.elapsedMs !== 'number') {
    throw new ProtocolValidationError(protocol, 'elapsedMs must be a number');
  }
  optionalString(session.terminationReason, protocol, 'terminationReason');
  optionalString(session.pendingDecisionRef, protocol, 'pendingDecisionRef');
}

function transcriptToolCall(value: unknown, protocol: string): void {
  const call = record(value, protocol);
  string(call.toolUseId, protocol, 'toolCall.toolUseId');
  string(call.tool, protocol, 'toolCall.tool');
  record(call.input, protocol);
  if (call.argumentError !== undefined && call.argumentError !== 'invalid_json') {
    throw new ProtocolValidationError(protocol, 'invalid toolCall.argumentError');
  }
}

export function assertTranscriptEntry(value: unknown): asserts value is TranscriptEntry {
  const protocol = 'TranscriptEntry';
  const entry = record(value, protocol);
  if (!['assistant', 'tool_result'].includes(String(entry.kind))) {
    throw new ProtocolValidationError(protocol, 'invalid kind');
  }
  if (!Number.isInteger(entry.turnIndex) || Number(entry.turnIndex) < 0) {
    throw new ProtocolValidationError(protocol, 'turnIndex must be a non-negative integer');
  }
  if (!Number.isInteger(entry.ordinal) || Number(entry.ordinal) < 0) {
    throw new ProtocolValidationError(protocol, 'ordinal must be a non-negative integer');
  }
  if (entry.kind === 'assistant') {
    if (entry.ordinal !== 0) {
      throw new ProtocolValidationError(protocol, 'assistant entry ordinal must be 0');
    }
    optionalString(entry.text, protocol, 'text');
    objectArray(entry.toolCalls, protocol, 'toolCalls', v => transcriptToolCall(v, protocol));
    return;
  }
  string(entry.toolUseId, protocol, 'toolUseId');
  string(entry.content, protocol, 'content');
  if (entry.isError !== undefined && typeof entry.isError !== 'boolean') {
    throw new ProtocolValidationError(protocol, 'isError must be boolean');
  }
  optionalString(entry.errorCode, protocol, 'errorCode');
  optionalString(entry.rawResultRef, protocol, 'rawResultRef');
}

export function assertSearchAttemptRecord(value: unknown): asserts value is SearchAttemptRecord {
  const protocol = 'SearchAttemptRecord';
  const attempt = record(value, protocol);
  string(attempt.actionId, protocol, 'actionId');
  string(attempt.researchSessionId, protocol, 'researchSessionId');
  if (!Number.isInteger(attempt.turnIndex) || Number(attempt.turnIndex) < 0) {
    throw new ProtocolValidationError(protocol, 'turnIndex must be a non-negative integer');
  }
  string(attempt.tool, protocol, 'tool');
  string(attempt.query, protocol, 'query');
  string(attempt.queryFingerprint, protocol, 'queryFingerprint');
  stringArray(attempt.targetRefs, protocol, 'targetRefs');
  if (!['running', 'completed', 'empty', 'failed', 'rejected'].includes(String(attempt.status))) {
    throw new ProtocolValidationError(protocol, 'invalid status');
  }
  optionalString(attempt.errorCode, protocol, 'errorCode');
}

export function assertSearchCandidateRecord(value: unknown): asserts value is SearchCandidateRecord {
  const protocol = 'SearchCandidateRecord';
  const candidate = record(value, protocol);
  string(candidate.candidateRef, protocol, 'candidateRef');
  string(candidate.actionId, protocol, 'actionId');
  string(candidate.researchSessionId, protocol, 'researchSessionId');
  if (!['book', 'web'].includes(String(candidate.sourceType))) {
    throw new ProtocolValidationError(protocol, 'invalid sourceType');
  }
  if (typeof candidate.citable !== 'boolean') {
    throw new ProtocolValidationError(protocol, 'citable must be boolean');
  }
  optionalString(candidate.resultId, protocol, 'resultId');
  string(candidate.snippet, protocol, 'snippet');
  record(candidate.sourceFacts, protocol);
  if (!Number.isInteger(candidate.aliasOrdinal) || Number(candidate.aliasOrdinal) < 1) {
    throw new ProtocolValidationError(protocol, 'aliasOrdinal must be a positive integer');
  }
  // BEV-378：origin 可选，历史数据缺省——放行 undefined，只在存在时校验取值合法
  if (candidate.origin !== undefined && !['search', 'read_page'].includes(String(candidate.origin))) {
    throw new ProtocolValidationError(protocol, 'invalid origin');
  }
}

const REJECTION_CODES: RejectionCode[] = [
  'invalid_arguments',
  'scope_violation',
  'source_forbidden',
  'source_unavailable',
  'duplicate_query',
  'source_exhausted',
  'budget_exhausted',
  'concurrency_limit',
  'research_not_started',
  'timeout',
  'search_failed',
];

export function assertSearchToolResult(value: unknown): asserts value is SearchToolResult {
  const protocol = 'SearchToolResult';
  const result = record(value, protocol);
  string(result.toolUseId, protocol, 'toolUseId');
  if (!['ok', 'empty', 'rejected', 'failed'].includes(String(result.status))) {
    throw new ProtocolValidationError(protocol, 'invalid status');
  }
  if (result.rejection !== undefined) {
    const rejection = record(result.rejection, protocol);
    if (!REJECTION_CODES.includes(rejection.code as RejectionCode)) {
      throw new ProtocolValidationError(protocol, 'invalid rejection code');
    }
    string(rejection.message, protocol, 'rejection.message');
  }
  objectArray(result.candidates, protocol, 'candidates', value => {
    const candidate = record(value, protocol);
    string(candidate.alias, protocol, 'candidates.alias');
    // snippet 允许空串：单轮聚合超出 TRANSCRIPT_TURN_MAX_CHARS 时，toolExecutor 会把低位
    // candidate 的 snippet 裁成空串（保留 alias/source），不能用非空校验拦下这个合法状态。
    if (typeof candidate.snippet !== 'string') {
      throw new ProtocolValidationError(protocol, 'candidates.snippet must be a string');
    }
    if (typeof candidate.citable !== 'boolean') {
      throw new ProtocolValidationError(protocol, 'candidates.citable must be boolean');
    }
    string(candidate.source, protocol, 'candidates.source');
    optionalString(candidate.locatorHint, protocol, 'candidates.locatorHint');
    if (candidate.origin !== undefined && !['search', 'read_page'].includes(String(candidate.origin))) {
      throw new ProtocolValidationError(protocol, 'candidates.origin invalid');
    }
  });
  const budgetRemaining = record(result.budgetRemaining, protocol);
  if (
    typeof budgetRemaining.searchCalls !== 'number'
    || typeof budgetRemaining.pageReads !== 'number'
  ) {
    throw new ProtocolValidationError(protocol, 'invalid budgetRemaining');
  }
  optionalString(result.contextText, protocol, 'contextText');
  optionalString(result.notice, protocol, 'notice');
  if (result.sourceCoverage !== undefined) {
    objectArray(result.sourceCoverage, protocol, 'sourceCoverage', value => {
      const state = record(value, protocol);
      string(state.sourceRef, protocol, 'sourceCoverage.sourceRef');
      if (!['unread', 'partial', 'complete'].includes(String(state.coverage))) {
        throw new ProtocolValidationError(protocol, 'sourceCoverage.coverage invalid');
      }
      if (![
        'full_text_loaded', 'chapter_fully_read', 'structural_sample', 'semantic_hits',
      ].includes(String(state.reason))) {
        throw new ProtocolValidationError(protocol, 'sourceCoverage.reason invalid');
      }
      optionalString(state.contentVersion, protocol, 'sourceCoverage.contentVersion');
    });
  }
}

// ── Researcher Loop 驱动器（BEV-372）───────────────────────────────────────

/**
 * submit_answer 工具调用参数校验。partial ⇒ limitations 必须是非空数组——
 * 「部分覆盖」却不说明缺什么，等于没交代研究边界，和不给 limitations 一样不可接受。
 */
export function assertSubmitAnswerArgs(value: unknown): asserts value is SubmitAnswerArgs {
  const protocol = 'SubmitAnswerArgs';
  const args = record(value, protocol);
  if (!['complete', 'partial'].includes(String(args.coverage))) {
    throw new ProtocolValidationError(protocol, 'invalid coverage');
  }
  string(args.answerDraft, protocol, 'answerDraft');
  if (args.coverage === 'partial') {
    if (!isStringArray(args.limitations) || args.limitations.length === 0) {
      throw new ProtocolValidationError(protocol, 'partial coverage requires non-empty limitations');
    }
  } else if (args.limitations !== undefined) {
    stringArray(args.limitations, protocol, 'limitations');
  }
  optionalCitationQuotes(args.citationQuotes, protocol, 'citationQuotes');
}

/**
 * research/loopDriver.ts 的 run()/resume() 终态返回值校验。无 schemaVersion 字段
 * （ResearcherLoopOutcome 类型本身没有），与 assertResearchPhaseResult 校验的旧协议
 * 产物共用同一个 operation 命名空间（operationId(taskId,'research',attempt)）——
 * workflowActors.ts 的 research actor 按 services.researcherLoop 是否装配二选一校验，
 * recovery.ts 按同一操作 result 先后尝试两个 assert 区分新旧数据形状（BEV-376）。
 */
export function assertResearcherLoopOutcome(
  value: unknown,
): asserts value is ResearcherLoopOutcome {
  const protocol = 'ResearcherLoopOutcome';
  const outcome = record(value, protocol);
  if (!['answer_submitted', 'blocked', 'cancelled'].includes(String(outcome.kind))) {
    throw new ProtocolValidationError(protocol, 'invalid kind');
  }
  string(outcome.researchSessionId, protocol, 'researchSessionId');
  if (outcome.kind === 'answer_submitted') {
    if (!['complete', 'partial'].includes(String(outcome.coverage))) {
      throw new ProtocolValidationError(protocol, 'invalid coverage');
    }
    string(outcome.answerDraft, protocol, 'answerDraft');
    if (outcome.limitations !== undefined) {
      stringArray(outcome.limitations, protocol, 'limitations');
    }
    optionalCitationQuotes(outcome.citationQuotes, protocol, 'citationQuotes');
    return;
  }
  if (outcome.kind === 'blocked') {
    string(outcome.reasonCode, protocol, 'reasonCode');
    string(outcome.message, protocol, 'message');
    if (typeof outcome.retryable !== 'boolean') {
      throw new ProtocolValidationError(protocol, 'retryable must be boolean');
    }
  }
}

/** answer/repairServiceV2.ts 的输出校验（BEV-376） */
export function assertAnswerRepairOutput(value: unknown): asserts value is AnswerRepairOutput {
  const protocol = 'AnswerRepairOutput';
  const output = record(value, protocol);
  schema(output, protocol);
  string(output.answerDraft, protocol, 'answerDraft');
  if (!['complete', 'partial'].includes(String(output.coverage))) {
    throw new ProtocolValidationError(protocol, 'invalid coverage');
  }
  if (output.limitations !== undefined) {
    stringArray(output.limitations, protocol, 'limitations');
  }
  optionalCitationQuotes(output.citationQuotes, protocol, 'citationQuotes');
}

const SEMANTIC_REVIEW_V2_CODES: SemanticReviewCheckCode[] = [
  'fabricated_fact',
  'citation_mismatch',
  'reversed_conclusion',
  'number_unit_error',
  'misleading_completeness',
];

/** answer/reviewServiceV2.ts 的输出校验（BEV-368 R1/R2：四类实质性错误 + coverage 连锁项，severity 门控） */
export function assertSemanticReviewResult(value: unknown): asserts value is SemanticReviewResult {
  const protocol = 'SemanticReviewResult';
  const result = record(value, protocol);
  schema(result, protocol);
  if (!Array.isArray(result.checks)) {
    throw new ProtocolValidationError(protocol, 'checks must be an array');
  }
  if (result.degraded !== undefined && typeof result.degraded !== 'boolean') {
    throw new ProtocolValidationError(protocol, 'invalid degraded');
  }
  result.checks.forEach(value => {
    const check = record(value, protocol);
    if (!SEMANTIC_REVIEW_V2_CODES.includes(check.code as SemanticReviewCheckCode)) {
      throw new ProtocolValidationError(protocol, 'invalid check code');
    }
    if (!['material', 'minor'].includes(String(check.severity))) {
      throw new ProtocolValidationError(protocol, 'invalid check severity');
    }
    string(check.analysis, protocol, 'check.analysis');
    optionalString(check.claimExcerpt, protocol, 'check.claimExcerpt');
    if (check.materialAliases !== undefined) {
      stringArray(check.materialAliases, protocol, 'check.materialAliases');
    }
    if (
      check.fixability !== undefined
      && !['fixable', 'unfixable'].includes(String(check.fixability))
    ) {
      throw new ProtocolValidationError(protocol, 'invalid check.fixability');
    }
  });
}

export function assertResearcherAssistantTurn(
  value: unknown,
): asserts value is ResearcherAssistantTurn {
  const protocol = 'ResearcherAssistantTurn';
  const turn = record(value, protocol);
  optionalString(turn.text, protocol, 'text');
  objectArray(turn.toolCalls, protocol, 'toolCalls', v => transcriptToolCall(v, protocol));
  if ((turn.toolCalls as unknown[]).length === 0) {
    throw new ProtocolValidationError(protocol, 'toolCalls must not be empty');
  }
}
