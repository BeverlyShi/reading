import {
  AGENT_V2_SCHEMA_VERSION,
  type AnswerDraft,
  type AnswerValidation,
  type FinalAnswer,
  type FrozenTask,
  type ProbeDecision,
  type ResearchOutput,
  type ResearchPhaseResult,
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
    },
  };
}

export const directDecision: ProbeDecision = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  kind: 'direct',
  resolvedQuestion: 'test question',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
  basis: 'conversation',
};

export const investigateDecision: ProbeDecision = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  kind: 'investigate',
  resolvedQuestion: 'test question',
  resolvedScope: { status: 'none' },
  sourceConstraint: { mode: 'none' },
};

export const researchOutput: ResearchOutput = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  task: {
    resolvedQuestion: 'test question',
    resolvedScope: [],
    sourceConstraint: { mode: 'none' },
    answerRequirements: [],
  },
  findings: [],
  evidenceLedger: [],
  coverage: {
    status: 'complete',
    unresolvedQuestionIds: [],
    gaps: [],
    conflicts: [],
    limitations: [],
  },
};

export function completedResearch(
  coverage: 'complete' | 'partial' = 'complete',
): ResearchPhaseResult {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'completed',
    output: {
      ...researchOutput,
      coverage: { ...researchOutput.coverage, status: coverage },
    },
  };
}

export const answerDraft: AnswerDraft = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  body: 'draft',
};

export const passedValidation: AnswerValidation = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  passed: true,
  issues: [],
};

export const failedValidation: AnswerValidation = {
  schemaVersion: AGENT_V2_SCHEMA_VERSION,
  passed: false,
  issues: [{ code: 'unsupported_claim', message: 'unsupported' }],
};

export function finalAnswer(coverage: 'complete' | 'partial' = 'complete'): FinalAnswer {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: 'final',
    evidenceIds: [],
    coverage,
  };
}
