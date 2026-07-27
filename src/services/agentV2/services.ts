import type {
  AgentPhase,
  AgentRuntimeEvent,
  AgentTerminalState,
  AnswerDraft,
  AnswerRepairOutput,
  AnswerValidation,
  ConversationTurn,
  DecisionResolution,
  FinalAnswer,
  FrozenTask,
  PendingDecision,
  PersistedOperation,
  PlannerContext,
  ProbeContext,
  ProbeDecision,
  ResearchBudgetState,
  ResearchOutput,
  ResearchPhaseResult,
  ResearchPlan,
  ResearchRoundMetrics,
  ResearchSessionStatus,
  ResearchSessionV2,
  ResearchSessionV2Init,
  ResearchSource,
  RollingSummary,
  SearchAttemptRecord,
  SearchAttemptStatus,
  SearchCandidateRecord,
  SemanticReviewResult,
  SupervisorContext,
  TaskContract,
  TranscriptEntry,
} from './protocol';
import type { ChatOptions, ChatResult, LlmMessage } from '../llm/types';
import type { SupervisorValidationContext } from './research/decisionValidation';
import type { ResearcherLoopService } from './research/loopDriver';
import type { ReviewV2Input } from './answer/reviewPayloadV2';
import type { RepairV2Input } from './answer/repairServiceV2';

export interface PhaseCall {
  operationId: string;
  idempotencyKey: string;
  signal: AbortSignal;
}

// [BEV-362 停用] Probe 改为「接收调用层组装好的终态上下文」，不再让 Service 自查库/读历史/解析焦点。
//   旧 ProbeInput（task + resolution）由 workflow actor 用 buildProbeContext 组装成 ProbeContext 替代。
//   原文已归档至 BEV-362 评论区（BEV-366 清理）。
//
// [BEV-363 更正] 本注释原先还归档了「旧 ResearchInput（task + decision）」，称其由
// buildResearchBaseContext 替代。该改动已被 BEV-363 回退——actor 里查不到资源/工具/预算，
// 传出去的是一份三者全空的上下文（理由见下方 ResearchInput）。task + decision 现为在用形态，
// 归档副本会与真身重复且自相矛盾，故移除；完整原文见 BEV-363 评论区。

/** 探测阶段入参：完全接收调用层用纯 Builder 组装好的 ProbeContext（BEV-362 §3） */
export interface ProbeInput extends PhaseCall {
  context: ProbeContext;
  /**
   * BEV-361：模型编造的 ref 被剔除时回调。由 actor 传入闭包转成 probe_ref_rejected
   * 运行时事件——事件需要 taskId/runId，而 ProbeService 不该依赖 FrozenTask 与 eventSink。
   */
  onRefRejected?: (rejection: {
    ref: string;
    reason: 'unknown_ref' | 'type_mismatch';
  }) => void;
  /**
   * BEV-369：首轮工具调用违反 §2.2 裁决规则（取交集/截断）时回调，供 actor 转成
   * first_turn_violation 运行时事件。同 onRefRejected 的理由，不在此处依赖 probe 实现层类型。
   */
  onViolation?: (violation: {
    kind: 'routing_with_search_dropped' | 'search_calls_truncated';
    dropped: number;
  }) => void;
}

/**
 * 研究阶段入参：ResearchService 作为研究循环编排器，接收冻结任务 + investigate 决策。
 * ResearchState/迭代细节不上浮到 Controller/状态机（守 BEV-367 边界）。
 *
 * [BEV-363 修正] BEV-362 一度改为传 baseContext，由 actor 用 buildResearchBaseContext 组装。
 * 但资源/工具/预算要查库才知道，actor 里拿不到，实际传出去的是一份 resources/tools/budget
 * 全空的上下文——Planner 会在「零资源、零工具、零预算」下规划。故收回由 Service 组装：
 * 库读取全发生在 execute() 内，幂等重放命中 completed 时一次库都不查。
 */
export interface ResearchInput extends PhaseCall {
  task: FrozenTask;
  decision: Extract<ProbeDecision, { kind: 'investigate' }>;
  /**
   * BEV-363：研究进展与每轮计量外发。同 ProbeInput.onRefRejected 的理由——
   * 运行时事件需要 taskId/runId，而 ResearchService 不该依赖 FrozenTask 与 eventSink。
   */
  onProgress?: (message: string) => void;
  onRound?: (metrics: ResearchRoundMetrics) => void;
}

/**
 * Planner/Supervisor 阶段入参：完全接收终态上下文（BEV-362 定义接口，BEV-363 实现）。
 *
 * researchSessionId / allowedSources 不进模型上下文，但真值校验要用：前者是代码持有的
 * 会话身份（模型给什么都不采信），后者是来源约束与工具可用性取交的结果。
 */
export interface PlannerInput extends PhaseCall {
  context: PlannerContext;
  researchSessionId: string;
  allowedSources: ResearchSource[];
}

/**
 * validation 与 PlannerInput 的 researchSessionId / allowedSources 同理：真值边界
 * （问题全集、本轮真实取回的 resultRef、可用来源）不进模型上下文，但校验要用。
 * 类型由 research/decisionValidation 定义，避免协议层反向依赖实现层。
 */
export interface SupervisorInput extends PhaseCall {
  context: SupervisorContext;
  validation: SupervisorValidationContext;
}

export interface DirectAnswerInput extends PhaseCall {
  task: FrozenTask;
  decision: Extract<ProbeDecision, { kind: 'direct' }>;
}

export interface ComposeAnswerInput extends PhaseCall {
  task: FrozenTask;
  researchOutput: ResearchOutput;
}

export interface ReviewAnswerInput extends PhaseCall {
  task: FrozenTask;
  researchOutput: ResearchOutput;
  draft: AnswerDraft;
}

export interface RepairAnswerInput extends ReviewAnswerInput {
  validation: AnswerValidation;
}

export interface FinalizeAnswerInput extends ComposeAnswerInput {
  draft: AnswerDraft;
}

export interface ProbeService {
  probe(input: ProbeInput): Promise<ProbeDecision>;
}

export interface ResearchService {
  research(input: ResearchInput): Promise<ResearchPhaseResult>;
}

/**
 * BEV-372：Researcher Loop 驱动器的模型调用端口。与 ProbeCompletion/PlannerCompletion
 * 同款取舍（research/probeService.ts、research/plannerService.ts）——业务只声明
 * messages/tools/toolChoice，服务商/任务名映射由 research/researcherCall.ts 的默认实现处理。
 */
export interface ResearcherCallInput {
  messages: LlmMessage[];
  tools: object[];
  toolChoice?: ChatOptions['toolChoice'];
  signal: AbortSignal;
}

export interface ResearcherCallService {
  call(input: ResearcherCallInput): Promise<ChatResult>;
}

/** Planner/Supervisor 服务：只接收终态上下文，实现（模型逻辑）归 BEV-363 研究环 */
export interface PlannerService {
  plan(input: PlannerInput): Promise<ResearchPlan>;
}

// [BEV-363 停用] SupervisorService.supervise(input): Promise<ResearchSupervisorDecision>
//   取用方还需要「应用 planPatch 后的问题列表」，只回 decision 会把新增问题静默丢掉，
//   于是全仓只有 superviseDecision 有调用点。接口收敛到 research/supervisorService.ts 的
//   ResearchSupervisorService 单一方法，这里不再留一个没人实现得对的窄签名。

export interface AnswerService {
  answerDirect(input: DirectAnswerInput): Promise<FinalAnswer>;
  compose(input: ComposeAnswerInput): Promise<AnswerDraft>;
  review(input: ReviewAnswerInput): Promise<AnswerValidation>;
  repair(input: RepairAnswerInput): Promise<AnswerDraft>;
  finalize(input: FinalizeAnswerInput): Promise<FinalAnswer>;
}

/**
 * BEV-376：v2 终端作答闸门的模型调用面——只有 Reviewer v2 / Repair v2 两步真的调模型
 * （Gate/Finalize/Fallback 全纯代码，不需要注入点）。同 AnswerService 之于 v1 的取舍：
 * 生产默认走各自文件的 chatComplete(...) 实现（answerActorsV2.ts 未装配时的兜底），
 * 测试可整体替换掉，不必落到每个 chatComplete 调用点分别打桩。
 */
export interface AnswerServiceV2 {
  review(input: ReviewV2Input, signal: AbortSignal): Promise<SemanticReviewResult>;
  repair(input: RepairV2Input, signal: AbortSignal): Promise<AnswerRepairOutput>;
}

export interface OperationClaim {
  status: 'claimed' | 'running' | 'completed';
  result?: unknown;
}

export interface ResolveDecisionResult {
  applied: boolean;
  decision: PendingDecision;
}

export interface AgentRepository {
  loadTask(taskId: string): Promise<FrozenTask | null>;
  saveTask(task: FrozenTask): Promise<void>;
  /** BEV-361：探测完成后把 resolvedQuestion/scope/来源约束冻结进契约（saveTask 只负责创建） */
  updateTaskContract(taskId: string, contract: TaskContract): Promise<void>;
  loadOperation(operationId: string): Promise<PersistedOperation | null>;
  claimOperation(operation: PersistedOperation, recover: boolean): Promise<OperationClaim>;
  completeOperation(operationId: string, result: unknown, completedAt: string): Promise<void>;
  loadPendingDecision(taskId: string): Promise<PendingDecision | null>;
  savePendingDecision(decision: PendingDecision): Promise<void>;
  resolvePendingDecision(
    decisionId: string,
    resolution: DecisionResolution,
    idempotencyKey: string,
    resolvedAt: string,
  ): Promise<ResolveDecisionResult>;
  loadTerminalState(taskId: string): Promise<AgentTerminalState | null>;
  saveTerminalState(terminal: AgentTerminalState): Promise<void>;
  // BEV-362：探测阶段组装 ProbeContext 所需的会话记忆读取。写入由会话/摘要层负责，
  // 仓库只暴露读；无历史时返回空数组 / null（合法的「无记忆」态）。
  loadRecentTurns(conversationId: string, limit?: number): Promise<ConversationTurn[]>;
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null>;
  /** BEV-361：远距离指代召回按 message id 取原始片段 */
  loadTurnsByIds(ids: string[]): Promise<ConversationTurn[]>;
}

export interface AgentEventSink {
  emit(event: AgentRuntimeEvent): void | Promise<void>;
}

/**
 * BEV-370：v2 证据登记簿端口——供未来的自由工具循环驱动器（BEV-372）注入。
 * 只是 persistence/registryStore.ts 函数签名的接口化（同 AgentRepository 之于
 * SqlAgentRepository 的关系），让驱动器不必直接依赖持久层实现，也便于测试注入替身。
 * 本 issue 不接线：没有任何生产代码构造实现此接口的对象。
 */
export interface ResearchRegistryPort {
  createResearchSessionV2(init: ResearchSessionV2Init): Promise<void>;
  loadResearchSessionV2(researchSessionId: string): Promise<ResearchSessionV2 | null>;
  findActiveSessionByTask(taskId: string): Promise<ResearchSessionV2 | null>;
  setSessionStatusV2(researchSessionId: string, status: ResearchSessionStatus): Promise<boolean>;
  addElapsedMs(researchSessionId: string, deltaMs: number): Promise<void>;
  insertAttempt(record: SearchAttemptRecord): Promise<boolean>;
  settleAttempt(
    actionId: string,
    status: Exclude<SearchAttemptStatus, 'running'>,
    errorCode?: string,
    rawResult?: unknown,
  ): Promise<boolean>;
  attemptById(actionId: string): Promise<SearchAttemptRecord | null>;
  rawResultOf(actionId: string): Promise<unknown | null>;
  seenFingerprints(researchSessionId: string): Promise<Set<string>>;
  seenResultIds(researchSessionId: string): Promise<Set<string>>;
  registerCandidate(
    record: Omit<SearchCandidateRecord, 'aliasOrdinal'>,
  ): Promise<SearchCandidateRecord>;
  candidateByRef(candidateRef: string): Promise<SearchCandidateRecord | null>;
  candidateByAlias(
    researchSessionId: string,
    aliasOrdinal: number,
  ): Promise<SearchCandidateRecord | null>;
  candidatesByAction(actionId: string): Promise<SearchCandidateRecord[]>;
  deriveBudgetState(researchSessionId: string): Promise<ResearchBudgetState>;
}

/** BEV-370：transcript 逐轮持久化端口，同 ResearchRegistryPort 的取舍——本 issue 不接线 */
export interface ResearchTranscriptPort {
  upsertTranscriptEntry(researchSessionId: string, entry: TranscriptEntry): Promise<void>;
  loadTranscript(researchSessionId: string): Promise<TranscriptEntry[]>;
}

export interface AgentWorkflowServices {
  probe: ProbeService;
  research: ResearchService;
  answer: AnswerService;
  repository: AgentRepository;
  eventSink: AgentEventSink;
  now?: () => string;
  /**
   * BEV-370：v2 自由工具循环装配点，可选字段——BEV-371/372 接线前恒为 undefined，
   * 不改变现有 AgentWorkflowServices 构造点（workflowMachine/actors/测试桩）的既有行为。
   */
  researchRegistry?: ResearchRegistryPort;
  researchTranscript?: ResearchTranscriptPort;
  /**
   * BEV-372：Researcher Loop 驱动器装配点，同上——本 issue 只交付实现与测试，
   * 生产装配（workflowMachine/actors 接线）与 recovery 路由归 BEV-375/376，此处恒为 undefined。
   */
  researcherLoop?: ResearcherLoopService;
  /**
   * BEV-376：v2 终端作答闸门的模型调用注入点，可选——answerActorsV2.ts 缺省时用各自文件的
   * 默认 chatComplete 实现（同 researcherLoop 之于生产装配的取舍：本 issue 不改变
   * appEntry.ts 的生产服务组装，只在 researcherLoop 已装配的测试/未来生产场景下生效）。
   */
  answerV2?: AnswerServiceV2;
}

export const noopAgentEventSink: AgentEventSink = {
  emit: () => undefined,
};

export function phaseOperation(
  task: FrozenTask,
  phase: AgentPhase,
  operationId: string,
  attempt: number,
  now: string,
): PersistedOperation {
  return {
    schemaVersion: task.schemaVersion,
    operationId,
    idempotencyKey: operationId,
    taskId: task.taskId,
    runId: task.runId,
    phase,
    status: 'running',
    attempt,
    updatedAt: now,
  };
}
