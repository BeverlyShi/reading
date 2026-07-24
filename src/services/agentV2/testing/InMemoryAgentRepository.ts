import type {
  AgentTerminalState,
  DecisionResolution,
  FrozenTask,
  PendingDecision,
  PersistedOperation,
} from '../protocol';
import type {
  AgentRepository,
  OperationClaim,
  ResolveDecisionResult,
} from '../services';

export class InMemoryAgentRepository implements AgentRepository {
  private readonly tasks = new Map<string, FrozenTask>();
  private readonly operations = new Map<string, PersistedOperation>();
  private readonly decisions = new Map<string, PendingDecision>();
  private readonly latestDecisionByTask = new Map<string, string>();
  private readonly terminals = new Map<string, AgentTerminalState>();

  async loadTask(taskId: string): Promise<FrozenTask | null> {
    return this.tasks.get(taskId) ?? null;
  }

  async saveTask(task: FrozenTask): Promise<void> {
    this.tasks.set(task.taskId, task);
  }

  async loadOperation(operationId: string): Promise<PersistedOperation | null> {
    return this.operations.get(operationId) ?? null;
  }

  async claimOperation(
    operation: PersistedOperation,
    recover: boolean,
  ): Promise<OperationClaim> {
    const current = this.operations.get(operation.operationId);
    if (current?.status === 'completed') {
      return { status: 'completed', result: current.result };
    }
    if (current?.status === 'running' && !recover) {
      return { status: 'running' };
    }
    this.operations.set(operation.operationId, operation);
    return { status: 'claimed' };
  }

  async completeOperation(
    operationId: string,
    result: unknown,
    completedAt: string,
  ): Promise<void> {
    const operation = this.operations.get(operationId);
    if (!operation) throw new Error(`Operation not claimed: ${operationId}`);
    this.operations.set(operationId, {
      ...operation,
      status: 'completed',
      result,
      updatedAt: completedAt,
    });
  }

  async loadPendingDecision(taskId: string): Promise<PendingDecision | null> {
    const id = this.latestDecisionByTask.get(taskId);
    return id ? this.decisions.get(id) ?? null : null;
  }

  async savePendingDecision(decision: PendingDecision): Promise<void> {
    const existing = this.decisions.get(decision.id);
    if (!existing) this.decisions.set(decision.id, decision);
    this.latestDecisionByTask.set(decision.taskId, decision.id);
  }

  async resolvePendingDecision(
    decisionId: string,
    resolution: DecisionResolution,
    idempotencyKey: string,
    resolvedAt: string,
  ): Promise<ResolveDecisionResult> {
    const decision = this.decisions.get(decisionId);
    if (!decision) throw new Error(`Pending decision not found: ${decisionId}`);
    if (decision.resolvedAt) return { applied: false, decision };
    const resolved = {
      ...decision,
      resolution,
      resolutionIdempotencyKey: idempotencyKey,
      resolvedAt,
    };
    this.decisions.set(decisionId, resolved);
    return { applied: true, decision: resolved };
  }

  async loadTerminalState(taskId: string): Promise<AgentTerminalState | null> {
    return this.terminals.get(taskId) ?? null;
  }

  async saveTerminalState(terminal: AgentTerminalState): Promise<void> {
    if (!this.terminals.has(terminal.taskId)) {
      this.terminals.set(terminal.taskId, terminal);
    }
  }
}
