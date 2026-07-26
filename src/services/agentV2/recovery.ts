import {
  assertAnswerDraft,
  assertAnswerValidation,
  assertFinalAnswer,
  assertPendingDecision,
  assertProbeDecision,
  assertResearchPhaseResult,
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
  | 'researching'
  | 'answering_direct'
  | 'answering'
  | 'reviewing'
  | 'repairing'
  | 'finalizing'
  | 'summarizing_evidence'
  | 'completing'
  | 'blocking'
  | 'failing'
  | AgentTerminalKind;

export interface WorkflowRecoveryPlan {
  state: RecoverableWorkflowState;
  probeAttempt: number;
  repairCount: number;
  coverage?: 'complete' | 'partial';
  pendingDecisionId?: string;
  sourceOperationId?: string;
  outputRef?: string;
  blocked?: AgentBlocked;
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
    repairCount: 0,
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
      repairCount: 0,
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
    return { state: 'probing', probeAttempt, repairCount: 0 };
  }
  assertProbeDecision(probeResult);
  if (probeResult.kind === 'clarify' || probeResult.kind === 'restricted') {
    return {
      state: 'persisting_decision',
      probeAttempt,
      repairCount: 0,
      sourceOperationId: probeId,
    };
  }
  if (probeResult.kind === 'direct') {
    const directId = operationId(taskId, 'direct', probeAttempt);
    const final = await completedResult(repository, directId);
    if (final === undefined) {
      return { state: 'answering_direct', probeAttempt, repairCount: 0 };
    }
    assertFinalAnswer(final);
    return {
      state: 'completing',
      probeAttempt,
      repairCount: 0,
      coverage: final.coverage,
      outputRef: directId,
    };
  }
  return recoverAfterResearch(repository, taskId, probeAttempt);
}

async function recoverAfterResearch(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
): Promise<WorkflowRecoveryPlan> {
  const researchId = operationId(taskId, 'research', probeAttempt);
  const research = await completedResult(repository, researchId);
  if (research === undefined) {
    return { state: 'researching', probeAttempt, repairCount: 0 };
  }
  assertResearchPhaseResult(research);
  if (research.kind === 'blocked') {
    return {
      state: 'blocking',
      probeAttempt,
      repairCount: 0,
      outputRef: researchId,
      blocked: {
        reasonCode: research.reasonCode,
        message: research.message,
        retryable: research.retryable,
      },
    };
  }
  if (research.kind === 'needs_clarification') {
    return {
      state: 'persisting_decision',
      probeAttempt,
      repairCount: 0,
      sourceOperationId: researchId,
    };
  }
  return recoverAnswer(repository, taskId, probeAttempt, research.output.coverage.status);
}

async function recoverAnswer(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  coverage: 'complete' | 'partial',
): Promise<WorkflowRecoveryPlan> {
  const composeId = operationId(taskId, 'compose', probeAttempt);
  const draft = await completedResult(repository, composeId);
  if (draft === undefined) {
    return { state: 'answering', probeAttempt, repairCount: 0, coverage };
  }
  assertAnswerDraft(draft);

  const firstReviewId = operationId(taskId, 'review', probeAttempt * 2);
  const firstReview = await completedResult(repository, firstReviewId);
  if (firstReview === undefined) {
    return { state: 'reviewing', probeAttempt, repairCount: 0, coverage };
  }
  assertAnswerValidation(firstReview);
  if (firstReview.passed) {
    return recoverFinal(repository, taskId, probeAttempt, 0, coverage);
  }

  const repairId = operationId(taskId, 'repair', probeAttempt);
  const repaired = await completedResult(repository, repairId);
  if (repaired === undefined) {
    return { state: 'repairing', probeAttempt, repairCount: 0, coverage };
  }
  assertAnswerDraft(repaired);
  const secondReviewId = operationId(taskId, 'review', probeAttempt * 2 + 1);
  const secondReview = await completedResult(repository, secondReviewId);
  if (secondReview === undefined) {
    return { state: 'reviewing', probeAttempt, repairCount: 1, coverage };
  }
  assertAnswerValidation(secondReview);
  if (!secondReview.passed) {
    // BEV-364 决策三：第二次 review 仍未通过不再直接判失败，转确定性证据摘要兜底。
    // [BEV-364 停用] 原分支：
    // return { state: 'failing', probeAttempt, repairCount: 1, coverage };
    return recoverFallback(repository, taskId, probeAttempt, coverage);
  }
  return recoverFinal(repository, taskId, probeAttempt, 1, coverage);
}

async function recoverFallback(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  coverage: 'complete' | 'partial',
): Promise<WorkflowRecoveryPlan> {
  const fallbackId = operationId(taskId, 'fallback', probeAttempt);
  const fallback = await completedResult(repository, fallbackId);
  if (fallback === undefined) {
    return { state: 'summarizing_evidence', probeAttempt, repairCount: 1, coverage };
  }
  assertFinalAnswer(fallback);
  return {
    state: 'completing',
    probeAttempt,
    repairCount: 1,
    coverage: fallback.coverage,
    outputRef: fallbackId,
  };
}

async function recoverFinal(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  repairCount: number,
  coverage: 'complete' | 'partial',
): Promise<WorkflowRecoveryPlan> {
  const finalId = operationId(taskId, 'finalize', probeAttempt);
  const final = await completedResult(repository, finalId);
  if (final === undefined) {
    return { state: 'finalizing', probeAttempt, repairCount, coverage };
  }
  assertFinalAnswer(final);
  return {
    state: 'completing',
    probeAttempt,
    repairCount,
    coverage: final.coverage,
    outputRef: finalId,
  };
}
