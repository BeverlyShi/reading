import type {
  AgentPhase,
  AgentRuntimeEvent,
  AgentTerminalState,
  AnswerDraft,
  AnswerValidation,
  DecisionResolution,
  FinalAnswer,
  FrozenTask,
  PendingDecision,
  PersistedOperation,
  ProbeDecision,
  ResearchOutput,
  ResearchPhaseResult,
} from './protocol';

export interface PhaseCall {
  operationId: string;
  idempotencyKey: string;
  signal: AbortSignal;
}

export interface ProbeInput extends PhaseCall {
  task: FrozenTask;
  resolution?: DecisionResolution;
}

export interface ResearchInput extends PhaseCall {
  task: FrozenTask;
  decision: Extract<ProbeDecision, { kind: 'investigate' }>;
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

export interface AnswerService {
  answerDirect(input: DirectAnswerInput): Promise<FinalAnswer>;
  compose(input: ComposeAnswerInput): Promise<AnswerDraft>;
  review(input: ReviewAnswerInput): Promise<AnswerValidation>;
  repair(input: RepairAnswerInput): Promise<AnswerDraft>;
  finalize(input: FinalizeAnswerInput): Promise<FinalAnswer>;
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
}

export interface AgentEventSink {
  emit(event: AgentRuntimeEvent): void | Promise<void>;
}

export interface AgentWorkflowServices {
  probe: ProbeService;
  research: ResearchService;
  answer: AnswerService;
  repository: AgentRepository;
  eventSink: AgentEventSink;
  now?: () => string;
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
