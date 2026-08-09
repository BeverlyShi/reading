import {
  SUMMARY_SCHEMA_VERSION,
  assertFinalAnswer,
  type AgentTerminalState,
  type FinalAnswer,
  type FrozenTask,
  type PersistedOperation,
  type RollingSummary,
  type SummaryPriorAnswer,
} from '../protocol';
import { clampText } from '../tokens';
import { emptyState } from './patch';
import { SUMMARIZER_VERSION } from './summarizer';
import { taskIdentityKey } from './taskIdentity';

export interface TrustedPriorAnswerStore {
  loadRollingSummary(conversationId: string): Promise<RollingSummary | null>;
  saveRollingSummary(summary: RollingSummary): Promise<void>;
}

function verifiedFinal(
  task: FrozenTask,
  terminal: AgentTerminalState,
  operation: PersistedOperation,
): FinalAnswer | null {
  const final = operation.result;
  try {
    assertFinalAnswer(final);
  } catch {
    return null;
  }
  const valid = terminal.kind === 'completed'
    && terminal.taskId === task.taskId
    && terminal.runId === task.runId
    && terminal.outputRef === operation.operationId
    && operation.operationId === `${task.taskId}:finalize:${operation.attempt}`
    && operation.taskId === task.taskId
    && operation.runId === task.runId
    && operation.phase === 'answer'
    && operation.status === 'completed'
    && final.coverage === 'complete'
    && final.evidenceIds.length > 0
    && final.evidence?.length === final.evidenceIds.length
    && final.evidence.every((evidence, index) => evidence.id === final.evidenceIds[index]);
  return valid ? final : null;
}

/**
 * Trusted producer: caller must invoke only after the assistant message has landed successfully.
 * Model summary patches cannot call this path and their sanitizer drops all trust fields.
 */
export async function recordTrustedPriorAnswer(input: {
  store: TrustedPriorAnswerStore;
  task: FrozenTask;
  terminal: AgentTerminalState;
  operation: PersistedOperation;
  assistantMessageId: string;
}): Promise<boolean> {
  const identity = taskIdentityKey(input.task.contract);
  const final = verifiedFinal(input.task, input.terminal, input.operation);
  if (!identity || !final) return false;
  const conversationId = input.task.request.conversationId;
  const previous = await input.store.loadRollingSummary(conversationId);
  const trusted: SummaryPriorAnswer = {
    messageRef: input.assistantMessageId,
    summary: clampText(final.body, 256).text,
    evidenceIds: [...final.evidenceIds],
    limitations: [],
    provenance: 'assistant_message',
    validation: 'validated',
    taskIdentityKey: identity,
    sourceTaskId: input.task.taskId,
    outputRef: input.operation.operationId,
  };
  const state = structuredClone(previous?.state ?? emptyState());
  const index = state.priorAnswers.findIndex(answer => answer.sourceTaskId === input.task.taskId);
  if (index >= 0) state.priorAnswers[index] = trusted;
  else state.priorAnswers.push(trusted);
  await input.store.saveRollingSummary(previous
    ? { ...previous, version: previous.version + 1, state }
    : {
        conversationId,
        version: 1,
        schemaVersion: SUMMARY_SCHEMA_VERSION,
        summarizerVersion: SUMMARIZER_VERSION,
        status: 'current',
        coveredThroughMessageId: '',
        sourceHash: '',
        state,
      });
  return true;
}
