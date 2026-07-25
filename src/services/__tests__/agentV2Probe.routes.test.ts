/**
 * agentV2Probe.routes.test.ts — 真实 ProbeService 跑通四条路由与两个闭环（BEV-361 §8）
 *
 * probe 用真实实现（createProbeService），只把 LLM 调用换成桩；其余阶段仍用假实现。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  startAgentTask,
  resumeAgentTask,
  MAX_PROBE_ATTEMPTS,
  bookRef,
  type AgentController,
  type AgentWorkflowServices,
  type FrozenTask,
} from '../agentV2';
import { createProbeService } from '../agentV2/probe';
import {
  InMemoryAgentRepository,
  answerDraft,
  completedResearch,
  finalAnswer,
  frozenTask,
  passedValidation,
} from '../agentV2/testing';
import type { ChatResult } from '../llm/types';

const BOOK = bookRef('b-1');

function taskWithFocus(taskId: string, userMessage = '作者为什么反对经验主义？'): FrozenTask {
  const task = frozenTask(taskId);
  task.request.userMessage = userMessage;
  task.request.focus = {
    currentBook: { ref: BOOK, label: '《活着》' },
    // 本轮点名资源：clarify 的第二个候选必须来自上下文，否则会被 ref 真值校验剔掉
    mentionedResources: [{ ref: bookRef('b-2'), label: '《反脆弱》' }],
  };
  return task;
}

function reply(payload: unknown): ChatResult {
  return { content: JSON.stringify(payload), finishReason: 'stop' };
}

const CLARIFY = {
  kind: 'clarify',
  resolvedQuestion: null,
  clarificationQuestion: '你说的是哪一本？',
  sourceConstraint: { mode: 'none' },
  resolvedScope: {
    status: 'ambiguous',
    candidates: [
      { type: 'current_book', ref: BOOK, label: '《活着》' },
      { type: 'named_book', ref: bookRef('b-2'), label: '《反脆弱》' },
    ],
  },
};

const RESTRICTED = {
  kind: 'restricted',
  resolvedQuestion: '《活着》的作者为什么反对经验主义？',
  reason: 'evidence_required_but_retrieval_forbidden',
  sourceConstraint: { mode: 'no_retrieval' },
  resolvedScope: { status: 'none' },
};

function services(completions: ChatResult[]) {
  const repository = new InMemoryAgentRepository();
  repository.seedRecentTurns('conversation-1', []);
  const complete = vi.fn(async () => completions.shift() ?? reply(RESTRICTED));
  const value: AgentWorkflowServices = {
    repository,
    probe: createProbeService({ complete }),
    research: { research: vi.fn(async () => completedResearch()) },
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
  return { value, repository, complete, emit: value.eventSink.emit as ReturnType<typeof vi.fn> };
}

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

describe('真实探测环 · 四条路由', () => {
  it('investigate：把解析结果冻结进任务契约（用户选择后不得再靠模型猜原任务）', async () => {
    const setup = services([reply({
      kind: 'investigate',
      resolvedQuestion: '《活着》的作者为什么反对经验主义？',
      sourceConstraint: { mode: 'book_only' },
      resolvedScope: {
        status: 'resolved', confidence: 'high',
        targets: [{ type: 'current_book', ref: BOOK, label: '《活着》' }],
      },
    })]);
    const controller = await startAgentTask(setup.value, taskWithFocus('investigate'));

    await waitForState(controller, 'completed');

    const task = await setup.repository.loadTask('investigate');
    expect(task?.contract.resolvedQuestion).toBe('《活着》的作者为什么反对经验主义？');
    expect(task?.contract.sourceConstraint).toEqual({ mode: 'book_only' });
    expect(task?.contract.resolvedScope).toEqual({
      status: 'resolved', confidence: 'high',
      targets: [{ type: 'current_book', ref: BOOK, label: '《活着》' }],
    });
  });

  it('clarify：候选带真实 ref 落进决策卡，选择后重探进入研究', async () => {
    const setup = services([
      reply(CLARIFY),
      reply({
        kind: 'investigate',
        resolvedQuestion: '《活着》的作者为什么反对经验主义？',
        sourceConstraint: { mode: 'none' },
        resolvedScope: {
          status: 'resolved', confidence: 'high',
          targets: [{ type: 'current_book', ref: BOOK, label: '《活着》' }],
        },
      }),
    ]);
    const controller = await startAgentTask(setup.value, taskWithFocus('clarify'));
    await waitForState(controller, 'awaiting_clarification');

    const pending = await setup.repository.loadPendingDecision('clarify');
    expect(pending?.options.map(o => o.id)).toEqual([BOOK, bookRef('b-2')]);

    controller.resolveDecision({ optionId: BOOK }, 'key-1');
    await waitForState(controller, 'completed');
    expect(setup.complete).toHaveBeenCalledTimes(2);
  });

  it('模型编造的 ref 被剔除并外发 probe_ref_rejected', async () => {
    const setup = services([reply({
      kind: 'investigate',
      resolvedQuestion: 'q',
      sourceConstraint: { mode: 'none' },
      resolvedScope: {
        status: 'resolved', confidence: 'high',
        targets: [{ type: 'named_book', ref: bookRef('made-up'), label: '编的' }],
      },
    })]);
    const controller = await startAgentTask(setup.value, taskWithFocus('bad-ref'));

    await waitForState(controller, 'completed');

    expect(setup.emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'probe_ref_rejected',
      ref: bookRef('made-up'),
      reason: 'unknown_ref',
    }));
  });
});

describe('真实探测环 · restricted 闭环（BEV-361 §5.1）', () => {
  it('保持不检索 → direct + evidence_boundary，不回到 restricted 死循环', async () => {
    // 第二次仍吐 restricted：条件没变，模型本来就会这么答；正确性由前置钉死保证
    const setup = services([reply(RESTRICTED), reply(RESTRICTED)]);
    const controller = await startAgentTask(setup.value, taskWithFocus('keep'));
    await waitForState(controller, 'awaiting_restricted');

    controller.resolveDecision({ optionId: 'keep_restricted' }, 'key-1');
    await waitForState(controller, 'completed');

    const task = await setup.repository.loadTask('keep');
    expect(task?.contract.sourceConstraint).toEqual({ mode: 'no_retrieval' });
    const decision = (await setup.repository.loadOperation('keep:probe:1'))?.result as {
      kind: string; basis: string;
    };
    expect(decision.kind).toBe('direct');
    expect(decision.basis).toBe('evidence_boundary');
  });

  it('允许本次检索 → investigate，且授权不写回全局约束', async () => {
    const setup = services([
      reply(RESTRICTED),
      // 模型无视授权继续吐 restricted，代码强制改判
      reply(RESTRICTED),
    ]);
    const controller = await startAgentTask(setup.value, taskWithFocus('allow'));
    await waitForState(controller, 'awaiting_restricted');

    controller.resolveDecision({ optionId: 'allow_once' }, 'key-1');
    await waitForState(controller, 'completed');

    const decision = (await setup.repository.loadOperation('allow:probe:1'))?.result as {
      kind: string; sourceConstraint: { mode: string };
    };
    expect(decision.kind).toBe('investigate');
    expect(decision.sourceConstraint).toEqual({ mode: 'none' });
  });
});

describe('真实探测环 · 重试上限（BEV-361 §5.2）', () => {
  it('连续澄清到上限后落 blocked，不无声转圈', async () => {
    const setup = services(Array.from({ length: MAX_PROBE_ATTEMPTS }, () => reply(CLARIFY)));
    const controller = await startAgentTask(setup.value, taskWithFocus('loop'));

    for (let attempt = 1; attempt < MAX_PROBE_ATTEMPTS; attempt++) {
      await waitForState(controller, 'awaiting_clarification');
      controller.resolveDecision({ optionId: BOOK }, `key-${attempt}`);
    }
    await waitForState(controller, 'blocked');

    const terminal = await setup.repository.loadTerminalState('loop');
    expect(terminal?.blocked?.reasonCode).toBe('required_material_missing');
  });
});

describe('真实探测环 · 恢复重放', () => {
  it('已完成的探测结果直接复用，不重跑模型也不重跑归一', async () => {
    const setup = services([reply({
      kind: 'investigate',
      resolvedQuestion: 'q',
      sourceConstraint: { mode: 'none' },
      resolvedScope: { status: 'none' },
    })]);
    const first = await startAgentTask(setup.value, taskWithFocus('replay'));
    await waitForState(first, 'completed');
    expect(setup.complete).toHaveBeenCalledTimes(1);

    const resumed = await resumeAgentTask(setup.value, 'replay');
    await waitForState(resumed, 'completed');
    // 重放读的是 agent_operations.result，只过 assertProbeDecision（纯外形）——
    // 这正是「ref 真值校验必须在落库前完成」的原因
    expect(setup.complete).toHaveBeenCalledTimes(1);
  });
});
