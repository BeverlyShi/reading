import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  startAgentTask,
  type AgentController,
  type AgentWorkflowServices,
  type ProbeDecision,
  type ResearchPhaseResult,
} from '../agentV2';
import {
  InMemoryAgentRepository,
  answerDraft,
  completedResearch,
  directDecision,
  failedValidation,
  finalAnswer,
  frozenTask,
  investigateDecision,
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

function services(
  overrides: {
    probe?: () => Promise<ProbeDecision>;
    research?: AgentWorkflowServices['research']['research'];
    review?: AgentWorkflowServices['answer']['review'];
  } = {},
) {
  const repository = new InMemoryAgentRepository();
  const probe = vi.fn(overrides.probe ?? (async () => directDecision));
  const research = vi.fn(overrides.research ?? (async () => completedResearch()));
  const answerDirect = vi.fn(async () => finalAnswer());
  const compose = vi.fn(async () => answerDraft);
  const review = vi.fn(overrides.review ?? (async () => passedValidation));
  const repair = vi.fn(async () => answerDraft);
  const finalize = vi.fn(async input => finalAnswer(input.researchOutput.coverage.status));
  const eventSink = { emit: vi.fn() };
  const value: AgentWorkflowServices = {
    repository,
    probe: { probe },
    research: { research },
    answer: { answerDirect, compose, review, repair, finalize },
    eventSink,
    now: () => '2026-07-24T00:00:00.000Z',
  };
  return {
    value,
    repository,
    mocks: { probe, research, answerDirect, compose, review, repair, finalize, emit: eventSink.emit },
  };
}

describe('Agent V2 workflow routes', () => {
  it('completes the direct route without entering research', async () => {
    const setup = services();
    const controller = await startAgentTask(setup.value, frozenTask('direct'));

    await waitForState(controller, 'completed');

    expect(setup.mocks.probe).toHaveBeenCalledTimes(1);
    expect(setup.mocks.answerDirect).toHaveBeenCalledTimes(1);
    expect(setup.mocks.research).not.toHaveBeenCalled();
    expect((await setup.repository.loadTerminalState('direct'))?.kind).toBe('completed');
  });

  it('delivers partial after an investigate route with partial coverage', async () => {
    const setup = services({
      probe: async () => investigateDecision,
      research: async () => completedResearch('partial'),
    });
    const controller = await startAgentTask(setup.value, frozenTask('partial'));

    await waitForState(controller, 'partial');

    expect(setup.mocks.compose).toHaveBeenCalledTimes(1);
    expect(setup.mocks.review).toHaveBeenCalledTimes(1);
    expect(setup.mocks.finalize).toHaveBeenCalledTimes(1);
    expect((await setup.repository.loadTerminalState('partial'))?.kind).toBe('partial');
  });

  it('persists restricted before entering the waiting state', async () => {
    const restricted: ProbeDecision = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'restricted',
      resolvedQuestion: 'question',
      resolvedScope: { status: 'none' },
      sourceConstraint: { mode: 'no_retrieval' },
      reason: 'evidence_required_but_retrieval_forbidden',
    };
    const setup = services({ probe: async () => restricted });
    const controller = await startAgentTask(setup.value, frozenTask('restricted'));

    await waitForState(controller, 'awaiting_restricted');

    const pending = await setup.repository.loadPendingDecision('restricted');
    expect(pending?.kind).toBe('restricted');
    expect(pending?.options.map(option => option.id)).toEqual([
      'keep_restricted',
      'allow_once',
    ]);
    controller.stop();
  });

  it('records blocked research as a terminal state', async () => {
    const blocked: ResearchPhaseResult = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      kind: 'blocked',
      reasonCode: 'source_unavailable',
      message: 'source unavailable',
      retryable: true,
    };
    const setup = services({
      probe: async () => investigateDecision,
      research: async () => blocked,
    });
    const controller = await startAgentTask(setup.value, frozenTask('blocked'));

    await waitForState(controller, 'blocked');

    expect(setup.mocks.compose).not.toHaveBeenCalled();
  });

  it('rejects an invalid phase output before the next phase', async () => {
    const setup = services({
      probe: async () => ({ kind: 'investigate' }) as unknown as ProbeDecision,
    });
    const controller = await startAgentTask(setup.value, frozenTask('invalid'));

    await waitForState(controller, 'failed');

    expect(setup.mocks.research).not.toHaveBeenCalled();
    expect((await setup.repository.loadTerminalState('invalid'))?.failure?.code)
      .toBe('invalid_phase_output');
  });

  it('cancels an invoked phase and aborts its signal', async () => {
    let aborted = false;
    const setup = services({
      probe: async () => investigateDecision,
      research: input => new Promise((_, reject) => {
        input.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
      }),
    });
    const controller = await startAgentTask(setup.value, frozenTask('cancel'));
    await waitForState(controller, 'researching');
    await vi.waitFor(() => expect(setup.mocks.research).toHaveBeenCalledTimes(1));

    controller.cancel();
    await waitForState(controller, 'cancelled');
    await vi.waitFor(() => expect(aborted).toBe(true));

    expect((await setup.repository.loadTerminalState('cancel'))?.kind).toBe('cancelled');
  });

  it('allows one repair and fails after the second rejected review', async () => {
    const review = vi.fn()
      .mockResolvedValueOnce(failedValidation)
      .mockResolvedValueOnce(failedValidation);
    const setup = services({
      probe: async () => investigateDecision,
      review,
    });
    const controller = await startAgentTask(setup.value, frozenTask('repair-limit'));

    await waitForState(controller, 'failed');

    expect(setup.mocks.repair).toHaveBeenCalledTimes(1);
    expect(setup.mocks.review).toHaveBeenCalledTimes(2);
    expect((await setup.repository.loadTerminalState('repair-limit'))?.failure?.code)
      .toBe('validation_failed');
  });
});
