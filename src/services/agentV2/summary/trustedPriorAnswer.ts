import {
  SUMMARY_SCHEMA_VERSION,
  assertFinalAnswer,
  type AgentTerminalState,
  type FinalAnswer,
  type FrozenTask,
  type MemoryScope,
  type PersistedOperation,
  type RollingSummary,
  type SummaryPriorAnswer,
} from '../protocol';
import { clampText } from '../tokens';
import { saveRollingSummaryWithRetry, type RollingSummaryCasStore } from './casSave';
import { emptyState } from './patch';
import { SUMMARIZER_VERSION } from './summarizer';
import { taskIdentityKey } from './taskIdentity';

export type TrustedPriorAnswerStore = RollingSummaryCasStore;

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
    && operation.operationId === `${task.taskId}:agent:${operation.attempt}`
    && operation.taskId === task.taskId
    && operation.runId === task.runId
    && operation.phase === 'research'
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
  /**
   * 本轮**已冻结**的范围（§4.2），由调用方从提问消息上读回来原样传入，绝不在这里重新解析。
   * 这条 priorAnswer 走的是可信写入通道、不经模型摘要合并，也就绕开了 applySummaryPatch 的
   * 盖章器——不在这里继承，它就永远没有 scope，每轮跨主题注入（缺省仍是全局桶：宁可啰嗦）。
   */
  scope?: MemoryScope;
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
    ...(input.scope ? { scope: input.scope } : {}),
  };
  // 冲突重放必须基于重新读到的最新一版重做「找到/替换本 task 的 priorAnswer」——拿旧
  // 快照重写等于把中间那次摘要维护整行抹掉，正是 CAS 要挡的事。
  const withTrusted = (latest: RollingSummary | null): RollingSummary => {
    const state = structuredClone(latest?.state ?? emptyState());
    const index = state.priorAnswers.findIndex(answer => answer.sourceTaskId === input.task.taskId);
    if (index >= 0) state.priorAnswers[index] = trusted;
    else state.priorAnswers.push(trusted);
    return latest
      ? { ...latest, version: latest.version + 1, state }
      : {
          conversationId,
          version: 1,
          schemaVersion: SUMMARY_SCHEMA_VERSION,
          summarizerVersion: SUMMARIZER_VERSION,
          status: 'current',
          coveredThroughMessageId: '',
          sourceHash: '',
          state,
        };
  };
  // 重试耗尽按「没记下」收口（返回 false）：可信答案记不下只是这一轮不能复用，
  // 调用方本就把 false 当作降级为不复用处理，绝不能把交付流程炸掉。
  const outcome = await saveRollingSummaryWithRetry({
    store: input.store,
    conversationId,
    base: previous,
    replay: withTrusted,
  });
  return outcome === 'saved';
}
