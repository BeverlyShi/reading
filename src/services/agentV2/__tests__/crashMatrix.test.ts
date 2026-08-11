/**
 * crashMatrix.test.ts — agent 循环的崩溃恢复不变量（硬切阶段 4 重写）
 *
 * 旧版的八个注入点全部落在 Gate/Compose 管线内部（begin_research 后、工具执行中、Gate 判定
 * 前后、晋升未完成…），那条链已整体拆除。agent 循环只有一个幂等 operation，崩溃点因而收敛
 * 成两个：**operation 未完成**（整轮重跑）与 **operation 已完成**（回放，不重跑模型）。
 *
 * 手法沿用旧版后半段：真实 SQLite 登记簿 + InMemoryAgentRepository + 桩驱动器，
 * 从对应 recovery state 起一个真实状态机，断言零重复副作用。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createActor, waitFor } from 'xstate';
import { migrate } from '../../db';

const holder = vi.hoisted(() => ({ db: null as unknown }));

vi.mock('../persistence/agentDb', async (orig) => {
  const actual = await orig<typeof import('../persistence/agentDb')>();
  return {
    ...actual,
    agentDb: async () => holder.db,
    requireAgentDb: async (operation: string) => {
      if (!holder.db) throw new actual.AgentPersistenceUnavailableError(operation);
      return holder.db;
    },
  };
});

import { registryStore, conversationStore } from '../persistence';
import { InMemoryAgentRepository, frozenTask } from '../testing';
import { createAgentWorkflowMachine } from '../workflowMachine';
import { operationId } from '../operation';
import { AGENT_V2_SCHEMA_VERSION, type FinalAnswer } from '../protocol';
import type { AgentDriverService, AgentWorkflowServices } from '../services';
import type { AgentRunResult } from '../agent/agentDriver';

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

const TASK_ID = 'task-crash-agent';
const SESSION_ID = `research:${TASK_ID}`;

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  await conversationStore.createConversation({ id: 'conversation-1', scopeKind: 'book', scopeId: 'book-1' });
});

function answerResult(text: string): AgentRunResult {
  return {
    kind: 'answer',
    answerText: text,
    evidence: [],
    exitCheck: { citedAliases: [], zeroCitation: true, invalidIds: [], mismatchedAliases: [] },
    rounds: 1,
    usageTotal: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    guardEvents: [],
    messages: [],
  };
}

async function seedTaskAndProbe(repo: InMemoryAgentRepository) {
  await repo.saveTask(frozenTask(TASK_ID));
  const probeId = operationId(TASK_ID, 'probe', 0);
  await repo.claimOperation({
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: probeId,
    idempotencyKey: probeId,
    taskId: TASK_ID,
    runId: `run-${TASK_ID}`,
    phase: 'probe',
    status: 'running',
    attempt: 0,
    updatedAt: 'now',
  }, false);
  await repo.completeOperation(probeId, {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    kind: 'investigate',
    resolvedQuestion: 'test question',
    resolvedScope: { status: 'none' },
    sourceConstraint: { mode: 'none' },
  }, 'now');
}

function buildServices(repo: InMemoryAgentRepository, agentDriver: AgentDriverService): AgentWorkflowServices {
  return {
    probe: { probe: () => { throw new Error('unexpected call: probe'); } },
    answer: { answerDirect: () => { throw new Error('unexpected call: answerDirect'); } },
    repository: repo,
    eventSink: { emit: () => {} },
    now: () => 'now',
    agentDriver,
  };
}

async function runFromRecovery(
  services: AgentWorkflowServices,
  recovery: { state: string; probeAttempt: number; coverage?: 'complete' | 'partial'; outputRef?: string },
  targetValues: string[],
) {
  const machine = createAgentWorkflowMachine(services);
  const actor = createActor(machine, {
    input: { taskId: TASK_ID, recovery: recovery as never, recover: true },
  });
  actor.start();
  return waitFor(actor, s => targetValues.includes(s.value as string), { timeout: 3000 });
}

describe('崩溃矩阵 · agent operation 未完成', () => {
  it('恢复后整轮重跑驱动器一次，交付并落终态', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const run = vi.fn(async () => answerResult('恢复后的回答。'));

    const state = await runFromRecovery(
      buildServices(repo, { run }),
      { state: 'agent_running', probeAttempt: 0 },
      ['completed', 'partial', 'failed', 'blocked'],
    );

    expect(state.value).toBe('completed');
    expect(run).toHaveBeenCalledTimes(1);
    const terminal = await repo.loadTerminalState(TASK_ID);
    expect(terminal?.outputRef).toBe(operationId(TASK_ID, 'agent', 0));
    const final = (await repo.loadOperation(operationId(TASK_ID, 'agent', 0)))?.result as FinalAnswer;
    expect(final.body).toContain('恢复后的回答。');
  });

  it('会话行按 taskId 派生、创建幂等：重跑不新增第二个研究会话', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    // 第一次跑失败（driver 抛错）→ operation 停在 running，会话行已建
    const failing = vi.fn(async () => { throw new Error('模型不可用'); });
    await runFromRecovery(
      buildServices(repo, { run: failing }),
      { state: 'agent_running', probeAttempt: 0 },
      ['failed', 'blocked', 'completed', 'partial'],
    );
    expect(await registryStore.loadResearchSessionV2(SESSION_ID)).not.toBeNull();

    const run = vi.fn(async () => answerResult('第二次跑出来的回答。'));
    const state = await runFromRecovery(
      buildServices(repo, { run }),
      { state: 'agent_running', probeAttempt: 0 },
      ['completed', 'partial', 'failed', 'blocked'],
    );

    expect(state.value).toBe('completed');
    expect(run).toHaveBeenCalledTimes(1);
    const rows = await (holder.db as { select: (sql: string, p?: unknown[]) => Promise<unknown[]> })
      .select('SELECT research_session_id FROM agent_research_sessions WHERE task_id = ?', [TASK_ID]);
    expect(rows).toHaveLength(1);
  });
});

describe('崩溃矩阵 · agent operation 已完成、terminal 未提交', () => {
  it('恢复直接 completing，不再调用驱动器——已落库的 FinalAnswer 原样复用', async () => {
    const repo = new InMemoryAgentRepository();
    await seedTaskAndProbe(repo);
    const agentId = operationId(TASK_ID, 'agent', 0);
    await repo.claimOperation({
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: agentId,
      idempotencyKey: agentId,
      taskId: TASK_ID,
      runId: `run-${TASK_ID}`,
      phase: 'research',
      status: 'running',
      attempt: 0,
      updatedAt: 'now',
    }, false);
    const landed: FinalAnswer = {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      body: '已经渲染过的终稿。',
      evidenceIds: [],
      coverage: 'partial',
    };
    await repo.completeOperation(agentId, landed, 'now');
    const run = vi.fn(async () => answerResult('不该被调用'));

    const state = await runFromRecovery(
      buildServices(repo, { run }),
      { state: 'completing', probeAttempt: 0, coverage: 'partial', outputRef: agentId },
      ['completed', 'partial', 'failed', 'blocked'],
    );

    expect(state.value).toBe('partial');
    expect(run).not.toHaveBeenCalled();
    expect((await repo.loadOperation(agentId))?.result).toEqual(landed);
  });
});
