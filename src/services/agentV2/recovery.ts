import {
  ProtocolValidationError,
  assertAnswerDraft,
  assertAnswerRepairOutput,
  assertAnswerValidation,
  assertFinalAnswer,
  assertPendingDecision,
  assertProbeDecision,
  assertResearchPhaseResult,
  assertResearcherLoopOutcome,
  assertSemanticReviewResult,
  type AgentBlocked,
  type AgentTerminalKind,
  type PendingDecision,
  type ResearcherLoopOutcome,
} from './protocol';
import { operationId } from './operation';
import type { AgentRepository } from './services';
import { assertAnswerGateOutcome } from './answer/answerGate';
import { blockingChecksV2 } from './answer/issueSeverity';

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
  // BEV-376：v2 终端作答闸门链路——只有 research operation result 落的是
  // ResearcherLoopOutcome 形状（services.researcherLoop 装配过的任务）才可能恢复到这几个状态；
  // v1 旧数据（ResearchPhaseResult 形状）走上面五个 v1 状态，两条链路互斥、不会同时命中。
  | 'validating_answer'
  | 'reviewing_answer'
  | 'repairing_answer'
  | 'finalizing_answer'
  | 'summarizing_evidence_v2'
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
  /** BEV-376：v2 链路——见 workflowActorShared.ts WorkflowActorInput 同名字段注释 */
  reviewBlockingCodes?: string[];
}

const KNOWN_BLOCKED_REASON_CODES: ReadonlyArray<AgentBlocked['reasonCode']> = [
  'source_unavailable',
  'tool_unavailable',
  'budget_exhausted',
  'required_material_missing',
  'research_failed',
];

/**
 * v2 ResearcherLoopOutcome.blocked.reasonCode 是自由 string（loopDriver.ts 里既有
 * LoopGuard 的自定义 reasonCode，也有 'invalid_researcher_output' 这类实现细节码），
 * 而 AgentBlocked.reasonCode 是封闭五元 union——UI/日志只读 message，不读 reasonCode
 * 做分支（见 traceAdapter.ts），故落不进已知五元就归一到 'research_failed'，不新增字面量。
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
  // BEV-376：research operation 落的结果可能是 v2 ResearcherLoopOutcome（services.researcherLoop
  // 装配过）或 v1 ResearchPhaseResult（旧数据/未装配）——先试 v2 assert，形状不对
  // （典型判据：v2 恒有 researchSessionId，v1 从来没有）再退回 v1 assert，两链并存。
  try {
    assertResearcherLoopOutcome(research);
    return recoverAfterResearchV2(repository, taskId, probeAttempt, research);
  } catch (error) {
    if (!(error instanceof ProtocolValidationError)) throw error;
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
    // [BEV-364 停用] 原 failing 分支已归档至 BEV-364 评论区（BEV-366 清理）。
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

// ── BEV-376：v2 终端作答闸门链路回溯 ─────────────────────────────────────────
//
// 断点顺序照 workflowMachine.ts 的实际路由镜像：
// research(answer_submitted) → answer_gate(repairCount) →
//   [needs_review/(low_risk 但强制 targeted)] → answer_review(repairCount) →
//   [blocking 且未修过] → answer_repair(probeAttempt) → 回到 answer_gate(1) →
//   … → finalize(probeAttempt) / fallback(probeAttempt) → completing。
// 每一步都先查该 operation 是否已完成，未完成就直接把 state 定在对应的进行中状态，
// 不重复调用模型（回放只读 operations 表，不触达 execute()）。

async function recoverAfterResearchV2(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  outcome: ResearcherLoopOutcome,
): Promise<WorkflowRecoveryPlan> {
  if (outcome.kind === 'cancelled') {
    return { state: 'cancelled', probeAttempt, repairCount: 0 };
  }
  if (outcome.kind === 'blocked') {
    return {
      state: 'blocking',
      probeAttempt,
      repairCount: 0,
      outputRef: operationId(taskId, 'research', probeAttempt),
      blocked: {
        reasonCode: normalizeBlockedReasonCode(outcome.reasonCode),
        message: outcome.message,
        retryable: outcome.retryable,
      },
    };
  }
  return recoverAnswerV2(repository, taskId, probeAttempt, 0, undefined);
}

async function recoverAnswerV2(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  repairCount: number,
  reviewBlockingCodes: string[] | undefined,
): Promise<WorkflowRecoveryPlan> {
  const gateId = operationId(taskId, 'answer_gate', repairCount);
  const gate = await completedResult(repository, gateId);
  if (gate === undefined) {
    return { state: 'validating_answer', probeAttempt, repairCount, reviewBlockingCodes };
  }
  assertAnswerGateOutcome(gate);

  if (gate.verdict === 'no_evidence_blocked') {
    return {
      state: 'blocking',
      probeAttempt,
      repairCount,
      blocked: { reasonCode: 'required_material_missing', message: gate.message, retryable: false },
    };
  }
  if (gate.verdict === 'fallback') {
    return recoverFallbackV2(repository, taskId, probeAttempt, repairCount);
  }
  if (gate.verdict === 'mechanical_fail') {
    return recoverRepairV2(repository, taskId, probeAttempt, reviewBlockingCodes);
  }
  // low_risk / needs_review：修复后（repairCount ≥ 1）若此前存在语义 blocking，
  // 强制 targeted re-review，Risk Gate 的代码信号不作数（同 workflowMachine.ts validating_answer 的路由）
  const forceTargetedReview = repairCount >= 1 && !!reviewBlockingCodes && reviewBlockingCodes.length > 0;
  if (!forceTargetedReview && gate.verdict === 'low_risk') {
    return recoverFinalV2(repository, taskId, probeAttempt, repairCount);
  }
  return recoverReviewV2(repository, taskId, probeAttempt, repairCount, reviewBlockingCodes);
}

async function recoverReviewV2(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  repairCount: number,
  reviewBlockingCodes: string[] | undefined,
): Promise<WorkflowRecoveryPlan> {
  const reviewId = operationId(taskId, 'answer_review', repairCount);
  const review = await completedResult(repository, reviewId);
  if (review === undefined) {
    return { state: 'reviewing_answer', probeAttempt, repairCount, reviewBlockingCodes };
  }
  assertSemanticReviewResult(review);
  const blocking = blockingChecksV2(review.checks);
  if (blocking.length === 0) {
    return recoverFinalV2(repository, taskId, probeAttempt, repairCount);
  }
  if (repairCount < 1) {
    return recoverRepairV2(repository, taskId, probeAttempt, blocking.map(check => check.code));
  }
  // blocking 撑过唯一一次 repair（含 targeted re-review 仍不过）→ 确定性证据摘要兜底
  return recoverFallbackV2(repository, taskId, probeAttempt, repairCount);
}

async function recoverRepairV2(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  reviewBlockingCodes: string[] | undefined,
): Promise<WorkflowRecoveryPlan> {
  const repairId = operationId(taskId, 'answer_repair', probeAttempt);
  const repaired = await completedResult(repository, repairId);
  if (repaired === undefined) {
    return { state: 'repairing_answer', probeAttempt, repairCount: 0, reviewBlockingCodes };
  }
  assertAnswerRepairOutput(repaired);
  return recoverAnswerV2(repository, taskId, probeAttempt, 1, reviewBlockingCodes);
}

async function recoverFinalV2(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  repairCount: number,
): Promise<WorkflowRecoveryPlan> {
  const finalId = operationId(taskId, 'finalize', probeAttempt);
  const final = await completedResult(repository, finalId);
  if (final === undefined) {
    return { state: 'finalizing_answer', probeAttempt, repairCount };
  }
  assertFinalAnswer(final);
  return { state: 'completing', probeAttempt, repairCount, coverage: final.coverage, outputRef: finalId };
}

async function recoverFallbackV2(
  repository: AgentRepository,
  taskId: string,
  probeAttempt: number,
  repairCount: number,
): Promise<WorkflowRecoveryPlan> {
  const fallbackId = operationId(taskId, 'fallback', probeAttempt);
  const fallback = await completedResult(repository, fallbackId);
  if (fallback === undefined) {
    return { state: 'summarizing_evidence_v2', probeAttempt, repairCount };
  }
  assertFinalAnswer(fallback);
  return { state: 'completing', probeAttempt, repairCount, coverage: fallback.coverage, outputRef: fallbackId };
}
