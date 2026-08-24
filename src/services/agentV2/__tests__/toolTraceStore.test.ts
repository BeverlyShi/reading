/**
 * toolTraceStore.test.ts — Tool Trace 缓存对真实 SQLite 的 round-trip 与清理（上下文架构 阶段 5）
 *
 * mock 手法同 persistence.test.ts / registryStore.test.ts：把 agentDb() 换成 node:sqlite 后端跑
 * 真实迁移（含 v72 建表），覆盖 upsert 往返、会话隔离回读、清理双保险、DB 不可用时的读降级。
 *
 * 最后一组用例守的是本步最重要的边界：**双档案分离**——缓存清空之后，已晋升进 agent_evidence
 * 的引用照常读得到。缓存是草稿纸，台账是档案，清草稿纸不该动到任何已发布答案的出处。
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

import { conversationStore, registryStore, toolTraceStore, AgentPersistenceUnavailableError } from '../persistence';
import { frozenTask } from '../testing';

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
});

function trace(over: Partial<Parameters<typeof toolTraceStore.saveToolTrace>[0]> = {}) {
  return {
    toolCallId: 'call_1',
    researchSessionId: 'rs-1',
    toolName: 'search_book',
    args: '{"query":"福贵"}',
    result: '[src_1] 《活着》\n福贵把那头老牛牵回了家。',
    evidenceAliases: ['src_1'],
    ...over,
  };
}

describe('toolTraceStore round-trip', () => {
  it('落一条原文再按 toolCallId 回读，字段一致', async () => {
    await toolTraceStore.saveToolTrace(trace());
    const loaded = await toolTraceStore.loadToolTrace('call_1');
    expect(loaded).toMatchObject({
      toolCallId: 'call_1',
      researchSessionId: 'rs-1',
      toolName: 'search_book',
      args: '{"query":"福贵"}',
      result: '[src_1] 《活着》\n福贵把那头老牛牵回了家。',
      evidenceAliases: ['src_1'],
    });
    expect(loaded?.createdAt).toMatch(/^\d{4}-/);
  });

  it('同 toolCallId 重放覆盖而不堆第二份', async () => {
    await toolTraceStore.saveToolTrace(trace());
    await toolTraceStore.saveToolTrace(trace({ result: '重放后的原文', evidenceAliases: ['src_1', 'src_2'] }));

    const loaded = await toolTraceStore.loadToolTrace('call_1');
    expect(loaded?.result).toBe('重放后的原文');
    expect(loaded?.evidenceAliases).toEqual(['src_1', 'src_2']);
    const rows = await (holder.db as { select: (sql: string) => Promise<unknown[]> })
      .select('SELECT tool_call_id FROM agent_tool_traces');
    expect(rows).toHaveLength(1);
  });

  it('查无此 id 返回 null，不抛', async () => {
    expect(await toolTraceStore.loadToolTrace('call_missing')).toBeNull();
  });

  it('给了 researchSessionId 就锁在本会话内：别的会话的同 id 原文回读不到', async () => {
    await toolTraceStore.saveToolTrace(trace({ toolCallId: 'call_1', researchSessionId: 'rs-1' }));

    expect((await toolTraceStore.loadToolTrace('call_1', 'rs-1'))?.researchSessionId).toBe('rs-1');
    expect(await toolTraceStore.loadToolTrace('call_1', 'rs-2')).toBeNull();
    // 不传会话 id 是旧口径（只按 toolCallId 查），既有调用方行为不变
    expect(await toolTraceStore.loadToolTrace('call_1')).not.toBeNull();
  });
});

describe('toolTraceStore 清理双保险', () => {
  it('按期限清：超过 maxAgeMs 的删掉，新的留下', async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await toolTraceStore.saveToolTrace(trace({ toolCallId: 'call_old', createdAt: old }));
    await toolTraceStore.saveToolTrace(trace({ toolCallId: 'call_new' }));

    expect(await toolTraceStore.pruneToolTraces({ maxAgeMs: 60_000 })).toBe(1);
    expect(await toolTraceStore.loadToolTrace('call_old')).toBeNull();
    expect(await toolTraceStore.loadToolTrace('call_new')).not.toBeNull();
  });

  it('按总量清：超出 maxRows 时删最旧的那些', async () => {
    for (let i = 1; i <= 5; i += 1) {
      await toolTraceStore.saveToolTrace(trace({
        toolCallId: `call_${i}`,
        createdAt: new Date(Date.now() - (10 - i) * 1000).toISOString(),
      }));
    }

    expect(await toolTraceStore.pruneToolTraces({ maxAgeMs: 60 * 60 * 1000, maxRows: 2 })).toBe(3);
    expect(await toolTraceStore.loadToolTrace('call_1')).toBeNull();
    expect(await toolTraceStore.loadToolTrace('call_3')).toBeNull();
    expect(await toolTraceStore.loadToolTrace('call_4')).not.toBeNull();
    expect(await toolTraceStore.loadToolTrace('call_5')).not.toBeNull();
  });
});

describe('toolTraceStore 持久层不可用', () => {
  it('读降级为 null，不抛；写照旧抛错（由调用方 catch）', async () => {
    holder.db = null;
    expect(await toolTraceStore.loadToolTrace('call_1', 'rs-1')).toBeNull();
    await expect(toolTraceStore.saveToolTrace(trace())).rejects.toBeInstanceOf(AgentPersistenceUnavailableError);
  });
});

/**
 * 删除口径：agent_tool_traces 按 research_session_id 存、刻意没建外键，删对话时不显式删它，
 * 用户点完「清空对话」之后这轮读过的网页与书内片段全文还躺在磁盘上，等清理策略慢慢过期。
 */
describe('删对话连带删 Tool Trace 缓存', () => {
  async function seedSession(conversationId: string, researchSessionId: string): Promise<void> {
    await conversationStore.createConversation({ id: conversationId });
    await registryStore.createResearchSessionV2({
      researchSessionId,
      taskId: `task-${researchSessionId}`,
      conversationId,
      contract: frozenTask(`task-${researchSessionId}`).contract,
      budgetLimits: { searchCalls: 12, pageReads: 6 },
    });
  }

  it('删掉的会话一条不剩，别的会话的原样保留', async () => {
    await seedSession('conv-1', 'rs-1');
    await seedSession('conv-2', 'rs-2');
    await toolTraceStore.saveToolTrace(trace({ toolCallId: 'call_1', researchSessionId: 'rs-1' }));
    await toolTraceStore.saveToolTrace(trace({ toolCallId: 'call_2', researchSessionId: 'rs-1' }));
    await toolTraceStore.saveToolTrace(trace({ toolCallId: 'call_3', researchSessionId: 'rs-2' }));

    await conversationStore.deleteConversation('conv-1');

    expect(await toolTraceStore.loadToolTrace('call_1')).toBeNull();
    expect(await toolTraceStore.loadToolTrace('call_2')).toBeNull();
    expect(await toolTraceStore.loadToolTrace('call_3')).not.toBeNull();
  });
});

describe('双档案分离', () => {
  it('清空 Tool Trace 缓存后，已晋升进 agent_evidence 的引用照常读得到', async () => {
    await conversationStore.createConversation({ id: 'conv-1' });
    await registryStore.createResearchSessionV2({
      researchSessionId: 'rs-1',
      taskId: 'task-1',
      conversationId: 'conv-1',
      contract: frozenTask('task-1').contract,
      budgetLimits: { searchCalls: 12, pageReads: 6 },
    });
    await registryStore.insertEvidenceV2({
      id: 'ev2_1',
      researchSessionId: 'rs-1',
      conversationId: 'conv-1',
      sourceType: 'book',
      candidateRef: 'cand_1',
      payload: { quote: '福贵把那头老牛牵回了家。', sourceFacts: { bookRef: 'book:b1' }, aliasOrdinal: 1 },
    });
    await toolTraceStore.saveToolTrace(trace());

    // 缓存全清（maxRows=0 即一条不留）
    expect(await toolTraceStore.pruneToolTraces({ maxRows: 0 })).toBe(1);
    expect(await toolTraceStore.loadToolTrace('call_1')).toBeNull();

    // 台账纹丝不动：引文、别名序号、按 candidateRef 的回读全在
    const promoted = await registryStore.evidenceByCandidateRef('rs-1', 'cand_1');
    expect(promoted?.payload.quote).toBe('福贵把那头老牛牵回了家。');
    expect(promoted?.payload.aliasOrdinal).toBe(1);
    expect(await registryStore.evidenceForSession('rs-1')).toHaveLength(1);
  });
});
