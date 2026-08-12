import {
  AGENT_V2_SCHEMA_VERSION,
  type FinalAnswer,
  type FrozenTask,
} from '../protocol';

export function frozenTask(taskId = 'task-1'): FrozenTask {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    taskId,
    runId: `run-${taskId}`,
    createdAt: '2026-07-24T00:00:00.000Z',
    request: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      requestId: `request-${taskId}`,
      conversationId: 'conversation-1',
      userMessage: 'test question',
      runId: `run-${taskId}`,
      createdAt: '2026-07-24T00:00:00.000Z',
    },
    contract: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      resolvedQuestion: null,
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'none' },
      answerRequirements: [],
      evidenceGoal: 'relevance',
    },
  };
}

export function finalAnswer(coverage: 'complete' | 'partial' = 'complete'): FinalAnswer {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: 'final',
    evidenceIds: [],
    coverage,
  };
}
