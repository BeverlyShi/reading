import type {
  AgentPhase,
  AgentRuntimeEvent,
  AgentTerminalState,
  ConversationTurn,
  DecisionResolution,
  FinalAnswer,
  FrozenTask,
  PendingDecision,
  PersistedOperation,
  ProbeContext,
  ProbeDecision,
  RollingSummary,
  TaskContract,
} from './protocol';
import type { AgentRunEvent, AgentRunResult } from './agent/agentDriver';
import type { FrozenTaskPacket } from './agent/contextAssembly';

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
}

export interface DirectAnswerInput extends PhaseCall {
  task: FrozenTask;
  decision: Extract<ProbeDecision, { kind: 'direct' }>;
}

export interface ProbeService {
  probe(input: ProbeInput): Promise<ProbeDecision>;
}

// [阶段 6 删除] ResearcherCallInput / ResearcherCallService（BEV-372 的旧 Researcher 模型调用
//   端口）随旧决策面一并删除——研究环由 Evidence Decision Policy + Runtime 直驱，不再有
//   「把整轮交给模型自己决定」的调用面（见 research/loopDriver.ts 头注释）。

// [BEV-375 停用] PlannerService.plan(input: PlannerInput): Promise<ResearchPlan> 与
//   SupervisorService（BEV-363 停用记录见上一版本）随研究环 v1 固定阶段链一并删除——
//   research actor 只走 researcherLoop，不再有 Planner/Supervisor 编排路径。

/**
 * 硬切阶段 4：作答环只剩 answerDirect（探测判定 direct 时的直答路径）。investigate 分支
 * 的研究 + 成文合并进 agent 循环一次完成，不再有独立的 compose/repair/finalize 调用面
 * （finalize 现在是 agentAnswerActor 内的纯代码渲染，见 answer/renderAnswerV2.ts）。
 */
export interface AnswerService {
  answerDirect(input: DirectAnswerInput): Promise<FinalAnswer>;
}

/**
 * 硬切阶段 4：agent 循环驱动器的装配面。执行核（agent/agentDriver.ts）本身零 IO，
 * 「工具执行器 + 流式模型调用 + trace」这棵依赖树由生产装配（appEntryV2Assembly.ts）拼好，
 * actor 只交冻结任务包与回调——同 ProbeService 之于 probe actor 的取舍。
 */
export interface AgentDriverInput {
  packet: FrozenTaskPacket;
  /** Probe 推断的软偏好「优先书内」，只影响 prompt 措辞，不删工具 */
  softBookPreference: boolean;
  onEvent: (event: AgentRunEvent) => void;
  /** 答案文本增量（已过缓冲探测），供接线层翻成 answer_stream 事件 */
  onAnswerDelta: (text: string) => void;
  /** 工具真正执行之前的回调，供接线层发 research_tool_started（驱动器只在执行后发结果事件） */
  onToolStarted: (tool: string, argsJson: string) => void;
  signal: AbortSignal;
}

export interface AgentDriverService {
  run(input: AgentDriverInput): Promise<AgentRunResult>;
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
  /** exact-answer reuse 的同会话落地验真；旧/自定义仓库缺实现时安全降级为不复用。 */
  loadTurnsByIdsForConversation?(
    conversationId: string,
    ids: string[],
  ): Promise<ConversationTurn[]>;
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

export interface AgentWorkflowServices {
  probe: ProbeService;
  answer: AnswerService;
  repository: AgentRepository;
  eventSink: AgentEventSink;
  now?: () => string;
  /**
   * 硬切阶段 4：investigate 分支唯一的编排路径——appEntry.ts 恒装配；可选类型只是为了让
   * 测试桩显式声明依赖，agentAnswerActor.ts 在其缺失时抛出明确错误。
   */
  agentDriver?: AgentDriverService;
  /**
   * 探测轮旁路（probe/probeBypass.ts PROBE_BYPASS）：true 时 probe actor 不装载探测上下文、
   * 不调 probeService，直接合成 investigate 决策。只由生产装配打开，测试桩缺省不开——
   * 探测轮的路由/澄清/恢复用例仍要在真实 probe 路径上跑。
   */
  probeBypass?: boolean;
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
