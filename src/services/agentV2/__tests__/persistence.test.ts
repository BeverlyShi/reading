/**
 * persistence.test.ts — SqlAgentRepository / 各 store 对真实 SQLite 的 round-trip + 恢复平价（BEV-362）
 *
 * 把 agentDb() mock 成 node:sqlite 后端（跑真实迁移建表），验证：
 *  - task / operation / pendingDecision / terminal / 会话消息 / 摘要 / 研究状态 / 证据 round-trip。
 *  - SqlAgentRepository 与 InMemoryAgentRepository 同契约：deriveRecoveryPlan 从 SQL 正确还原 state。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../db';

const holder = vi.hoisted(() => ({ db: null as unknown }));

// 读写两条取库路径都要 mock：requireAgentDb 内部调的是模块内的真实 agentDb，
// 只替换 agentDb 会让写路径在非 Tauri 测试环境里抛「持久层不可用」。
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
} from '../persistence';
import { deriveRecoveryPlan } from '../recovery';
import { operationId } from '../operation';
import {
  AGENT_V2_SCHEMA_VERSION,
  bookRef,
  chapterRef,
  selectionRef,
  type PersistedOperation,
} from '../protocol';
import { frozenTask, finalAnswer } from '../testing';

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

const ISO = '2026-07-24T00:00:00.000Z';

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
});

function runningOp(taskId: string, phase: PersistedOperation['phase'], id: string): PersistedOperation {
  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    operationId: id, idempotencyKey: id, taskId, runId: `run-${taskId}`,
    phase, status: 'running', attempt: 0, updatedAt: ISO,
  };
}

describe('SqlAgentRepository round-trip', () => {
  it('task 存取一致', async () => {
    const repo = new SqlAgentRepository();
    const task = frozenTask('t1');
    await repo.saveTask(task);
    expect(await repo.loadTask('t1')).toEqual(task);
  });

  // BEV-361：焦点随 request 落库——重放必须拿到同一份输入，不能回读实时状态
  it('task 的冻结焦点（含全量选区正文）存取一致', async () => {
    const repo = new SqlAgentRepository();
    const task = frozenTask('t-focus');
    task.request.focus = {
      selection: { ref: selectionRef('t-focus'), label: '选区', preview: '正文'.repeat(500) },
      currentBook: { ref: bookRef('b-1'), label: '《活着》' },
      currentChapter: { ref: chapterRef('b-1', 'chap01.xhtml'), label: '第一章' },
    };
    await repo.saveTask(task);
    expect((await repo.loadTask('t-focus'))?.request.focus).toEqual(task.request.focus);
  });

  it('operation 幂等：claim→complete→再 claim 命中已完成结果', async () => {
    const repo = new SqlAgentRepository();
    const id = operationId('t1', 'agent');
    expect((await repo.claimOperation(runningOp('t1', 'research', id), false)).status).toBe('claimed');
    expect((await repo.claimOperation(runningOp('t1', 'research', id), false)).status).toBe('running');
    await repo.completeOperation(id, finalAnswer(), ISO);
    const replay = await repo.claimOperation(runningOp('t1', 'research', id), false);
    expect(replay.status).toBe('completed');
    expect(replay.result).toEqual(finalAnswer());
  });

  it('terminal 首写后不覆盖', async () => {
    const repo = new SqlAgentRepository();
    await repo.saveTerminalState({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, taskId: 't1', runId: 'r', kind: 'completed',
      completedAt: ISO,
    });
    expect((await repo.loadTerminalState('t1'))?.kind).toBe('completed');
  });

  it('会话消息 round-trip：createConversation→saveMessage→loadRecentTurns', async () => {
    await conversationStore.createConversation({ id: 'conv-1' });
    await conversationStore.saveMessage('conv-1', 'user', '第一句', 'm1', ISO);
    await conversationStore.saveMessage('conv-1', 'assistant', '第二句', 'm2', ISO);
    const turns = await conversationStore.loadRecentTurns('conv-1');
    expect(turns.map(t => t.content)).toEqual(['第一句', '第二句']);
  });

  it('同毫秒写入的消息顺序稳定（rowid 兜底），不会出现回答早于提问', async () => {
    await conversationStore.createConversation({ id: 'conv-1' });
    // 全部用同一时间戳：仅按 created_at 排序时 SQLite 顺序未定义
    for (let i = 0; i < 8; i++) {
      await conversationStore.saveMessage(
        'conv-1', i % 2 === 0 ? 'user' : 'assistant', `第${i}句`, `m${i}`, ISO,
      );
    }
    const turns = await conversationStore.loadRecentTurns('conv-1');
    expect(turns.map(t => t.messageId)).toEqual(['m0','m1','m2','m3','m4','m5','m6','m7']);
  });

  // read_conversation 的数据面：近期窗口之外的历史只能靠游标往回翻，翻页边界错一条，
  // 模型回答「我问过哪些问题」时就会漏问题或重复问题。
  describe('loadMessagePage 游标分页', () => {
    async function seed(conversationId: string, count: number) {
      await conversationStore.createConversation({ id: conversationId });
      // 全部同一时间戳：只按 created_at 比游标时，同毫秒的边界会重复或丢消息
      for (let i = 0; i < count; i++) {
        await conversationStore.saveMessage(
          conversationId, i % 2 === 0 ? 'user' : 'assistant', `第${i}句`, `m${i}`, ISO,
        );
      }
    }

    it('倒序返回一页，hasMore 与游标指向本页最早那条', async () => {
      await seed('conv-page', 5);
      const page = await conversationStore.loadMessagePage('conv-page', { limit: 2 });
      expect(page.turns.map(t => t.messageId)).toEqual(['m4', 'm3']);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).toBe('m3');
    });

    it('按游标续翻不重不漏，翻到底 hasMore=false 且无游标', async () => {
      await seed('conv-page-all', 5);
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 3; i++) {
        const page: Awaited<ReturnType<typeof conversationStore.loadMessagePage>> =
          await conversationStore.loadMessagePage('conv-page-all', {
            limit: 2, ...(cursor ? { before: cursor } : {}),
          });
        seen.push(...page.turns.map(t => t.messageId));
        cursor = page.nextCursor;
        if (!page.hasMore) {
          expect(page.nextCursor).toBeUndefined();
          break;
        }
      }
      expect(seen).toEqual(['m4', 'm3', 'm2', 'm1', 'm0']);
    });

    it('limit 上限 50，默认 20', async () => {
      await seed('conv-page-limit', 60);
      expect((await conversationStore.loadMessagePage('conv-page-limit', { limit: 999 })).turns)
        .toHaveLength(50);
      expect((await conversationStore.loadMessagePage('conv-page-limit')).turns).toHaveLength(20);
    });

    it('游标指向不存在的消息时给空页，不退回最新一页', async () => {
      await seed('conv-page-bad', 3);
      const page = await conversationStore.loadMessagePage('conv-page-bad', { before: 'nope' });
      expect(page).toEqual({ turns: [], hasMore: false });
    });

    it('持久层不可用时降级为空页', async () => {
      holder.db = null;
      await expect(conversationStore.loadMessagePage('conv-page'))
        .resolves.toEqual({ turns: [], hasMore: false });
    });
  });

  // 摘要更新是任务结束后的异步批处理，一批可能横跨多个范围——scope 得能按 sourceMessageId
  // 回查，所以挂在消息上（迁移 v71）。读不出来一律当「不知道」，绝不能因此把整批摘要搞挂：
  // 没有 scope 的条目会落进会话全局桶每轮必注入，比抛错安全得多。
  describe('消息上的范围留痕', () => {
    const SCOPE = { topicIds: ['t1'], bookIds: ['b1', 'b2'] };

    it('写进去读得回来，按 id 批量取', async () => {
      await conversationStore.createConversation({ id: 'conv-scope' });
      await conversationStore.saveMessage('conv-scope', 'user', '问题一', 'u1', ISO);
      await conversationStore.saveMessage('conv-scope', 'user', '问题二', 'u2', ISO);
      await conversationStore.setMessageScope('conv-scope', 'u1', SCOPE);

      const scopes = await conversationStore.loadMessageScopes('conv-scope', ['u1', 'u2']);
      expect(scopes.get('u1')).toEqual(SCOPE);
      // v71 之前的消息没有留痕，缺省即「不知道当时什么范围」
      expect(scopes.has('u2')).toBe(false);
    });

    it('JSON 损坏的行跳过而不是抛，其余照常返回', async () => {
      await conversationStore.createConversation({ id: 'conv-scope-bad' });
      await conversationStore.saveMessage('conv-scope-bad', 'user', '问题一', 'u1', ISO);
      await conversationStore.saveMessage('conv-scope-bad', 'user', '问题二', 'u2', ISO);
      await conversationStore.setMessageScope('conv-scope-bad', 'u2', SCOPE);
      await (holder.db as { execute: (sql: string, p: unknown[]) => Promise<unknown> })
        .execute('UPDATE agent_messages SET scope = ? WHERE id = ?', ['{不是 JSON', 'u1']);

      const scopes = await conversationStore.loadMessageScopes('conv-scope-bad', ['u1', 'u2']);
      expect(scopes.has('u1')).toBe(false);
      expect(scopes.get('u2')).toEqual(SCOPE);
    });

    it('id 清单为空时不查库，直接给空表', async () => {
      await expect(conversationStore.loadMessageScopes('conv-scope', []))
        .resolves.toEqual(new Map());
    });
  });

  describe('loadMessageEnv', () => {
    it('assistant 自身有 env 时直接使用自身留痕', async () => {
      await conversationStore.createConversation({ id: 'conv-env-own' });
      await conversationStore.saveMessage(
        'conv-env-own', 'user', '问题', 'u1', ISO, 'topic:旧主题',
      );
      await conversationStore.saveMessage(
        'conv-env-own', 'assistant', '回答', 'a1', ISO, 'topic:新主题',
      );

      await expect(conversationStore.loadMessageEnv('conv-env-own', 'a1'))
        .resolves.toBe('topic:新主题');
    });

    it('旧 assistant.env=NULL 时继承紧邻 user 的 env', async () => {
      await conversationStore.createConversation({ id: 'conv-env-legacy' });
      await conversationStore.saveMessage(
        'conv-env-legacy', 'user', '问题', 'u1', ISO, 'topic:旧主题',
      );
      await conversationStore.saveMessage('conv-env-legacy', 'assistant', '回答', 'a1', ISO);

      await expect(conversationStore.loadMessageEnv('conv-env-legacy', 'a1'))
        .resolves.toBe('topic:旧主题');
    });

    it('同毫秒按 rowid 选择紧邻在前的 user env', async () => {
      await conversationStore.createConversation({ id: 'conv-env-rowid' });
      await conversationStore.saveMessage(
        'conv-env-rowid', 'user', '更早问题', 'u0', ISO, 'topic:更早',
      );
      await conversationStore.saveMessage(
        'conv-env-rowid', 'user', '紧邻问题', 'u1', ISO, 'topic:紧邻',
      );
      await conversationStore.saveMessage('conv-env-rowid', 'assistant', '回答', 'a1', ISO);

      await expect(conversationStore.loadMessageEnv('conv-env-rowid', 'a1'))
        .resolves.toBe('topic:紧邻');
    });

    it('紧邻消息没有 env 时不跨未知段回查更早主题', async () => {
      await conversationStore.createConversation({ id: 'conv-env-unknown' });
      await conversationStore.saveMessage(
        'conv-env-unknown', 'user', '旧问题', 'u0', ISO, 'topic:旧主题',
      );
      await conversationStore.saveMessage('conv-env-unknown', 'user', '未知新问题', 'u1', ISO);
      await conversationStore.saveMessage('conv-env-unknown', 'assistant', '回答', 'a1', ISO);

      await expect(conversationStore.loadMessageEnv('conv-env-unknown', 'a1'))
        .resolves.toBeUndefined();
    });
  });

  it('写入失败必须抛错，不能吞掉后照常返回 id', async () => {
    // 未建会话 → FK 约束失败；若被吞掉，调用方会拿到"看似已落库"的 id
    await expect(
      conversationStore.saveMessage('missing-conv', 'user', 'x', 'm-x', ISO),
    ).rejects.toThrow();
  });

  it('覆盖已有消息（编辑）令该会话摘要失效', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    await conversationStore.saveMessage('conv-1', 'user', '原文', 'm1', ISO);
    await summaryStore.saveRollingSummary({
      conversationId: 'conv-1', version: 1, schemaVersion: 1, summarizerVersion: 'v',
      status: 'current', coveredThroughMessageId: 'm1', sourceHash: 'h',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [] },
    }, null);
    expect((await repo.loadRollingSummary('conv-1'))?.status).toBe('current');

    await conversationStore.saveMessage('conv-1', 'user', '改过的内容', 'm1', ISO);
    expect((await repo.loadRollingSummary('conv-1'))?.status).toBe('stale');
  });

  // §4.2：桶落在 state 的 JSON 里，没有 schema 改动。解析侧漏读这一位的话，分桶写进去了
  // 却每次读回来都只剩全局桶——线上表现就是「记忆写了等于没写」，且完全静默。
  it('scopedMemories 原样往返：读回来的桶与写进去的一模一样', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    const bucket = {
      scope: { topicIds: ['topic_a'], bookIds: [] },
      activeGoal: { text: '制定戒糖计划', sourceMessageId: 'm1', scope: { topicIds: ['topic_a'], bookIds: [] } },
      userProvidedContext: [], decisions: [], referents: [], priorAnswers: [],
      openThreads: [{ text: '还没定碳水上限', sourceMessageId: 'm1', status: 'open' as const }],
    };
    await summaryStore.saveRollingSummary({
      conversationId: 'conv-1', version: 1, schemaVersion: 1, summarizerVersion: 'v',
      status: 'current', coveredThroughMessageId: 'm1', sourceHash: 'h',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [], scopedMemories: [bucket],
      },
    }, null);

    const row = await repo.loadRollingSummary('conv-1');
    expect(row?.state.scopedMemories).toEqual([bucket]);
  });

  // A3-c：markSummaryFailed 必须是 UPSERT——新会话第一次维护就失败时压根还没有摘要行，
  // 老的 UPDATE 版本是彻底的空操作，失败信号（UI 降级提示）就此丢失。
  it('markSummaryFailed 对无摘要行的会话 UPSERT 出一行 failed', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    expect(await repo.loadRollingSummary('conv-1')).toBeNull();

    await summaryStore.markSummaryFailed('conv-1');
    const row = await repo.loadRollingSummary('conv-1');
    expect(row?.status).toBe('failed');
    // version=0 + 空 state：后续维护读到它走增量路径，新版本为 1，与「从未有过摘要」一致
    expect(row?.version).toBe(0);
    expect(row?.state.constraints).toEqual([]);
  });

  it('markSummaryFailed 对已有行只改 status，不动 version/state', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    await summaryStore.saveRollingSummary({
      conversationId: 'conv-1', version: 5, schemaVersion: 1, summarizerVersion: 'v',
      status: 'current', coveredThroughMessageId: 'm9', sourceHash: 'h',
      state: {
        userProvidedContext: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
        constraints: [{
          type: 'language', value: '用中文', scope: 'conversation',
          sourceMessageId: 'm1', status: 'active',
        }],
      },
    }, null);

    await summaryStore.markSummaryFailed('conv-1');
    const row = await repo.loadRollingSummary('conv-1');
    expect(row?.status).toBe('failed');
    expect(row?.version).toBe(5);
    expect(row?.coveredThroughMessageId).toBe('m9');
    expect(row?.state.constraints).toHaveLength(1);
  });

  // 发现7（saveMessage stale 标记范围过宽）：同 id 幂等重写完全相同的内容是空操作
  // （「重新回答」路径会这样重写 user 消息），不该连带触发全会话摘要失效。
  it('同 id 同内容重写（幂等）不标记摘要 stale；同 id 异内容才标记', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    await conversationStore.saveMessage('conv-1', 'user', '原文', 'm1', ISO);
    await summaryStore.saveRollingSummary({
      conversationId: 'conv-1', version: 1, schemaVersion: 1, summarizerVersion: 'v',
      status: 'current', coveredThroughMessageId: 'm1', sourceHash: 'h',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [] },
    }, null);

    // 同 id 同内容重写：空操作，不应标 stale
    await conversationStore.saveMessage('conv-1', 'user', '原文', 'm1', ISO);
    expect((await repo.loadRollingSummary('conv-1'))?.status).toBe('current');

    // 同 id 异内容重写：内容确实变化，才标 stale
    await conversationStore.saveMessage('conv-1', 'user', '改过的内容', 'm1', ISO);
    expect((await repo.loadRollingSummary('conv-1'))?.status).toBe('stale');
  });

  // 问题5（重新回答污染记忆）：appEntry「重新回答」复用同一对 user/assistant id 重出，
  // 靠 saveMessage 的按 id upsert 覆盖，不应在 agent_messages 里累积新消息。
  it('同一对 turnIds 落两次 user/assistant 后，会话内仍只有一对消息且内容为最新', async () => {
    await conversationStore.createConversation({ id: 'conv-1' });
    await conversationStore.saveMessage('conv-1', 'user', '问题', 'u1', ISO);
    await conversationStore.saveMessage('conv-1', 'assistant', '第一次回答', 'a1', ISO);
    // 「重新回答」：user 内容不变（幂等重写），assistant 覆盖为新结果
    await conversationStore.saveMessage('conv-1', 'user', '问题', 'u1', ISO);
    await conversationStore.saveMessage('conv-1', 'assistant', '重新生成的回答', 'a1', ISO);

    const turns = await conversationStore.loadRecentTurns('conv-1');
    expect(turns.map(t => t.messageId)).toEqual(['u1', 'a1']);
    expect(turns.map(t => t.content)).toEqual(['问题', '重新生成的回答']);
  });

  it('旧 summary schema 的行读出即为 stale，不按当前语义注入', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    await summaryStore.saveRollingSummary({
      conversationId: 'conv-1', version: 1, schemaVersion: 999, summarizerVersion: 'v',
      status: 'current', coveredThroughMessageId: 'm1', sourceHash: 'h',
      state: { userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [] },
    }, null);
    expect((await repo.loadRollingSummary('conv-1'))?.status).toBe('stale');
  });

  it('删会话显式清空全部派生数据，含无 FK 的 task 侧表（不留孤儿）', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    const task = { ...frozenTask('t-del') };
    task.request.conversationId = 'conv-1';
    await repo.saveTask(task);
    await conversationStore.saveMessage('conv-1', 'user', 'x', 'm1', ISO);
    const agentId = operationId('t-del', 'agent');
    await repo.claimOperation(runningOp('t-del', 'research', agentId), false);
    await repo.saveTerminalState({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, taskId: 't-del', runId: 'r',
      kind: 'completed', completedAt: ISO,
    });

    await conversationStore.deleteConversation('conv-1');

    expect(await repo.loadTask('t-del')).toBeNull();
    expect(await conversationStore.loadRecentTurns('conv-1')).toEqual([]);
    expect(await repo.loadOperation(agentId)).toBeNull();
    expect(await repo.loadTerminalState('t-del')).toBeNull();
  });

  it('滚动摘要 round-trip', async () => {
    const repo = new SqlAgentRepository();
    await conversationStore.createConversation({ id: 'conv-1' });
    await summaryStore.saveRollingSummary({
      conversationId: 'conv-1', version: 2, schemaVersion: 1, summarizerVersion: 'v',
      status: 'current', coveredThroughMessageId: 'm2', sourceHash: 'h',
      state: { userProvidedContext: [], constraints: [], decisions: [],
        referents: [{ expression: '它', targetRef: 'm1', label: 'x', lastMentionMessageId: 'm1' }],
        priorAnswers: [], openThreads: [], corrections: [] },
    }, null);
    const loaded = await repo.loadRollingSummary('conv-1');
    expect(loaded?.version).toBe(2);
    expect(loaded?.state.referents[0].expression).toBe('它');
  });
});

describe('持久层不可用时的行为', () => {
  it('认领/写入必须明确失败，绝不返回 claimed 假装成功', async () => {
    holder.db = null; // 模拟非 Tauri 环境
    const repo = new SqlAgentRepository();
    const id = operationId('t1', 'agent');
    await expect(repo.claimOperation(runningOp('t1', 'research', id), false))
      .rejects.toThrow(AgentPersistenceUnavailableError);
    await expect(repo.saveTask(frozenTask('t1')))
      .rejects.toThrow(AgentPersistenceUnavailableError);
    await expect(repo.saveTerminalState({
      schemaVersion: AGENT_V2_SCHEMA_VERSION, taskId: 't1', runId: 'r',
      kind: 'completed', completedAt: ISO,
    })).rejects.toThrow(AgentPersistenceUnavailableError);
  });

  it('读路径仍降级为空（无记忆是合法状态，不阻塞提问）', async () => {
    holder.db = null;
    const repo = new SqlAgentRepository();
    expect(await repo.loadTask('t1')).toBeNull();
    expect(await conversationStore.loadRecentTurns('conv-1')).toEqual([]);
    expect(await repo.loadRollingSummary('conv-1')).toBeNull();
  });
});

describe('恢复平价：deriveRecoveryPlan 对 SqlAgentRepository', () => {
  it('agent(finalAnswer) 完成 → completing', async () => {
    const repo = new SqlAgentRepository();
    const task = frozenTask('t1');
    await repo.saveTask(task);

    const agentId = operationId('t1', 'agent');
    await repo.claimOperation(runningOp('t1', 'research', agentId), false);
    await repo.completeOperation(agentId, finalAnswer(), ISO);

    const plan = await deriveRecoveryPlan(repo, 't1');
    expect(plan.state).toBe('completing');
    expect(plan.outputRef).toBe(agentId);
  });

  it('无操作记录 → agent_running', async () => {
    const repo = new SqlAgentRepository();
    await repo.saveTask(frozenTask('t2'));
    const plan = await deriveRecoveryPlan(repo, 't2');
    expect(plan.state).toBe('agent_running');
  });
});
