import { describe, expect, it, vi } from 'vitest';
import {
  AGENT_V2_SCHEMA_VERSION,
  startAgentTask,
  type AgentController,
  type AgentWorkflowServices,
  type ProbeDecision,
  type ResearcherLoopOutcome,
} from '../agentV2';
import type { ResearcherLoopService } from '../agentV2/research/loopDriver';
import {
  InMemoryAgentRepository,
  directDecision,
  finalAnswer,
  frozenTask,
  investigateDecision,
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

// BEV-375：investigate 分支唯一走 researcherLoop（v1 ResearchService/compose/review/repair
// 已随固定阶段链下线）。本文件只覆盖不依赖终端作答闸门（v2 Gate/Review，需要真实 registryStore
// DB，见 agentV2/__tests__/answerPipelineV2.test.ts）的路由：direct/restricted/无效探测输出/
// 取消。"投递 partial 答案" 与 "review 两次不过后 repair" 这类完整作答链场景已被更贴近实现的
// agentV2/__tests__/{answerPipelineV2,crashMatrix,evalScenarios}.test.ts 覆盖，不在此重复。
function services(
  overrides: {
    probe?: () => Promise<ProbeDecision>;
    research?: ResearcherLoopService['run'];
  } = {},
) {
  const repository = new InMemoryAgentRepository();
  const probe = vi.fn(overrides.probe ?? (async () => directDecision));
  const research = vi.fn(overrides.research ?? (async () => {
    throw new Error('not expected');
  }) as ResearcherLoopService['run']);
  const answerDirect = vi.fn(async () => finalAnswer());
  const finalize = vi.fn(async () => finalAnswer());
  const eventSink = { emit: vi.fn() };
  const researcherLoop: ResearcherLoopService = {
    run: research,
    resume: research as unknown as ResearcherLoopService['resume'],
    cancel: async () => {},
    findSession: async () => null,
  };
  const value: AgentWorkflowServices = {
    repository,
    probe: { probe },
    answer: { answerDirect, finalize },
    eventSink,
    now: () => '2026-07-24T00:00:00.000Z',
    researcherLoop,
  };
  return {
    value,
    repository,
    mocks: { probe, research, answerDirect, finalize, emit: eventSink.emit },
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
    const blocked: ResearcherLoopOutcome = {
      kind: 'blocked',
      reasonCode: 'source_unavailable',
      message: 'source unavailable',
      retryable: true,
      researchSessionId: 'session-blocked',
    };
    const setup = services({
      probe: async () => investigateDecision,
      research: async () => blocked,
    });
    const controller = await startAgentTask(setup.value, frozenTask('blocked'));

    await waitForState(controller, 'blocked');

    expect(setup.mocks.answerDirect).not.toHaveBeenCalled();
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
});
