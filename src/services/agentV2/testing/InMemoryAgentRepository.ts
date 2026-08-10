import type {
  AgentTerminalState,
  ConversationTurn,
  DecisionResolution,
  FrozenTask,
  PendingDecision,
  PersistedOperation,
  RollingSummary,
  TaskContract,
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

  async updateTaskContract(taskId: string, contract: TaskContract): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Agent task not found: ${taskId}`);
    this.tasks.set(taskId, { ...task, contract });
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

  // BEV-362：内存版默认无会话记忆——可注入 turns/summary 供 Context Builder 测试。
  private readonly turnsByConversation = new Map<string, ConversationTurn[]>();
  private readonly summaryByConversation = new Map<string, RollingSummary>();

  seedRecentTurns(conversationId: string, turns: ConversationTurn[]): void {
    this.turnsByConversation.set(conversationId, turns);
  }

  seedRollingSummary(summary: RollingSummary): void {
    this.summaryByConversation.set(summary.conversationId, summary);
  }

  async loadRecentTurns(conversationId: string, limit = 20): Promise<ConversationTurn[]> {
    const turns = this.turnsByConversation.get(conversationId) ?? [];
    return turns.slice(-limit);
  }

  async loadRollingSummary(conversationId: string): Promise<RollingSummary | null> {
    return this.summaryByConversation.get(conversationId) ?? null;
  }

  // BEV-361：召回按 message id 跨会话取片段，故在全部已 seed 的轮次里查找
  async loadTurnsByIds(ids: string[]): Promise<ConversationTurn[]> {
    const all = new Map<string, ConversationTurn>();
    for (const turns of this.turnsByConversation.values()) {
      turns.forEach(turn => all.set(turn.messageId, turn));
    }
    return ids.map(id => all.get(id)).filter((t): t is ConversationTurn => t !== undefined);
  }

  async loadTurnsByIdsForConversation(
    conversationId: string,
    ids: string[],
  ): Promise<ConversationTurn[]> {
    const turns = this.turnsByConversation.get(conversationId) ?? [];
    const byId = new Map(turns.map(turn => [turn.messageId, turn]));
    return ids.map(id => byId.get(id)).filter((turn): turn is ConversationTurn => turn !== undefined);
  }

  // BEV-380：书籍正文语言，测试注入
  private readonly languageByBook = new Map<string, 'zh' | 'en'>();

  seedBookLanguage(bookId: string, language: 'zh' | 'en'): void {
    this.languageByBook.set(bookId, language);
  }

  async loadBookLanguages(bookIds: string[]): Promise<Record<string, 'zh' | 'en'>> {
    const result: Record<string, 'zh' | 'en'> = {};
    for (const id of bookIds) {
      const lang = this.languageByBook.get(id);
      if (lang) result[id] = lang;
    }
    return result;
  }

  /** P2-7：appResume.ts 测试用——未落终态的任务，按 createdAt 升序，与 SqlAgentRepository 同款语义 */
  async listUnfinishedTasks(opts?: { createdAfter?: string }): Promise<FrozenTask[]> {
    const cutoffMs = opts?.createdAfter ? Date.parse(opts.createdAfter) : undefined;
    return [...this.tasks.values()]
      .filter(task => !this.terminals.has(task.taskId))
      .filter(task => cutoffMs === undefined || Date.parse(task.createdAt) >= cutoffMs)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }
}
