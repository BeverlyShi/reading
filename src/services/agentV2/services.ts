import type {
  AgentPhase,
  AgentRuntimeEvent,
  AgentTerminalState,
  FrozenTask,
  PersistedOperation,
  RollingSummary,
} from './protocol';
import type { AgentRunEvent, AgentRunResult } from './agent/agentDriver';
import type { FrozenTaskPacket } from './agent/contextAssembly';

export interface PhaseCall {
  operationId: string;
  idempotencyKey: string;
  signal: AbortSignal;
}

/**
 * agent 循环驱动器的装配面。执行核（agent/agentDriver.ts）本身零 IO，
 * 「工具执行器 + 流式模型调用 + trace」这棵依赖树由生产装配（appEntryV2Assembly.ts）拼好，
 * actor 只交冻结任务包与回调。
 */
export interface AgentDriverInput {
  packet: FrozenTaskPacket;
  /** Lab 对照用的软偏好「优先书内」，只影响 prompt 措辞，不删工具 */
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

export interface AgentRepository {
  loadTask(taskId: string): Promise<FrozenTask | null>;
  saveTask(task: FrozenTask): Promise<void>;
  loadOperation(operationId: string): Promise<PersistedOperation | null>;
  claimOperation(operation: PersistedOperation, recover: boolean): Promise<OperationClaim>;
  completeOperation(operationId: string, result: unknown, completedAt: string): Promise<void>;
  loadTerminalState(taskId: string): Promise<AgentTerminalState | null>;
  saveTerminalState(terminal: AgentTerminalState): Promise<void>;
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null>;
}

export interface AgentEventSink {
  emit(event: AgentRuntimeEvent): void | Promise<void>;
}

export interface AgentWorkflowServices {
  repository: AgentRepository;
  eventSink: AgentEventSink;
  now?: () => string;
  /** 所有任务唯一的模型执行路径。 */
  agentDriver: AgentDriverService;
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
