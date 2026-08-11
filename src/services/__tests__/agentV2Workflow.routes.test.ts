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
  AGENT_V2_SCHEMA_VERSION,
  startAgentTask,
  type AgentController,
  type AgentWorkflowServices,
  type ProbeDecision,
} from '../agentV2';
import { conversationStore } from '../agentV2/persistence';
import type { AgentDriverInput, AgentDriverService } from '../agentV2/services';
import type { AgentRunResult } from '../agentV2/agent/agentDriver';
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

// 硬切阶段 4：investigate 分支只有 agentRun 一个 actor。本文件覆盖状态机层的路由：
// direct / restricted / 无效探测输出 / 取消 / 驱动器受阻；agent 循环内部的接线正确性见
// agentV2/__tests__/agentAnswerActor.test.ts，恢复不变量见同目录 crashMatrix.test.ts。
function services(
  overrides: {
    probe?: () => Promise<ProbeDecision>;
    research?: (input: AgentDriverInput) => Promise<AgentRunResult>;
  } = {},
) {
  const repository = new InMemoryAgentRepository();
  const probe = vi.fn(overrides.probe ?? (async () => directDecision));
  const research = vi.fn(overrides.research ?? (async () => {
    throw new Error('not expected');
  }) as (input: AgentDriverInput) => Promise<AgentRunResult>);
  const answerDirect = vi.fn(async () => finalAnswer());
  const eventSink = { emit: vi.fn() };
  const agentDriver: AgentDriverService = { run: research };
  const value: AgentWorkflowServices = {
    repository,
    probe: { probe },
    answer: { answerDirect },
    eventSink,
    now: () => '2026-07-24T00:00:00.000Z',
    agentDriver,
  };
  return {
    value,
    repository,
    mocks: { probe, research, answerDirect, emit: eventSink.emit },
  };
}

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
    // 驱动器如实报「检索中断」→ agentAnswerActor 抛 AgentRunBlockedError → blocking
    const setup = services({
      probe: async () => investigateDecision,
      research: async () => ({
        kind: 'error',
        answerText: '',
        evidence: [],
        exitCheck: { citedAliases: [], zeroCitation: true, invalidIds: [], mismatchedAliases: [] },
        rounds: 1,
        usageTotal: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        guardEvents: [],
        messages: [],
        message: '检索中断：模型调用失败（source unavailable）。',
      }),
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
    await waitForState(controller, 'agent_running');
    await vi.waitFor(() => expect(setup.mocks.research).toHaveBeenCalledTimes(1));

    controller.cancel();
    await waitForState(controller, 'cancelled');
    await vi.waitFor(() => expect(aborted).toBe(true));

    expect((await setup.repository.loadTerminalState('cancel'))?.kind).toBe('cancelled');
  });
});
