import type {
  AgentPhase,
  AgentRuntimeEvent,
  AgentTerminalState,
  AnswerDraft,
  AnswerRepairOutput,
  ConversationTurn,
  DecisionResolution,
  FinalAnswer,
  FrozenTask,
  PendingDecision,
  PersistedOperation,
  ProbeContext,
  ProbeDecision,
  ResearchBudgetState,
  ResearchOutput,
  ResearchSessionStatus,
  ResearchSessionV2,
  ResearchSessionV2Init,
  RollingSummary,
  SearchAttemptRecord,
  SearchAttemptStatus,
  SearchCandidateRecord,
  SemanticReviewResult,
  TaskContract,
  TranscriptEntry,
} from './protocol';
import type { ChatOptions, ChatResult, LlmMessage } from '../llm/types';
import type { ResearcherLoopService } from './research/loopDriver';
import type { ReviewV2Input } from './answer/reviewPayloadV2';
import type { RepairV2Input } from './answer/repairServiceV2';
import type { ComposeV2Input } from './answer/composeServiceV2';

export interface PhaseCall {
  operationId: string;
  idempotencyKey: string;
  signal: AbortSignal;
}

// [BEV-362 停用] Probe 改为「接收调用层组装好的终态上下文」，不再让 Service 自查库/读历史/解析焦点。
//   旧 ProbeInput（task + resolution）由 workflow actor 用 buildProbeContext 组装成 ProbeContext 替代。
//   原文已归档至 BEV-362 评论区（BEV-366 清理）。
//
// [BEV-375 停用] ResearchInput / ResearchService / PlannerInput / PlannerService / SupervisorInput
//   随「研究环 v1 固定阶段链下线」一并删除——research actor 现在只走 researcherLoop（BEV-372/376），
//   不再有第二条经 ResearchService 编排 Planner/Supervisor 的路径。原文（含 BEV-363 关于
//   baseContext 回退的说明）见 BEV-363/BEV-375 评论区。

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

export interface DirectAnswerInput extends PhaseCall {
  task: FrozenTask;
  decision: Extract<ProbeDecision, { kind: 'direct' }>;
}

/**
 * BEV-375：compose 阶段的模型生成产物本是 ComposeAnswerInput 的返回值，随 v1 Composer
 * 下线一并移除；ComposeAnswerInput 本身保留——finalize（唯一还在用的渲染步骤）沿用它做
 * 「任务 + 研究产出」的基础入参形状，见下方 FinalizeAnswerInput。
 */
export interface ComposeAnswerInput extends PhaseCall {
  task: FrozenTask;
  researchOutput: ResearchOutput;
}

export interface FinalizeAnswerInput extends ComposeAnswerInput {
  draft: AnswerDraft;
}

export interface ProbeService {
  probe(input: ProbeInput): Promise<ProbeDecision>;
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
  /** BEV-368：研究会话 id，供 withLlmTrace 的 context 全文增量落盘按流去重（无则退化为全量落盘） */
  researchSessionId?: string;
  /**
   * 延迟优化第三轮：调用方（loopDriver.ts）覆盖默认 maxTokens——强制收口轮传更小的值
   * （见 research/researcherCall.ts FORCED_CLOSURE_MAX_TOKENS）。缺省时默认实现走
   * RESEARCHER_CALL_MAX_TOKENS。
   */
  maxTokens?: number;
}

export interface ResearcherCallService {
  call(input: ResearcherCallInput): Promise<ChatResult>;
}

// [BEV-375 停用] PlannerService.plan(input: PlannerInput): Promise<ResearchPlan> 与
//   SupervisorService（BEV-363 停用记录见上一版本）随研究环 v1 固定阶段链一并删除——
//   research actor 只走 researcherLoop，不再有 Planner/Supervisor 编排路径。

/**
 * BEV-375：作答环 v1 固定阶段链（compose/review/repair）下线，AnswerService 收窄为
 * answerDirect（探测判定 direct 时的直答路径）+ finalize（纯代码渲染，非 v1 专属）。
 * v2 终端作答闸门链路（Gate/Review/Repair/Finalize/Fallback）走独立的 AnswerServiceV2
 * + answerActorsV2.ts，不经过本接口。
 */
export interface AnswerService {
  answerDirect(input: DirectAnswerInput): Promise<FinalAnswer>;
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
  /**
   * BEV-360：净室终稿撰写（answer/composeServiceV2.ts）。可选——注入了 answerV2 但未提供
   * compose 的（既有测试桩），validateAnswer 跳过净室成文、直接用研究环草稿过闸（旧行为）；
   * 生产装配（createProductionAnswerV2）恒提供。
   */
  compose?(input: ComposeV2Input, signal: AbortSignal): Promise<AnswerRepairOutput>;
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
  /**
   * BEV-380：取书籍正文语言（bookId 为键），供探测 payload 的可引用资源清单加语言标注。
   * 只回传 books.language 已是可信值（'zh'/'en'）的书；未回填/判不准的书不入结果
   * （调用方据此不加标注，不是显式 null——省一层「有键但值为空」的判空）。
   */
  loadBookLanguages(bookIds: string[]): Promise<Record<string, 'zh' | 'en'>>;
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
    researchSessionId: string,
    actionId: string,
    status: Exclude<SearchAttemptStatus, 'running'>,
    errorCode?: string,
    rawResult?: unknown,
  ): Promise<boolean>;
  attemptById(researchSessionId: string, actionId: string): Promise<SearchAttemptRecord | null>;
  rawResultOf(researchSessionId: string, actionId: string): Promise<unknown | null>;
  seenFingerprints(researchSessionId: string): Promise<Set<string>>;
  seenResultIds(researchSessionId: string): Promise<Set<string>>;
  registerCandidate(
    record: Omit<SearchCandidateRecord, 'aliasOrdinal'>,
  ): Promise<SearchCandidateRecord>;
  candidateByRef(
    researchSessionId: string,
    candidateRef: string,
  ): Promise<SearchCandidateRecord | null>;
  candidateByAlias(
    researchSessionId: string,
    aliasOrdinal: number,
  ): Promise<SearchCandidateRecord | null>;
  candidatesByAction(
    researchSessionId: string,
    actionId: string,
  ): Promise<SearchCandidateRecord[]>;
  deriveBudgetState(researchSessionId: string): Promise<ResearchBudgetState>;
}

/** BEV-370：transcript 逐轮持久化端口，同 ResearchRegistryPort 的取舍——本 issue 不接线 */
export interface ResearchTranscriptPort {
  upsertTranscriptEntry(researchSessionId: string, entry: TranscriptEntry): Promise<void>;
  loadTranscript(researchSessionId: string): Promise<TranscriptEntry[]>;
}

export interface AgentWorkflowServices {
  probe: ProbeService;
  answer: AnswerService;
  repository: AgentRepository;
  eventSink: AgentEventSink;
  now?: () => string;
  researchRegistry?: ResearchRegistryPort;
  researchTranscript?: ResearchTranscriptPort;
  /**
   * BEV-372：Researcher Loop 驱动器装配点。BEV-375 生产翻闸后 investigate 分支唯一的
   * research 编排路径——appEntry.ts 恒装配；可选类型只是为了让测试桩显式声明依赖，
   * workflowActors.ts 的 research actor 在其缺失时抛出明确错误（不再退回 v1 ResearchService，
   * 该服务已随固定阶段链下线）。
   */
  researcherLoop?: ResearcherLoopService;
  /**
   * BEV-376：v2 终端作答闸门的模型调用注入点，可选——answerActorsV2.ts 缺省时用各自文件的
   * 默认 chatComplete 实现（同 researcherLoop 之于生产装配的取舍）。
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
