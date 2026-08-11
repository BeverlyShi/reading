/**
 * Agent V2 离线 trace 评测：只归约结构化字段，不读取正文做关键词分类。
 * Research 与 Final Answer 分开计算，答案阶段的失败不会回写研究终局结论。
 *
 * 硬切阶段 4 重写：旧版的口径大半建立在 Gate/Compose 管线的专属 trace 上
 * （sufficiency_gate_io 数「问了几次判官」、answer_gate_io 数引用问题、answer_review_io 数
 * 语义审查、research_agent_phase_started 数取证轮与 revision）。那些 kind 已随管线拆除，
 * **不能原样保留**——它们不会报错，只会静默恒 0/恒 unknown，产出看似正常实则全假的评测结论。
 * 本版按 agent 循环的真实事实重算：
 *  - 研究轮数：research_turn_started（无则回落 research_transcript 的最大 turnIndex）+1；
 *  - 检索次数：research_tool_started 里的 search_book/search_web（含旧管线的 search_books）；
 *  - 收口方式：research_forced_closure 有无 → forced / model_submit，task_blocked → blocked；
 *  - 交付结论：answer_finalize 的 destination/coverage，task_failed 兜底。
 * metricVersion 保留但语义换成「哪一代管线产出的 trace」：v2 = agent 循环（有
 * answer_finalize 且无 Gate 专属 kind 的判定不做），v1 = 历史 Gate 管线数据。取证/评估/
 * revision 三个口径在 agent 形态下没有对应事实，整体删除而不是留一个恒 unknown 的字段。
 */
import type { TraceRecord } from '../aiChatTraceSink';
import { closureReasonForGuardDimension, type ClosureReason } from '../agentV2/protocol';

export type EvaluationUnknown = 'unknown';

export interface TraceEvaluationIdentity {
  conversationId: string | EvaluationUnknown;
  taskId: string | EvaluationUnknown;
  runId: string | EvaluationUnknown;
}

export interface ResearchTerminalEvaluation extends TraceEvaluationIdentity {
  terminal: 'model_submit' | 'forced' | 'blocked' | EvaluationUnknown;
  /** 强制收口的机械维度（agent 护栏的 kind 经 closureReasonForGuardDimension 归一） */
  closureReason: ClosureReason | EvaluationUnknown;
  /** 轮次口径：research_turn_started / research_transcript 的最大轮次 +1（语义跨版本冻结） */
  turnCount: number | EvaluationUnknown;
  /** 本次运行真正执行过的书内/联网检索次数 */
  searchCount: number | EvaluationUnknown;
  processVerdict: 'pass' | 'partial' | 'fail' | EvaluationUnknown;
}

export interface FinalAnswerEvaluation extends TraceEvaluationIdentity {
  /**
   * 'salvage' / 'fallback' / 'no_evidence_blocked' 仅为历史 trace 保留可解析性——草稿抢救与
   * 兜底摘要随 Gate 管线拆除，新写入恒为 'finalize'（见 traceAdapter.ts）。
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
/** 模型面工具名（agent 循环）与登记簿工具名（历史 trace）并列，两代数据同一口径 */
const SEARCH_TOOLS = new Set(['search_book', 'search_books', 'search_web']);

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

function forcedClosureReason(records: TraceRecord[]): ClosureReason | EvaluationUnknown {
  const reason = text(last(eventRecords(records, 'research_forced_closure'))?.reason);
  if (!reason) return UNKNOWN;
  const mapped = closureReasonForGuardDimension(reason);
  if (mapped) return mapped;
  // agent 护栏的 kind 与旧 Guard 维度名不完全重合，逐条显式映射，不靠字符串巧合
  const guardKindToClosure: Record<string, ClosureReason> = {
    budget_exhausted: 'search_budget',
    page_reads_exhausted: 'read_budget',
    round_exhausted: 'turn_limit',
  };
  if (guardKindToClosure[reason]) return guardKindToClosure[reason];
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
      return typeof tool === 'string' && SEARCH_TOOLS.has(tool);
    }).length;
  }
  return {
    turnCount: turns.length > 0
      ? Math.max(...turns) + 1
      : transcriptObserved && maxTurn >= 0 ? maxTurn + 1 : UNKNOWN,
    searchCount: toolStarts.length > 0
      ? toolStarts.filter(event => typeof event.tool === 'string' && SEARCH_TOOLS.has(event.tool)).length
      : transcriptObserved ? transcriptSearchCount : UNKNOWN,
  };
}

export function evaluateResearchTerminal(
  records: TraceRecord[],
  identity = identityOf(records),
): ResearchTerminalEvaluation {
  const forced = eventRecords(records, 'research_forced_closure');
  // 「这次运行到底研究过没有」的判定：三条事实任一成立即算。它决定 blocked 该记在研究头上
  // 还是不知道——没有任何研究痕迹的 task_blocked 可能来自探测环，不该污染研究指标。
  const hasResearchActivity = eventRecords(records, 'research_loop_started').length > 0
    || eventRecords(records, 'research_turn_started').length > 0
    || records.some(record => record.kind === 'research_transcript');
  const blocked = eventRecords(records, 'task_blocked').length > 0;
  const delivered = records.some(record => record.kind === 'answer_finalize')
    || eventRecords(records, 'research_answer_pending').length > 0;
  const terminal = blocked && hasResearchActivity
    ? 'blocked' as const
    : delivered
      ? forced.length > 0 ? 'forced' as const : 'model_submit' as const
      : UNKNOWN;
  const { turnCount, searchCount } = researchCounts(records);

  let processVerdict: ResearchTerminalEvaluation['processVerdict'] = UNKNOWN;
  if (terminal === 'blocked') processVerdict = 'fail';
  else if (terminal === 'forced') processVerdict = 'partial';
  else if (terminal === 'model_submit') processVerdict = 'pass';

  return {
    ...identity,
    terminal,
    closureReason: terminal === 'forced' ? forcedClosureReason(records) : UNKNOWN,
    turnCount,
    searchCount,
    processVerdict,
  };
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
  const hasAnswerActivity = finalizeInfos.length > 0
    || eventRecords(records, 'research_loop_started').length > 0;
  const taskFailed = eventRecords(records, 'task_failed').length > 0;
  const destination = rawDestination && FINAL_DESTINATIONS.has(rawDestination)
    ? rawDestination as FinalAnswerEvaluation['destination']
    : taskFailed && hasAnswerActivity ? 'failed' as const : UNKNOWN;
  const rawCoverage = text(finalizeInfo?.coverage);
  const coverage = rawCoverage === 'complete' || rawCoverage === 'partial' ? rawCoverage : UNKNOWN;

  let answerVerdict: FinalAnswerEvaluation['answerVerdict'] = UNKNOWN;
  if (destination === 'finalize' && coverage === 'complete') answerVerdict = 'pass';
  else if (
    (destination === 'finalize' && coverage === 'partial')
    || destination === 'fallback'
    || destination === 'salvage'
  ) answerVerdict = 'partial';
  else if (destination === 'no_evidence_blocked' || destination === 'failed') answerVerdict = 'fail';

  return { ...identity, destination, coverage, answerVerdict };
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

export interface ResearchMetricsSummary {
  runCount: number;
  turn: MetricAggregate;
  search: MetricAggregate;
}

function accumulate(aggregate: MetricAggregate, value: number | EvaluationUnknown): void {
  if (value === UNKNOWN) return;
  aggregate.total += value;
  aggregate.samples += 1;
}

/**
 * 归约研究环指标。硬切阶段 4 起两个口径（轮次 / 检索次数）在新旧两代 trace 上语义一致，
 * 因而不再按 metricVersion 分组——旧版分组的存在理由是取证/revision 口径只有 v2 才有，
 * 那两个口径已随 Gate 管线一并删除。unknown 的运行既不进 total 也不进 samples。
 */
export function summarizeResearchMetrics(
  evaluations: AgentV2TraceEvaluation[],
): ResearchMetricsSummary {
  const summary: ResearchMetricsSummary = {
    runCount: 0,
    turn: { total: 0, samples: 0 },
    search: { total: 0, samples: 0 },
  };
  for (const evaluation of evaluations) {
    summary.runCount += 1;
    accumulate(summary.turn, evaluation.research.turnCount);
    accumulate(summary.search, evaluation.research.searchCount);
  }
  return summary;
}
