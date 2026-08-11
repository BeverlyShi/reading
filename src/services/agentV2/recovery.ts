import {
  assertFinalAnswer,
  assertPendingDecision,
  assertProbeDecision,
  type AgentBlocked,
  type AgentTerminalKind,
  type PendingDecision,
} from './protocol';
import { operationId } from './operation';
import type { AgentRepository } from './services';

export type RecoverableWorkflowState =
  | 'probing'
  | 'persisting_decision'
  | 'awaiting_clarification'
  | 'awaiting_restricted'
  // 硬切阶段 4：investigate 分支的中间态只剩这一个。旧链的 researching / validating_answer /
  // repairing_answer / finalizing_answer / summarizing_evidence_v2 五个字面量随 Gate/Compose
  // 管线一并删除——agent 循环没有跨模型环节的中间断点，要么 operation 已完成（直接
  // completing），要么整轮重跑。
  | 'agent_running'
  | 'answering_direct'
  | 'completing'
  | 'blocking'
  | 'failing'
  | AgentTerminalKind;

export interface WorkflowRecoveryPlan {
  state: RecoverableWorkflowState;
  probeAttempt: number;
  coverage?: 'complete' | 'partial';
  pendingDecisionId?: string;
  sourceOperationId?: string;
  outputRef?: string;
  blocked?: AgentBlocked;
}

const KNOWN_BLOCKED_REASON_CODES: ReadonlyArray<AgentBlocked['reasonCode']> = [
  'source_unavailable',
  'tool_unavailable',
  'budget_exhausted',
  'required_material_missing',
  'research_failed',
];

/**
 * agent 驱动器给出的 reasonCode 是自由 string，而 AgentBlocked.reasonCode 是封闭五元
 * union——UI/日志只读 message，不读 reasonCode 做分支（见 traceAdapter.ts），故落不进
 * 已知五元就归一到 'research_failed'，不新增字面量。
 */
export function normalizeBlockedReasonCode(code: string): AgentBlocked['reasonCode'] {
  return (KNOWN_BLOCKED_REASON_CODES as readonly string[]).includes(code)
    ? (code as AgentBlocked['reasonCode'])
    : 'research_failed';
}

async function completedResult(
  repository: AgentRepository,
  id: string,
): Promise<unknown | undefined> {
  const operation = await repository.loadOperation(id);
  return operation?.status === 'completed' ? operation.result : undefined;
}

function pendingPlan(pending: PendingDecision): WorkflowRecoveryPlan {
  return {
    state: pending.kind === 'clarify' ? 'awaiting_clarification' : 'awaiting_restricted',
    probeAttempt: pending.nextProbeAttempt - 1,
    pendingDecisionId: pending.id,
    sourceOperationId: pending.sourceOperationId,
  };
}

export async function deriveRecoveryPlan(
  repository: AgentRepository,
  taskId: string,
): Promise<WorkflowRecoveryPlan> {
  const terminal = await repository.loadTerminalState(taskId);
  if (terminal) {
    return {
      state: terminal.kind,
      probeAttempt: 0,
      outputRef: terminal.outputRef,
    };
  }

  const pending = await repository.loadPendingDecision(taskId);
  if (pending) {
    assertPendingDecision(pending);
    if (!pending.resolvedAt) return pendingPlan(pending);
  }
  const probeAttempt = pending?.resolvedAt ? pending.nextProbeAttempt : 0;
  return recoverAfterProbe(repository, taskId, probeAttempt);
}

async function recoverAfterProbe(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
): Promise<WorkflowRecoveryPlan> {
  const probeId = operationId(taskId, 'probe', probeAttempt);
  const probeResult = await completedResult(repository, probeId);
  if (probeResult === undefined) {
    return { state: 'probing', probeAttempt };
  }
  assertProbeDecision(probeResult);
  if (probeResult.kind === 'clarify' || probeResult.kind === 'restricted') {
    return {
      state: 'persisting_decision',
      probeAttempt,
      sourceOperationId: probeId,
    };
  }
  if (probeResult.kind === 'direct') {
    const directId = operationId(taskId, 'direct', probeAttempt);
    const final = await completedResult(repository, directId);
    if (final === undefined) {
      return { state: 'answering_direct', probeAttempt };
    }
    assertFinalAnswer(final);
    return {
      state: 'completing',
      probeAttempt,
      coverage: final.coverage,
      outputRef: directId,
    };
  }
  return recoverAfterResearch(repository, taskId, probeAttempt);
}

/**
 * 硬切阶段 4：investigate 分支的整条恢复链塌缩成一次查询——agent operation 要么已完成
 * （回放它的 FinalAnswer 直投 completing），要么没有（整轮重跑）。中间没有第二个模型环节，
 * 因此也没有「Gate 过了但 finalize 没落」这类需要逐步回溯的断点。
 *
 * 重跑代价是刻意接受的：agent 循环崩在半路时，已登记的候选证据仍在登记簿里（alias 由库
 * 分配、幂等），重跑只是重新走一遍模型循环，不会产生重复 Evidence。
 */
async function recoverAfterResearch(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
): Promise<WorkflowRecoveryPlan> {
  const agentId = operationId(taskId, 'agent', probeAttempt);
  const result = await completedResult(repository, agentId);
  if (result === undefined) {
    return { state: 'agent_running', probeAttempt };
  }
  assertFinalAnswer(result);
  return {
    state: 'completing',
    probeAttempt,
    coverage: result.coverage,
    outputRef: agentId,
  };
}
