/**
 * persistence/sqlAgentRepository.ts — AgentRepository 的 SQLite 实现（BEV-362）
 *
 * 生产用仓库，委托各 store 完成 IO。与 InMemoryAgentRepository（测试用）实现同一契约，
 * 二者须通过 recovery.ts / workflow 的同款用例（平价测试见 __tests__）。
 */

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
import type { AgentRepository, OperationClaim, ResolveDecisionResult } from '../services';
import * as taskStore from './taskStore';
import * as operationStore from './operationStore';
import * as decisionStore from './decisionStore';
import * as terminalStore from './terminalStore';
import * as conversationStore from './conversationStore';
import * as summaryStore from './summaryStore';

export class SqlAgentRepository implements AgentRepository {
  loadTask(taskId: string): Promise<FrozenTask | null> {
    return taskStore.loadTask(taskId);
  }
  saveTask(task: FrozenTask): Promise<void> {
    return taskStore.saveTask(task);
  }
  updateTaskContract(taskId: string, contract: TaskContract): Promise<void> {
    return taskStore.updateTaskContract(taskId, contract);
  }
  loadOperation(operationId: string): Promise<PersistedOperation | null> {
    return operationStore.loadOperation(operationId);
  }
  claimOperation(operation: PersistedOperation, recover: boolean): Promise<OperationClaim> {
    return operationStore.claimOperation(operation, recover);
  }
  completeOperation(operationId: string, result: unknown, completedAt: string): Promise<void> {
    return operationStore.completeOperation(operationId, result, completedAt);
  }
  loadPendingDecision(taskId: string): Promise<PendingDecision | null> {
    return decisionStore.loadPendingDecision(taskId);
  }
  savePendingDecision(decision: PendingDecision): Promise<void> {
    return decisionStore.savePendingDecision(decision);
  }
  resolvePendingDecision(
    decisionId: string,
    resolution: DecisionResolution,
    idempotencyKey: string,
    resolvedAt: string,
  ): Promise<ResolveDecisionResult> {
    return decisionStore.resolvePendingDecision(decisionId, resolution, idempotencyKey, resolvedAt);
  }
  loadTerminalState(taskId: string): Promise<AgentTerminalState | null> {
    return terminalStore.loadTerminalState(taskId);
  }
  saveTerminalState(terminal: AgentTerminalState): Promise<void> {
    return terminalStore.saveTerminalState(terminal);
  }
  loadRecentTurns(conversationId: string, limit?: number): Promise<ConversationTurn[]> {
    return conversationStore.loadRecentTurns(conversationId, limit);
  }
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null> {
    return summaryStore.loadRollingSummary(conversationId);
  }
  loadTurnsByIds(ids: string[]): Promise<ConversationTurn[]> {
    return conversationStore.loadTurnsByIds(ids);
  }
  /**
   * P2-7：应用启动断点恢复编排（appResume.ts）专用查询——不进 AgentRepository 协议接口
   * （恢复编排是应用层关注，不是状态机/actor 的依赖，见 appResume.ts 头注释）。
   */
  listUnfinishedTasks(opts?: { createdAfter?: string }): Promise<FrozenTask[]> {
    return taskStore.listUnfinishedTasks(opts);
  }
}
