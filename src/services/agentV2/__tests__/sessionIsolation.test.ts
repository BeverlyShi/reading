/**
 * sessionIsolation.test.ts — 多 Session 数据层（上下文架构 阶段 3）
 *
 * 沿用 persistence.test.ts 的建库夹具（node:sqlite + 真实迁移），验证 Session 是真隔离的：
 * 消息与摘要各归各的会话、删一个 Session 不伤另一个；并覆盖 Session 元数据（列表排序、
 * 默认 Session 幂等补齐）与当前 Session 切换。
 *
 * 隔离本身靠的是「sessionId 就是 conversation_id」这条既有分表口径——测试盯的是这条口径
 * 在阶段 3 之后仍然成立，而不是新写了什么过滤逻辑。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
  createSession,
  ensureDefaultSession,
  listSessions,
  renameSession,
  sessionExists,
  touchSession,
} from '../persistence/sessionStore';
import {
  activeSessionId,
  resetActiveSession,
  setActiveSessionId,
} from '../session/activeSession';
import { activeConversationKey, DEFAULT_SESSION_ID } from '../../conversationKey';
import type { RollingSummary } from '../protocol';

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

const ISO = '2026-08-12T00:00:00.000Z';

function summaryOf(conversationId: string, note: string): RollingSummary {
  return {
    conversationId, version: 1, schemaVersion: 1, summarizerVersion: 'v',
    status: 'current', coveredThroughMessageId: 'm1', sourceHash: 'h',
    state: {
      userProvidedContext: [], constraints: [], decisions: [], referents: [],
      priorAnswers: [], corrections: [],
      openThreads: [{ text: note, sourceMessageId: 'm1', status: 'open' }],
    },
  };
}

beforeEach(async () => {
  const db = makeDb();
  await migrate(db as unknown as Parameters<typeof migrate>[0]);
  holder.db = db;
  resetActiveSession();
});

afterEach(() => {
  resetActiveSession();
});

describe('Session 隔离', () => {
  it('消息只属于自己的 Session，另一个 Session 一条也读不到', async () => {
    await createSession({ id: 'sess-a', title: 'A' });
    await createSession({ id: 'sess-b', title: 'B' });
    await conversationStore.saveMessage('sess-a', 'user', 'A 的问题', 'a1', ISO);
    await conversationStore.saveMessage('sess-a', 'assistant', 'A 的回答', 'a2', ISO);
    await conversationStore.saveMessage('sess-b', 'user', 'B 的问题', 'b1', ISO);

    const turnsA = await conversationStore.loadRecentTurns('sess-a');
    expect(turnsA.map(t => t.content)).toEqual(['A 的问题', 'A 的回答']);
    const turnsB = await conversationStore.loadRecentTurns('sess-b');
    expect(turnsB.map(t => t.content)).toEqual(['B 的问题']);
  });

  it('摘要一 Session 一份：给 A 存的摘要在 B 读出 null', async () => {
    await createSession({ id: 'sess-a' });
    await createSession({ id: 'sess-b' });
    await summaryStore.saveRollingSummary(summaryOf('sess-a', 'A 的未决线索'), null);

    const loadedA = await summaryStore.loadRollingSummary('sess-a');
    expect(loadedA?.state.openThreads[0].text).toBe('A 的未决线索');
    expect(await summaryStore.loadRollingSummary('sess-b')).toBeNull();
  });

  it('删掉 A 之后，B 的消息与摘要都还在', async () => {
    await createSession({ id: 'sess-a' });
    await createSession({ id: 'sess-b' });
    await conversationStore.saveMessage('sess-a', 'user', 'A 的问题', 'a1', ISO);
    await conversationStore.saveMessage('sess-b', 'user', 'B 的问题', 'b1', ISO);
    await summaryStore.saveRollingSummary(summaryOf('sess-a', 'A 的线索'), null);
    await summaryStore.saveRollingSummary(summaryOf('sess-b', 'B 的线索'), null);

    await conversationStore.deleteConversation('sess-a');

    expect(await conversationStore.loadRecentTurns('sess-a')).toEqual([]);
    expect(await summaryStore.loadRollingSummary('sess-a')).toBeNull();
    expect((await conversationStore.loadRecentTurns('sess-b')).map(t => t.content)).toEqual(['B 的问题']);
    expect((await summaryStore.loadRollingSummary('sess-b'))?.state.openThreads[0].text).toBe('B 的线索');
    expect(await sessionExists('sess-b')).toBe(true);
  });
});

describe('Session 元数据', () => {
  // 迁移 v68 建库时就写了默认 Session 那一行，它的活跃时间取的是建库时刻（真实 now），
  // 与本用例的固定时间戳没有稳定先后——只断言新建的两条之间的相对次序。
  it('列表按最近活跃倒序；touch 过的排到最前', async () => {
    await createSession({ id: 'sess-a', title: 'A' });
    await createSession({ id: 'sess-b', title: 'B' });
    await touchSession('sess-a', '2026-08-12T10:00:00.000Z');
    await touchSession('sess-b', '2026-08-12T09:00:00.000Z');
    const idsOf = async () =>
      (await listSessions()).filter(s => s.id !== DEFAULT_SESSION_ID);

    expect((await idsOf()).map(s => s.id)).toEqual(['sess-a', 'sess-b']);

    await touchSession('sess-b', '2026-08-12T11:00:00.000Z');
    const after = await idsOf();
    expect(after.map(s => s.id)).toEqual(['sess-b', 'sess-a']);
    expect(after[0].title).toBe('B');
    expect(after[0].lastActiveAt).toBe('2026-08-12T11:00:00.000Z');
  });

  it('ensureDefaultSession 幂等：连调两次只有一行，标题为「默认会话」', async () => {
    await ensureDefaultSession();
    await ensureDefaultSession();

    const sessions = await listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].id).toBe(DEFAULT_SESSION_ID);
    expect(sessions[0].title).toBe('默认会话');
  });

  // v70 之前就存在的行（v68 收敛出来的 'global:main'）title/last_active_at 都是 NULL，
  // 补齐只填空位，绝不覆盖用户改过的标题。
  it('存量行由 ensureDefaultSession 补齐；已有标题不被覆盖', async () => {
    await conversationStore.createConversation({ id: DEFAULT_SESSION_ID });
    await ensureDefaultSession();
    expect((await listSessions())[0].title).toBe('默认会话');

    await renameSession(DEFAULT_SESSION_ID, '我的主线');
    await ensureDefaultSession();
    expect((await listSessions())[0].title).toBe('我的主线');
  });

  it('sessionExists 对不存在的 id 返回 false', async () => {
    await ensureDefaultSession();
    expect(await sessionExists(DEFAULT_SESSION_ID)).toBe(true);
    expect(await sessionExists('sess-不存在')).toBe(false);
  });

  // 「查不到」与「查不了」必须分得开：一次瞬时锁冲突若被当成「会话已经没了」，
  // 断点恢复会把一个会话行明明健在的任务永久跳过（见 appResume.ts）
  it('DB 不可用 / 读抛错时返回 unknown，而不是谎报不存在', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = makeDb();
    broken.select = async () => { throw new Error('database is locked'); };
    holder.db = broken;
    expect(await sessionExists(DEFAULT_SESSION_ID)).toBe('unknown');

    holder.db = null;
    expect(await sessionExists(DEFAULT_SESSION_ID)).toBe('unknown');
    // 空 id 是「确定查不到」，不算查不了
    expect(await sessionExists('')).toBe(false);
    warn.mockRestore();
  });
});

describe('当前 Session 切换', () => {
  it('setActiveSessionId 之后会话键跟着变，reset 回到默认', () => {
    expect(activeConversationKey()).toBe(DEFAULT_SESSION_ID);

    setActiveSessionId('sess-b');
    expect(activeSessionId()).toBe('sess-b');
    expect(activeConversationKey()).toBe('sess-b');

    resetActiveSession();
    expect(activeConversationKey()).toBe(DEFAULT_SESSION_ID);
  });
});
