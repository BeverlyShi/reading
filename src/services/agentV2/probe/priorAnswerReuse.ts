import {
  assertFinalAnswer,
  isValidatedPriorAnswer,
  type FinalAnswer,
  type FrozenTask,
  type ProbeDecision,
  type TaskContract,
} from '../protocol';
import type { AgentRepository } from '../services';
import { isSummaryUsable } from '../context/probeContext';
import { taskIdentityKey } from '../summary/taskIdentity';

type InvestigateDecision = Extract<ProbeDecision, { kind: 'investigate' }>;
export type PriorAnswerReuse = NonNullable<InvestigateDecision['reusedPriorAnswer']>;

/**
 * 复用链二次验真失败的可识别信号（方案 §3.9）：answering_direct 据此降级回 researching
 * 重新研究，而不是把任务硬失败——旧答案没了不等于这道题答不出来。
 * 只有「probe 判 investigate 且带 reusedPriorAnswer」的路径会抛它，direct 决策的失败不受影响。
 */
export class PriorAnswerReuseInvalidError extends Error {
  constructor(public readonly taskIdentityKey: string) {
    super(`Validated prior answer source chain is no longer valid: ${taskIdentityKey}`);
    this.name = 'PriorAnswerReuseInvalidError';
  }
}

/** name 兜底：错误穿过 xstate/Promise 传递后仍可识别，不依赖 instanceof 的模块实例同一性 */
export function isPriorAnswerReuseInvalid(error: unknown): boolean {
  return error instanceof PriorAnswerReuseInvalidError
    || (error instanceof Error && error.name === 'PriorAnswerReuseInvalidError');
}

/**
 * 阶段 0 最保守政策（方案 §3.9）：web 答案有时效性，一次验真过的旧答案不足以证明它今天仍成立，
 * 故 web_required 一律不复用。TTL / freshness 校验留待后续，不在首版引入第二套判活规则。
 *
 * findPriorAnswerReuse 在 probe actor 的 execute 内运行，先于 assertProbeDecision 校验——
 * 这里拿到的可能是缺字段的模型原始输出，必须容忍畸形结构，否则 TypeError 会把本该判成
 * invalid_phase_output 的畸形决策吞成通用 phase_failed。
 */
function forbidsReuse(contract: TaskContract): boolean {
  return contract.sourceConstraint?.mode === 'web_required';
}

export function contractForInvestigate(
  base: TaskContract,
  decision: InvestigateDecision,
): TaskContract {
  return {
    ...base,
    resolvedQuestion: decision.resolvedQuestion,
    resolvedScope: decision.resolvedScope,
    sourceConstraint: decision.sourceConstraint,
    evidenceGoal: decision.evidenceGoal ?? 'relevance',
    answerRequirements: decision.answerRequirements ?? base.answerRequirements,
  };
}

function verifiedMaterializedFinal(value: unknown): FinalAnswer | null {
  try {
    assertFinalAnswer(value);
  } catch {
    return null;
  }
  if (value.coverage !== 'complete' || value.evidenceIds.length === 0) return null;
  if (value.evidence?.length !== value.evidenceIds.length) return null;
  return value.evidence.every((evidence, index) => evidence.id === value.evidenceIds[index])
    ? value
    : null;
}

/** Re-validates summary → task → terminal/finalize operation → landed assistant message. */
export async function loadReusableFinalAnswer(
  repository: AgentRepository,
  currentTask: FrozenTask,
  reuse: PriorAnswerReuse,
): Promise<FinalAnswer | null> {
  // 纵深防御：阶段 0 之前落库的 summary 里可能已存有 web_required 的复用记录，恢复/重放路径
  // 会绕过 findPriorAnswerReuse 直接调本函数，故这里也要拒。
  if (forbidsReuse(currentTask.contract)) return null;
  const identity = taskIdentityKey(currentTask.contract);
  if (!identity || identity !== reuse.taskIdentityKey || !repository.loadTurnsByIdsForConversation) {
    return null;
  }
  const summary = await repository.loadRollingSummary(currentTask.request.conversationId);
  if (!isSummaryUsable(summary)) return null;
  const trusted = summary.state.priorAnswers.find(answer =>
    isValidatedPriorAnswer(answer)
    && answer.taskIdentityKey === identity
    && answer.sourceTaskId === reuse.sourceTaskId
    && answer.messageRef === reuse.messageRef
    && answer.outputRef === reuse.outputRef);
  if (!trusted) return null;

  const [sourceTask, operation, sourceTerminal, messages] = await Promise.all([
    repository.loadTask(reuse.sourceTaskId),
    repository.loadOperation(reuse.outputRef),
    repository.loadTerminalState(reuse.sourceTaskId),
    repository.loadTurnsByIdsForConversation(currentTask.request.conversationId, [reuse.messageRef]),
  ]);
  if (!sourceTask || sourceTask.request.conversationId !== currentTask.request.conversationId) return null;
  if (taskIdentityKey(sourceTask.contract) !== identity) return null;
  if (!operation || operation.status !== 'completed' || operation.taskId !== sourceTask.taskId) return null;
  if (operation.runId !== sourceTask.runId) return null;
  if (operation.operationId !== `${sourceTask.taskId}:finalize:${operation.attempt}`) return null;
  if (operation.phase !== 'answer' || sourceTerminal?.kind !== 'completed') return null;
  if (sourceTerminal.outputRef !== operation.operationId || sourceTerminal.runId !== sourceTask.runId) return null;
  const final = verifiedMaterializedFinal(operation.result);
  const message = messages[0];
  if (!final || message?.messageId !== reuse.messageRef || message.role !== 'assistant') return null;
  return message.content === final.body ? final : null;
}

export async function findPriorAnswerReuse(
  repository: AgentRepository,
  task: FrozenTask,
  decision: InvestigateDecision,
): Promise<PriorAnswerReuse | null> {
  const contract = contractForInvestigate(task.contract, decision);
  if (forbidsReuse(contract)) return null;
  const identity = taskIdentityKey(contract);
  if (!identity) return null;
  const summary = await repository.loadRollingSummary(task.request.conversationId);
  if (!isSummaryUsable(summary)) return null;
  const candidates = summary.state.priorAnswers.filter(answer =>
    isValidatedPriorAnswer(answer)
    && answer.taskIdentityKey === identity
    && answer.sourceTaskId
    && answer.outputRef);
  const currentTask = { ...task, contract };
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const answer = candidates[index];
    const reuse: PriorAnswerReuse = {
      taskIdentityKey: identity,
      sourceTaskId: answer.sourceTaskId!,
      messageRef: answer.messageRef,
      outputRef: answer.outputRef!,
    };
    if (await loadReusableFinalAnswer(repository, currentTask, reuse)) return reuse;
  }
  return null;
}
