/**
 * deleteAgentConversation.test.ts — A2 删除口径统一（UI 删除对话连删 agent 侧记忆）
 *
 * mock 手法同 persistence.test.ts / registryStore.test.ts：把 agentDb() 换成 node:sqlite
 * 后端跑真实迁移，验证：
 *  - conversationStore.deleteConversation 删掉会话后，agent 侧各表零行；
 *  - 经真实 SqlAgentRepository + loadProbeContext 读回来的 memory 为空（下一轮不再注入旧记忆）；
 *  - appEntry.deleteAgentConversation 在 DB 可用时等价于上面那条链路；
 *  - agentDb 不可用（非 Tauri 预览环境）时静默 no-op，不抛错——与 V1 clearConversation 的
 *    isTauri 守卫对齐（对照：直连 conversationStore.deleteConversation 会抛「持久层不可用」）。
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

import {
  SqlAgentRepository,
  AgentPersistenceUnavailableError,
  conversationStore,
  summaryStore,
  registryStore,
} from '../persistence';
import { deleteAgentConversation } from '../appEntry';
import { frozenTask } from '../testing';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';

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

const ISO = '2026-08-04T00:00:00.000Z';
const CONV = 'book:b1';

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
});

async function countRows(table: string, column: string, value: string): Promise<number> {
  const db = holder.db as ReturnType<typeof makeDb>;
  const rows = await db.select<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`,
    [value],
  );
  return Number(rows[0].n);
}

/** 一条「用过一轮研究」的完整会话：消息 + 滚动摘要 + 研究会话 + 证据 + task 侧终态 */
async function seedConversation(): Promise<void> {
  const repo = new SqlAgentRepository();
  await conversationStore.createConversation({ id: CONV, scopeKind: 'book', scopeId: 'b1' });
  const task = frozenTask('t-1');
  task.request.conversationId = CONV;
  await repo.saveTask(task);
  await conversationStore.saveMessage(CONV, 'user', '规模扩张会降低成本吗', 'm1', ISO);
  await conversationStore.saveMessage(CONV, 'assistant', '会，但有边界', 'm2', ISO);
  await summaryStore.saveRollingSummary({
    conversationId: CONV, version: 1, schemaVersion: 1, summarizerVersion: 'v',
    status: 'current', coveredThroughMessageId: 'm1', sourceHash: 'h',
    state: {
      userProvidedContext: [], constraints: [], decisions: [],
      referents: [{ expression: '它', targetRef: 'message:m2', label: '边界', lastMentionMessageId: 'm2' }],
      priorAnswers: [], openThreads: [], corrections: [],
    },
  }, null);
  await registryStore.createResearchSessionV2({
    researchSessionId: 'rs-1',
    taskId: 't-1',
    conversationId: CONV,
    contract: task.contract,
    budgetLimits: { searchCalls: 10, pageReads: 5 },
  });
  await registryStore.insertEvidenceV2({
    id: 'ev2_1',
    researchSessionId: 'rs-1',
    conversationId: CONV,
    sourceType: 'book',
    candidateRef: 'cand:1',
    payload: { quote: '逐字引文', sourceFacts: {}, aliasOrdinal: 1 },
  });
  await repo.saveTerminalState({
    schemaVersion: AGENT_V2_SCHEMA_VERSION, taskId: 't-1', runId: 'r-1',
    kind: 'completed', completedAt: ISO,
  });
}

/** 各表按会话/任务维度的剩余行数 */
async function remainingRows() {
  return {
    conversations: await countRows('agent_conversations', 'id', CONV),
    messages: await countRows('agent_messages', 'conversation_id', CONV),
    summaries: await countRows('agent_rolling_summaries', 'conversation_id', CONV),
    sessions: await countRows('agent_research_sessions', 'conversation_id', CONV),
    evidence: await countRows('agent_evidence', 'conversation_id', CONV),
    tasks: await countRows('agent_tasks', 'conversation_id', CONV),
    terminals: await countRows('agent_terminal_states', 'task_id', 't-1'),
  };
}

/** 经真实会话/摘要 store 读回的会话记忆 */
async function conversationMemory() {
  return {
    recentTurns: await conversationStore.loadRecentTurns(CONV),
    rollingSummary: await summaryStore.loadRollingSummary(CONV),
  };
}

describe('A2 删除口径统一 · conversationStore.deleteConversation', () => {
  it('删会话后 agent 侧各表零行，且会话记忆为空', async () => {
    await seedConversation();

    // 前置断言：删之前记忆确实存在（否则「删后为空」证明不了任何事）
    const before = await conversationMemory();
    expect(before.recentTurns.map(t => t.messageId)).toEqual(['m1', 'm2']);
    expect(before.rollingSummary?.status).toBe('current');

    await conversationStore.deleteConversation(CONV);

    expect(await remainingRows()).toEqual({
      conversations: 0, messages: 0, summaries: 0, sessions: 0,
      evidence: 0, tasks: 0, terminals: 0,
    });

    const after = await conversationMemory();
    expect(after.recentTurns).toEqual([]);
    expect(after.rollingSummary).toBeNull();
  });
});

describe('A2 删除口径统一 · appEntry.deleteAgentConversation', () => {
  it('DB 可用时连删 agent 侧全部派生数据', async () => {
    await seedConversation();

    await deleteAgentConversation(CONV);

    expect(await remainingRows()).toEqual({
      conversations: 0, messages: 0, summaries: 0, sessions: 0,
      evidence: 0, tasks: 0, terminals: 0,
    });
    expect((await conversationMemory()).recentTurns).toEqual([]);
  });

  it('agentDb 不可用（非 Tauri 环境）时静默 no-op，不抛错', async () => {
    holder.db = null;
    await expect(deleteAgentConversation(CONV)).resolves.toBeUndefined();
    // 对照：绕过守卫直连 store 会抛「持久层不可用」——守卫不是多余的
    await expect(conversationStore.deleteConversation(CONV))
      .rejects.toThrow(AgentPersistenceUnavailableError);
  });
});
