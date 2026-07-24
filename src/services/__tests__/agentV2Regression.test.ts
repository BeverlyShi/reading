import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  AgentTaskAlreadyExistsError,
  AgentV2TraceEventSink,
  ProtocolValidationError,
  assertResearchPhaseResult,
  operationId,
  phaseOperation,
  resumeAgentTask,
  startAgentTask,
  type AgentController,
  type AgentWorkflowServices,
  type ProbeDecision,
} from '../agentV2';
import {
  InMemoryAgentRepository,
  answerDraft,
  directDecision,
  finalAnswer,
  frozenTask,
  investigateDecision,
  passedValidation,
} from '../agentV2/testing';
import {
  setTraceCorrelation,
  setTraceObserver,
  sinkExit,
  type TraceRecord,
} from '../aiChatTraceSink';

async function waitForState(controller: AgentController, expected: string): Promise<void> {
  if (controller.getState() === expected) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${expected}`));
    }, 2_000);
    const unsubscribe = controller.subscribe(state => {
      if (state !== expected) return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
  });
}

function createServices(repository: InMemoryAgentRepository): AgentWorkflowServices {
  return {
    repository,
    probe: { probe: vi.fn(async () => directDecision) },
    research: {
      research: vi.fn(async () => {
        throw new Error('not expected');
      }),
    },
    answer: {
      answerDirect: vi.fn(async () => finalAnswer()),
      compose: vi.fn(async () => answerDraft),
      review: vi.fn(async () => passedValidation),
      repair: vi.fn(async () => answerDraft),
      finalize: vi.fn(async () => finalAnswer()),
    },
    eventSink: { emit: vi.fn() },
    now: () => '2026-07-24T00:00:00.000Z',
  };
}

async function completeOperation(
  repository: InMemoryAgentRepository,
  task: ReturnType<typeof frozenTask>,
  phase: 'probe' | 'research',
  id: string,
  result: unknown,
): Promise<void> {
  await repository.claimOperation(
    phaseOperation(task, phase, id, 0, task.createdAt),
    false,
  );
  await repository.completeOperation(id, result, task.createdAt);
}

describe('Agent V2 review regressions', () => {
  it('rejects duplicate start while the original task is active', async () => {
    const repository = new InMemoryAgentRepository();
    const services = createServices(repository);
    let release: ((decision: ProbeDecision) => void) | undefined;
    services.probe.probe = vi.fn(() => new Promise<ProbeDecision>(resolve => {
      release = resolve;
    }));
    const task = frozenTask('duplicate-start');
    const first = await startAgentTask(services, task);
    await waitForState(first, 'probing');
    await vi.waitFor(() => expect(services.probe.probe).toHaveBeenCalledTimes(1));

    await expect(startAgentTask(services, task))
      .rejects.toBeInstanceOf(AgentTaskAlreadyExistsError);

    release?.(directDecision);
    await waitForState(first, 'completed');
    expect(services.probe.probe).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed nested ResearchOutput fields', () => {
    const malformed = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'completed',
      output: {
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        task: {
          resolvedQuestion: 'question',
          resolvedScope: 'not-an-array',
          sourceConstraint: { mode: 'none' },
          answerRequirements: null,
        },
        findings: [],
        evidenceLedger: [],
        coverage: {
          status: 'complete',
          unresolvedQuestionIds: [],
          gaps: 1,
          conflicts: [],
          limitations: [],
        },
      },
    };

    expect(() => assertResearchPhaseResult(malformed))
      .toThrow(ProtocolValidationError);
  });

  it('retains blocked reason and output reference after recovery', async () => {
    const repository = new InMemoryAgentRepository();
    const services = createServices(repository);
    const task = frozenTask('blocked-recovery');
    await repository.saveTask(task);
    await completeOperation(
      repository,
      task,
      'probe',
      operationId(task.taskId, 'probe', 0),
      investigateDecision,
    );
    const researchId = operationId(task.taskId, 'research', 0);
    await completeOperation(repository, task, 'research', researchId, {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'blocked',
      reasonCode: 'source_unavailable',
      message: 'No source',
      retryable: true,
    });

    const controller = await resumeAgentTask(services, task.taskId);
    await waitForState(controller, 'blocked');

    const terminal = await repository.loadTerminalState(task.taskId);
    expect(terminal?.outputRef).toBe(researchId);
    expect(terminal?.blocked).toEqual({
      reasonCode: 'source_unavailable',
      message: 'No source',
      retryable: true,
    });
  });

  it('does not leak V2 correlation into later trace records', async () => {
    const records: TraceRecord[] = [];
    setTraceCorrelation({ runId: 'v1-run', questionId: 'v1-question', agentVersion: 'v1' });
    setTraceObserver(record => records.push(record));
    try {
      new AgentV2TraceEventSink().emit({
        schemaVersion: AGENT_V2_SCHEMA_VERSION,
        type: 'task_started',
        runId: 'v2-run',
        taskId: 'v2-task',
        timestamp: '2026-07-24T00:00:00.000Z',
      });
      await sinkExit('after-v2');

      expect(records[0]).toMatchObject({
        runId: 'v2-run',
        questionId: 'v2-task',
        agentVersion: 'v2',
      });
      expect(records[1]).toMatchObject({
        runId: 'v1-run',
        questionId: 'v1-question',
        agentVersion: 'v1',
      });
    } finally {
      setTraceObserver(null);
      setTraceCorrelation(null);
    }
  });
});
