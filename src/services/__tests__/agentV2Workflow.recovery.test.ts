import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  operationId,
  resumeAgentTask,
  startAgentTask,
  type AgentController,
  type AgentWorkflowServices,
  type ProbeDecision,
} from '../agentV2';
import {
  InMemoryAgentRepository,
  answerDraft,
  completedResearch,
  directDecision,
  finalAnswer,
  frozenTask,
  passedValidation,
} from '../agentV2/testing';

async function waitForState(
  controller: AgentController,
  expected: ReturnType<AgentController['getState']>,
): Promise<void> {
  if (controller.getState() === expected) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${expected}; current=${controller.getState()}`));
    }, 2_000);
    const unsubscribe = controller.subscribe(state => {
      if (state !== expected) return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
  });
}

function workflow(repository = new InMemoryAgentRepository()) {
  const clarify: ProbeDecision = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'clarify',
    resolvedQuestion: null,
    resolvedScope: {
      status: 'ambiguous',
      candidates: [
        { type: 'prior_turn', ref: 'turn-1', label: 'first' },
        { type: 'prior_turn', ref: 'turn-2', label: 'second' },
      ],
    },
    sourceConstraint: { mode: 'none' },
    clarificationQuestion: 'Which one?',
  };
  // [BEV-362 停用] ProbeService 改收 ProbeContext：resolution 现表达为 context.task.pendingDecision
  // const probe = vi.fn(async input => input.resolution ? directDecision : clarify);
  const probe = vi.fn(async input => input.context.task.pendingDecision ? directDecision : clarify);
  const answerDirect = vi.fn(async () => finalAnswer());
  const services: AgentWorkflowServices = {
    repository,
    probe: { probe },
    research: { research: vi.fn(async () => completedResearch()) },
    answer: {
      answerDirect,
      compose: vi.fn(async () => answerDraft),
      review: vi.fn(async () => passedValidation),
      repair: vi.fn(async () => answerDraft),
      finalize: vi.fn(async () => finalAnswer()),
    },
    eventSink: { emit: vi.fn() },
    now: () => '2026-07-24T00:00:00.000Z',
  };
  return { services, probe, answerDirect };
}

describe('Agent V2 recovery and idempotency', () => {
  it('restores PendingDecision and ignores a replayed resolution', async () => {
    const setup = workflow();
    const first = await startAgentTask(setup.services, frozenTask('clarify'));
    await waitForState(first, 'awaiting_clarification');
    first.stop();

    const resumed = await resumeAgentTask(setup.services, 'clarify');
    await waitForState(resumed, 'awaiting_clarification');
    resumed.resolveDecision({ optionId: 'turn-1' }, 'decision-click-1');
    resumed.resolveDecision({ optionId: 'turn-1' }, 'decision-click-1');
    await waitForState(resumed, 'completed');

    expect(setup.probe).toHaveBeenCalledTimes(2);
    expect(setup.answerDirect).toHaveBeenCalledTimes(1);
    const pending = await setup.services.repository.loadPendingDecision('clarify');
    expect(pending?.resolutionIdempotencyKey).toBe('decision-click-1');
  });

  it('does not repeat completed side effects after app restart', async () => {
    const setup = workflow();
    const controller = await startAgentTask(setup.services, frozenTask('completed'));
    await waitForState(controller, 'awaiting_clarification');
    controller.resolveDecision({ optionId: 'turn-1' }, 'decision-click-2');
    await waitForState(controller, 'completed');

    const probeCalls = setup.probe.mock.calls.length;
    const answerCalls = setup.answerDirect.mock.calls.length;
    const resumed = await resumeAgentTask(setup.services, 'completed');

    expect(resumed.getState()).toBe('completed');
    expect(setup.probe).toHaveBeenCalledTimes(probeCalls);
    expect(setup.answerDirect).toHaveBeenCalledTimes(answerCalls);
  });

  it('reclaims an interrupted running operation during recovery', async () => {
    const repository = new InMemoryAgentRepository();
    const task = frozenTask('running');
    await repository.saveTask(task);
    const id = operationId(task.taskId, 'probe', 0);
    await repository.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: id,
      idempotencyKey: id,
      taskId: task.taskId,
      runId: task.runId,
      phase: 'probe',
      status: 'running',
      attempt: 0,
      updatedAt: task.createdAt,
    }, false);
    const setup = workflow(repository);
    setup.services.probe.probe = vi.fn(async () => directDecision);

    const resumed = await resumeAgentTask(setup.services, task.taskId);
    await waitForState(resumed, 'completed');

    expect(setup.services.probe.probe).toHaveBeenCalledTimes(1);
    expect((await repository.loadOperation(id))?.status).toBe('completed');
  });

  it('ignores decision events outside a waiting state', async () => {
    const repository = new InMemoryAgentRepository();
    const setup = workflow(repository);
    setup.services.probe.probe = vi.fn(async () => directDecision);
    const controller = await startAgentTask(setup.services, frozenTask('illegal-event'));
    await waitForState(controller, 'completed');

    controller.resolveDecision({ optionId: 'turn-1' }, 'out-of-state');

    expect(controller.getState()).toBe('completed');
    expect(await repository.loadPendingDecision('illegal-event')).toBeNull();
  });
});
