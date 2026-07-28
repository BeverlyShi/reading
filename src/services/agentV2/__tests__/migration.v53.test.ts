/**
 * migration.v53.test.ts — 证据登记簿 / Transcript 持久化建表回归（BEV-370）
 *
 * 用 node:sqlite 直接驱动生产迁移代码 db.ts 的 MIGRATIONS + migrate()，覆盖：
 *  - AC-兼容：agent_research_sessions 旧 status 值（active/complete）与新值（answer_pending
 *    等）均可写入；非法值被 CHECK 拒。
 *  - AC-唯一：idx_agent_research_sessions_active 只放行同一 task 至多一条 active/answer_pending，
 *    终态（completed/blocked/...）多条不冲突。
 *  - AC-证据：agent_evidence 旧写入路径（question_id+relation 非空）与新写入路径
 *    （question_id/relation 皆 NULL + candidate_ref）都能写入；candidate_ref 唯一索引生效。
 *  - AC-新表：agent_research_transcript / agent_search_attempts / agent_search_candidates 就位。
 *  - AC-幂等：连跑两次 migrate() 版本停在最新。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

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
type FakeDb = ReturnType<typeof makeDb>;
const mig = (db: FakeDb) => migrate(db as unknown as Parameters<typeof migrate>[0]);

async function tableExists(db: FakeDb, name: string): Promise<boolean> {
  const rows = await db.select<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?", [name],
  );
  return rows.length > 0;
}
async function indexExists(db: FakeDb, name: string): Promise<boolean> {
  const rows = await db.select<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='index' AND name=?", [name],
  );
  return rows.length > 0;
}

async function insertConversation(db: FakeDb, id: string) {
  await db.execute(
    'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
    [id, null, null, 1000, 1000],
  );
}

async function insertSession(
  db: FakeDb,
  id: string,
  taskId: string,
  conversationId: string,
  status: string,
) {
  return db.execute(
    `INSERT INTO agent_research_sessions
       (research_session_id, task_id, conversation_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?)`,
    [id, taskId, conversationId, status, 1000, 1000],
  );
}

const NEW_TABLES = ['agent_research_transcript', 'agent_search_attempts', 'agent_search_candidates'];

describe('迁移 v53 · 证据登记簿 / Transcript 持久化建表', () => {
  it('AC-建表：全新库跑到最新版，三张新表 + 索引就位', async () => {
    const db = makeDb();
    await mig(db);
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(LATEST);
    for (const t of NEW_TABLES) expect(await tableExists(db, t), t).toBe(true);
    expect(await indexExists(db, 'idx_agent_research_sessions_active')).toBe(true);
    expect(await indexExists(db, 'idx_agent_evidence_candidate')).toBe(true);
    expect(await indexExists(db, 'idx_agent_search_attempts_session')).toBe(true);
    expect(await indexExists(db, 'idx_agent_search_candidates_result')).toBe(true);
  });

  it('AC-兼容：agent_research_sessions 旧 status 值（v1）与新值均可写入，非法值被拒', async () => {
    const db = makeDb();
    await mig(db);
    await insertConversation(db, 'conv-1');

    await expect(insertSession(db, 'rs-old-active', 't1', 'conv-1', 'active')).resolves.toBeTruthy();
    await expect(insertSession(db, 'rs-old-complete', 't2', 'conv-1', 'complete')).resolves.toBeTruthy();
    await expect(insertSession(db, 'rs-new-pending', 't3', 'conv-1', 'answer_pending')).resolves.toBeTruthy();
    await expect(insertSession(db, 'rs-new-partial', 't4', 'conv-1', 'partial')).resolves.toBeTruthy();

    await expect(insertSession(db, 'rs-bad', 't5', 'conv-1', 'bogus')).rejects.toThrow();
  });

  it('AC-唯一：同 task 两条 active/answer_pending 会话被唯一索引拒绝，终态多条不冲突', async () => {
    const db = makeDb();
    await mig(db);
    await insertConversation(db, 'conv-1');

    await insertSession(db, 'rs-1', 'task-x', 'conv-1', 'active');
    await expect(insertSession(db, 'rs-2', 'task-x', 'conv-1', 'answer_pending')).rejects.toThrow();

    // 终态互不冲突
    await insertSession(db, 'rs-3', 'task-y', 'conv-1', 'completed');
    await insertSession(db, 'rs-4', 'task-y', 'conv-1', 'blocked');
    const rows = await db.select<Array<{ n: number }>>(
      "SELECT COUNT(*) AS n FROM agent_research_sessions WHERE task_id = 'task-y'",
    );
    expect(rows[0].n).toBe(2);
  });

  it('AC-证据：question_id+relation 旧路径 与 candidate_ref 新路径均可写入', async () => {
    const db = makeDb();
    await mig(db);
    await insertConversation(db, 'conv-1');
    await insertSession(db, 'rs-1', 'task-1', 'conv-1', 'active');

    // v1 旧写入路径：question_id/relation 非空，candidate_ref 缺省
    await expect(db.execute(
      `INSERT INTO agent_evidence
         (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['e-old', 'rs-1', 'conv-1', 'q1', 'web', 'supports', '{}', 1000],
    )).resolves.toBeTruthy();

    // v2 新写入路径：question_id/relation 皆 NULL，candidate_ref 落地晋升占位
    await expect(db.execute(
      `INSERT INTO agent_evidence
         (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at, candidate_ref)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['e-new', 'rs-1', 'conv-1', null, 'book', null, '{}', 1000, 'cand-1'],
    )).resolves.toBeTruthy();

    // relation 非法值仍被拒
    await expect(db.execute(
      `INSERT INTO agent_evidence
         (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['e-bad', 'rs-1', 'conv-1', 'q1', 'web', 'bogus', '{}', 1000],
    )).rejects.toThrow();

    // candidate_ref 唯一索引生效
    await expect(db.execute(
      `INSERT INTO agent_evidence
         (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at, candidate_ref)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['e-dup', 'rs-1', 'conv-1', null, 'book', null, '{}', 1000, 'cand-1'],
    )).rejects.toThrow();
  });

  it('AC-新表：三张新表的行可以按预期约束写入', async () => {
    const db = makeDb();
    await mig(db);
    await insertConversation(db, 'conv-1');
    await insertSession(db, 'rs-1', 'task-1', 'conv-1', 'active');

    await db.execute(
      `INSERT INTO agent_research_transcript (research_session_id, turn_index, ordinal, kind, payload, created_at)
       VALUES (?,?,?,?,?,?)`,
      ['rs-1', 0, 0, 'assistant', '{}', 1000],
    );
    await db.execute(
      `INSERT INTO agent_search_attempts
         (action_id, research_session_id, turn_index, tool, query, query_fingerprint, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['act-1', 'rs-1', 0, 'search_books', 'q', 'q', 'running', 1000, 1000],
    );
    await expect(db.execute(
      `INSERT INTO agent_search_attempts
         (action_id, research_session_id, turn_index, tool, query, query_fingerprint, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['act-bad', 'rs-1', 0, 'search_books', 'q', 'q', 'bogus', 1000, 1000],
    )).rejects.toThrow();

    await db.execute(
      `INSERT INTO agent_search_candidates
         (candidate_ref, action_id, research_session_id, source_type, citable, snippet, source_facts, alias_ordinal, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['cand-1', 'act-1', 'rs-1', 'book', 1, 's', '{}', 1, 1000],
    );
    // UNIQUE(session, alias_ordinal) 生效
    await expect(db.execute(
      `INSERT INTO agent_search_candidates
         (candidate_ref, action_id, research_session_id, source_type, citable, snippet, source_facts, alias_ordinal, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['cand-2', 'act-1', 'rs-1', 'book', 1, 's', '{}', 1, 1000],
    )).rejects.toThrow();
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(LATEST);
  });
});
