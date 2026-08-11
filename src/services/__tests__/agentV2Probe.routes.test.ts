/**
 * agentV2Probe.routes.test.ts — 真实 ProbeService 跑通四条路由与两个闭环（BEV-361 §8，BEV-369 改路由工具协议）
 *
 * probe 用真实实现（createProbeService），只把 LLM 调用换成桩（返回 toolCalls）；其余阶段仍用假实现。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../db';

// agent_running 分支要建研究会话（agent/agentSession.ts），走真实登记簿——
// 手法同 agentV2/__tests__/crashMatrix.test.ts：agentDb() 换 node:sqlite 后端跑真实迁移。
const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../agentV2/persistence/agentDb', async (orig) => {
  const actual = await orig<typeof import('../agentV2/persistence/agentDb')>();
  return {
    ...actual,
    agentDb: async () => holder.db,
    requireAgentDb: async (operation: string) => {
      if (!holder.db) throw new actual.AgentPersistenceUnavailableError(operation);
      return holder.db;
    },
  };
});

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
import { conversationStore } from '../agentV2/persistence';
import type { AgentDriverService } from '../agentV2/services';
import {
  InMemoryAgentRepository,
  finalAnswer,
  frozenTask,
} from '../agentV2/testing';
import type { ChatResult, LlmToolCall } from '../llm/types';

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
}

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  await conversationStore.createConversation({ id: 'conversation-1', scopeKind: 'book', scopeId: 'b-1' });
});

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

function toolCall(name: string, args: Record<string, unknown>, id = `call-${name}`): LlmToolCall {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function reply(...calls: LlmToolCall[]): ChatResult {
  return { content: '', finishReason: 'tool_calls', toolCalls: calls };
}

const CLARIFY = toolCall('request_clarification', {
  question: '你说的是哪一本？',
  candidateRefs: [BOOK, bookRef('b-2')],
});

const RESTRICTED = toolCall('report_restricted', {});

const INITIAL_ASSESSMENT = {
  answerDimensions: [{
    id: 'core',
    label: '回答问题所需的核心证据',
    necessity: 'required',
    status: 'missing',
    supportingAliases: [],
  }],
  verdict: 'insufficient',
};

function investigate(resolvedQuestion: string, sourceMode: string, refs: string[] = [BOOK]): LlmToolCall[] {
  return [
    toolCall('begin_research', {
      resolvedQuestion,
      refs,
      sourceMode,
      evidenceGoal: 'relevance',
      assessment: INITIAL_ASSESSMENT,
    }),
  ];
}

// BEV-375：本文件只测「真实 ProbeService」的路由/契约冻结/重放行为，investigate 决策后
// 不需要真的跑完研究——research 桩挂起不返回（researcherLoop.run 是 v1 ResearchService 下线后
// investigate 分支唯一的路径，但终端作答闸门需要真实 registryStore DB，不在本文件覆盖范围，
// 见 agentV2/__tests__/answerPipelineV2.test.ts）。investigate 相关用例改为等到 'agent_running'
// 即断言，不再等到 'completed'。
function services(completions: ChatResult[]) {
  const repository = new InMemoryAgentRepository();
  repository.seedRecentTurns('conversation-1', []);
  const complete = vi.fn(async () => completions.shift() ?? reply(RESTRICTED));
  // 挂起的驱动器：本文件只验证探测路由，不关心 agent 循环内部——停在 agent_running 即可
  const agentDriver: AgentDriverService = { run: () => new Promise(() => {}) };
  const value: AgentWorkflowServices = {
    repository,
    probe: createProbeService({ complete }),
    answer: { answerDirect: vi.fn(async () => finalAnswer()) },
    eventSink: { emit: vi.fn() },
    now: () => '2026-07-24T00:00:00.000Z',
    agentDriver,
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
    const setup = services([reply(...investigate('《活着》的作者为什么反对经验主义？', 'book_only'))]);
    const controller = await startAgentTask(setup.value, taskWithFocus('investigate'));

    // 契约冻结发生在探测环内部，进入 'agent_running' 时已完成，不需要跑完 agent 循环
    await waitForState(controller, 'agent_running');

    const task = await setup.repository.loadTask('investigate');
    expect(task?.contract.resolvedQuestion).toBe('《活着》的作者为什么反对经验主义？');
    expect(task?.contract.sourceConstraint).toEqual({ mode: 'book_only' });
    expect(task?.contract.resolvedScope).toEqual({
      status: 'resolved', confidence: 'high',
      targets: [{ type: 'current_book', ref: BOOK, label: '《活着》' }],
    });
    const decision = (await setup.repository.loadOperation('investigate:probe:0'))?.result as {
      initialAssessment?: unknown;
      initialSearchCalls?: unknown;
    };
    expect(decision.initialAssessment).toEqual(INITIAL_ASSESSMENT);
    expect(decision.initialSearchCalls).toBeUndefined();
  });

  it('clarify：候选带真实 ref 落进决策卡，选择后重探进入研究', async () => {
    const setup = services([
      reply(CLARIFY),
      reply(...investigate('《活着》的作者为什么反对经验主义？', 'none')),
    ]);
    const controller = await startAgentTask(setup.value, taskWithFocus('clarify'));
    await waitForState(controller, 'awaiting_clarification');

    const pending = await setup.repository.loadPendingDecision('clarify');
    expect(pending?.options.map(o => o.id)).toEqual([BOOK, bookRef('b-2')]);

    controller.resolveDecision({ optionId: BOOK }, 'key-1');
    await waitForState(controller, 'agent_running');
    expect(setup.complete).toHaveBeenCalledTimes(2);
  });

  it('模型编造的 ref 被剔除并外发 probe_ref_rejected', async () => {
    const setup = services([reply(...investigate('q', 'none', [bookRef('made-up')]))]);
    const controller = await startAgentTask(setup.value, taskWithFocus('bad-ref'));

    await waitForState(controller, 'agent_running');

    expect(setup.emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'probe_ref_rejected',
      ref: bookRef('made-up'),
      reason: 'unknown_ref',
    }));
  });
});

describe('真实探测环 · restricted 闭环（BEV-361 §5.1）', () => {
  it('保持不检索 → direct + evidence_boundary，不回到 restricted 死循环', async () => {
    // 钉死后模型必须调用 answer_direct（否则打回重试）；正确性由前置钉死保证，不靠模型自觉
    const setup = services([
      reply(RESTRICTED),
      reply(toolCall('answer_direct', { answerDraft: '现有材料不足，以下是已确定的部分……', basis: 'conversation' })),
    ]);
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
      // 钉死后 report_restricted 非法，模型必须改口 begin_research（否则打回重试）
      reply(...investigate('《活着》的作者为什么反对经验主义？', 'none')),
    ]);
    const controller = await startAgentTask(setup.value, taskWithFocus('allow'));
    await waitForState(controller, 'awaiting_restricted');

    controller.resolveDecision({ optionId: 'allow_once' }, 'key-1');
    await waitForState(controller, 'agent_running');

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
    const setup = services([reply(...investigate('q', 'none', []))]);
    const first = await startAgentTask(setup.value, taskWithFocus('replay'));
    await waitForState(first, 'agent_running');
    expect(setup.complete).toHaveBeenCalledTimes(1);

    const resumed = await resumeAgentTask(setup.value, 'replay');
    await waitForState(resumed, 'agent_running');
    // 重放读的是 agent_operations.result，只过 assertProbeDecision（纯外形）——
    // 这正是「ref 真值校验必须在落库前完成」的原因
    expect(setup.complete).toHaveBeenCalledTimes(1);
  });
});
