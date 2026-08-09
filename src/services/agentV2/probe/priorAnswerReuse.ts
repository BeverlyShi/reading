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
