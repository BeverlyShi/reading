/**
 * summaryStoreCas.test.ts — 滚动摘要整行写回的 CAS 与冲突重放（阶段 0-9）
 *
 * 跑真实 SQLite（mock 手法同 persistence.test.ts）：要钉的正是 SQL 层「命中/不命中」的判定，
 * 拿内存桩替掉就等于什么都没验。并发交错用「在 generate 回调里插一次并发写」确定性复现——
 * 维护的 load 与 save 之间隔着模型调用，那正是真实竞态的窗口。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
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

import { conversationStore, summaryStore } from '../persistence';
import {
  SUMMARIZER_VERSION,
  emptyState,
  maintainRollingSummary,
  recordTrustedPriorAnswer,
  type SummaryMaintenanceDeps,
} from '../summary';
import { operationId } from '../operation';
import { frozenTask } from '../testing';
import {
  AGENT_V2_SCHEMA_VERSION,
  SUMMARY_SCHEMA_VERSION,
  type AgentTerminalState,
  type ConversationTurn,
  type FinalAnswer,
  type FrozenTask,
  type PersistedOperation,
  type RollingSummary,
  type SummaryPatch,
} from '../protocol';

const ISO = '2026-08-09T00:00:00.000Z';
const CONV = 'conv-cas';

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
    async executeBatchAtomic(statements: Array<{ sql: string; params: unknown[] }>) {
      sqlite.exec('BEGIN');
      try {
        for (const st of statements) sqlite.prepare(st.sql).run(...(st.params as never[]));
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  await conversationStore.createConversation({ id: CONV });
});

function row(over: Partial<RollingSummary> = {}): RollingSummary {
  return {
    conversationId: CONV,
    version: 1,
    schemaVersion: SUMMARY_SCHEMA_VERSION,
    summarizerVersion: SUMMARIZER_VERSION,
    status: 'current',
    coveredThroughMessageId: 'm1',
    sourceHash: 'h',
    state: emptyState(),
    ...over,
  };
}

const load = () => summaryStore.loadRollingSummary(CONV);
const save = summaryStore.saveRollingSummary;

describe('saveRollingSummary 的 CAS 语义', () => {
  it('单写者：首写插入，之后按读到的那一版逐次递增写入，均成功', async () => {
    expect(await save(row({ version: 1 }), null)).toBe('saved');
    const v1 = await load();
    expect(v1?.version).toBe(1);

    expect(await save(row({ version: 2, sourceHash: 'h2' }), v1)).toBe('saved');
    const v2 = await load();
    expect(v2).toMatchObject({ version: 2, sourceHash: 'h2' });

    expect(await save(row({ version: 3, sourceHash: 'h3' }), v2)).toBe('saved');
    expect(await load()).toMatchObject({ version: 3, sourceHash: 'h3' });
  });

  it('并发首写：两方都以为没有行，后到者冲突，先落的行原样保留', async () => {
    expect(await save(row({ version: 1, sourceHash: 'first' }), null)).toBe('saved');
    expect(await save(row({ version: 1, sourceHash: 'second' }), null)).toBe('conflict');
    expect((await load())?.sourceHash).toBe('first');
  });

  it('基于同一旧版本的两个写入者：先写成功，后写冲突且一个字段都不动', async () => {
    await save(row({ version: 1 }), null);
    const base = await load();

    expect(await save(row({ version: 2, sourceHash: 'winner' }), base)).toBe('saved');
    expect(await save(row({ version: 2, sourceHash: 'loser' }), base)).toBe('conflict');
    expect(await load()).toMatchObject({ version: 2, sourceHash: 'winner' });
  });

  it('status 一并参与 CAS：期间被标 stale 的行不接受基于 current 快照的写回', async () => {
    // 修复前这一路是无条件 upsert：stale 会被静默覆盖回 current，用户那次编辑的失效信号就没了
    await save(row({ version: 1 }), null);
    const base = await load();
    await summaryStore.markRollingSummaryStatus(CONV, 'stale');

    expect(await save(row({ version: 2, status: 'current' }), base)).toBe('conflict');
    expect(await load()).toMatchObject({ version: 1, status: 'stale' });
  });

  it('旧 schema 的行按读侧口径（读出即 stale）比对，重建仍能写回', async () => {
    await save(row({ version: 1, schemaVersion: 999 }), null);
    const stale = await load();
    expect(stale).toMatchObject({ status: 'stale' });

    expect(await save(row({ version: 2, status: 'current' }), stale)).toBe('saved');
    expect(await load()).toMatchObject({ version: 2, status: 'current' });
  });
});

// ───────────────────────── 维护 × 可信答案 × 状态标记的交错 ─────────────────────────

/** 约 252 token/轮，堆到足以触发维护阈值（TOKEN_BUDGET.recentMax = 6000） */
function fillerTurns(count: number): ConversationTurn[] {
  const content = 'x'.repeat(992);
  return Array.from({ length: count }, (_, i) => ({
    messageId: `f${i}`,
    role: (i % 2 === 0 ? 'user' : 'assistant') as ConversationTurn['role'],
    content,
    createdAt: ISO,
  }));
}

/** 维护 deps：读写都走真实 store，只有原文与模型是桩——交错发生在 duringGenerate 里 */
function realStoreDeps(turns: ConversationTurn[], duringGenerate: () => Promise<void>): SummaryMaintenanceDeps {
  let calls = 0;
  return {
    loadRecentTurns: async (_id: string, limit = 20) => turns.slice(-limit),
    loadRollingSummary: summaryStore.loadRollingSummary,
    saveRollingSummary: summaryStore.saveRollingSummary,
    generate: async ({ evictedTurns }) => {
      calls += 1;
      if (calls === 1) await duringGenerate();
      return {
        summarizerVersion: SUMMARIZER_VERSION,
        coveredThroughMessageId: evictedTurns[evictedTurns.length - 1].messageId,
        addConstraints: [{
          type: 'language' as const, value: '用中文', scope: 'conversation' as const,
          sourceMessageId: evictedTurns[0].messageId, status: 'active' as const,
        }],
      } satisfies SummaryPatch;
    },
  };
}

function resolvedTask(taskId: string): FrozenTask {
  const task = frozenTask(taskId);
  return {
    ...task,
    request: { ...task.request, conversationId: CONV, userMessage: '比较甲与乙' },
    contract: {
      ...task.contract,
      resolvedQuestion: '比较甲与乙',
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{ type: 'named_book', ref: 'book:a', label: '甲' }],
      },
      sourceConstraint: { mode: 'book_only' },
      evidenceGoal: 'coverage',
      answerRequirements: [],
    },
  };
}

function landedAnswer(task: FrozenTask): { terminal: AgentTerminalState; operation: PersistedOperation } {
  const final: FinalAnswer = {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    body: '已验证答案 [C 1]',
    coverage: 'complete',
    evidenceIds: ['e-1'],
    evidence: [{
      id: 'e-1', questionId: '', sourceType: 'web', claim: '证据', relation: 'supports',
      url: 'https://example.com', title: '来源', accessedAt: ISO, excerpt: '逐字材料',
    }],
  };
  const id = operationId(task.taskId, 'agent', 0);
  return {
    operation: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      operationId: id, idempotencyKey: id, taskId: task.taskId, runId: task.runId,
      phase: 'research', status: 'completed', attempt: 0, result: final, updatedAt: ISO,
    },
    terminal: {
      schemaVersion: AGENT_V2_SCHEMA_VERSION,
      taskId: task.taskId, runId: task.runId, kind: 'completed', outputRef: id, completedAt: ISO,
    },
  };
}

/** 通过 store 落一条可信答案（= appEntry 交付成功后走的那条路径） */
async function landTrustedPriorAnswer(
  taskId: string,
  store: Parameters<typeof recordTrustedPriorAnswer>[0]['store'] = {
    loadRollingSummary: summaryStore.loadRollingSummary,
    saveRollingSummary: summaryStore.saveRollingSummary,
  },
): Promise<boolean> {
  const task = resolvedTask(taskId);
  const { terminal, operation } = landedAnswer(task);
  return recordTrustedPriorAnswer({
    store, task, terminal, operation,
    assistantMessageId: `assistant-${taskId}`,
  });
}

describe('维护与可信答案的交错', () => {
  it('维护期间落库的可信答案不会被旧快照整行冲掉，两侧修改都在最终行里', async () => {
    await save(row({ version: 1, coveredThroughMessageId: 'nowhere' }), null);
    const deps = realStoreDeps(fillerTurns(34), async () => {
      expect(await landTrustedPriorAnswer('source')).toBe(true);
    });

    expect(await maintainRollingSummary(CONV, deps)).toBe('updated');

    const final = await load();
    // 可信答案（并发方写的 v2）与本轮归纳（维护方基于 v1 算的）同时在最终行里
    expect(final?.state.priorAnswers).toHaveLength(1);
    expect(final?.state.priorAnswers[0]).toMatchObject({
      sourceTaskId: 'source', validation: 'validated',
    });
    expect(final?.state.constraints).toHaveLength(1);
    expect(final?.version).toBe(3);
  });

  it('可信答案的重放基于重新读到的最新一版，不拿旧快照重写', async () => {
    await save(row({ version: 1 }), null);
    expect(await landTrustedPriorAnswer('source-a')).toBe(true);

    // 在「读到之后、写回之前」插一次并发写：重放必须基于重新 load 的最新 state 重做，
    // 否则 source-a 与这次并发写都会被旧快照抹掉
    let bumped = false;
    const store = {
      loadRollingSummary: summaryStore.loadRollingSummary,
      saveRollingSummary: async (summary: RollingSummary, expected: Parameters<typeof save>[1]) => {
        if (!bumped) {
          bumped = true;
          const latest = (await load())!;
          await save({ ...latest, version: latest.version + 1, sourceHash: 'concurrent' }, latest);
        }
        return save(summary, expected);
      },
    };
    expect(await landTrustedPriorAnswer('source-b', store)).toBe(true);

    const final = await load();
    expect(final?.state.priorAnswers.map(a => a.sourceTaskId)).toEqual(['source-a', 'source-b']);
    expect(final).toMatchObject({ version: 4, sourceHash: 'concurrent' });
  });

  it('重试耗尽时可信答案按「没记下」收口（false），不抛错', async () => {
    const saveRollingSummary = vi.fn(async () => 'conflict' as const);
    let version = 1;
    const store = {
      loadRollingSummary: async () => row({ version: (version += 1) }),
      saveRollingSummary,
    };
    const task = resolvedTask('source');
    const { terminal, operation } = landedAnswer(task);
    await expect(recordTrustedPriorAnswer({
      store, task, terminal, operation, assistantMessageId: 'assistant-source',
    })).resolves.toBe(false);
    expect(saveRollingSummary).toHaveBeenCalledTimes(3);
  });
});

describe('维护与状态标记的交错', () => {
  it('维护期间行被标 stale：改挂后仍是 stale，失效信号不被写回 current 吞掉', async () => {
    await save(row({ version: 1, coveredThroughMessageId: 'nowhere' }), null);
    const deps = realStoreDeps(fillerTurns(34), async () => {
      // 用户在维护跑模型期间编辑了已被覆盖的消息（conversationStore.saveMessage 的等价效果）
      await summaryStore.markRollingSummaryStatus(CONV, 'stale');
    });

    expect(await maintainRollingSummary(CONV, deps)).toBe('updated');

    const final = await load();
    expect(final?.status).toBe('stale');
    // 本轮归纳没白跑：内容照样落库，只是状态保持 stale 让下一轮走重建
    expect(final?.state.constraints).toHaveLength(1);
    expect(final?.version).toBe(2);
  });

  it('重试耗尽时维护放弃本轮（skipped），不抛错也不死循环', async () => {
    const saveRollingSummary = vi.fn(async () => 'conflict' as const);
    const deps: SummaryMaintenanceDeps = {
      ...realStoreDeps(fillerTurns(34), async () => {}),
      loadRollingSummary: async () => row({ version: 1, coveredThroughMessageId: 'nowhere' }),
      saveRollingSummary,
    };
    expect(await maintainRollingSummary(CONV, deps)).toBe('skipped');
    expect(saveRollingSummary).toHaveBeenCalledTimes(3);
  });

  it('markSummaryFailed 不把 stale 覆盖成 failed（重建入口不能丢）', async () => {
    await save(row({ version: 2, status: 'stale' }), null);
    await summaryStore.markSummaryFailed(CONV);
    expect(await load()).toMatchObject({ version: 2, status: 'stale' });
  });

  it('markSummaryFailed 仍能标记非 stale 的行，且不动 version/state', async () => {
    await save(row({ version: 2, coveredThroughMessageId: 'm9' }), null);
    await summaryStore.markSummaryFailed(CONV);
    expect(await load()).toMatchObject({ version: 2, status: 'failed', coveredThroughMessageId: 'm9' });
  });
});
