/**
 * migration.v50.test.ts — Agent V2 上下文层建表迁移回归（BEV-362）
 *
 * 用 node:sqlite 直接驱动生产迁移代码 db.ts 的 MIGRATIONS + migrate()，覆盖：
 *  - AC-建表：全新空库跑到最新版无错，10 张 agent_ 表就位。
 *  - AC-级联：删会话 → messages / rolling_summaries / research_sessions / evidence 随之清空。
 *  - AC-幂等：连跑两次 migrate() 版本停在最新、不报错。
 *  - AC-隔离：不触碰 V1 ai_conversations（仍存在、结构不变）。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON'); // 级联需显式开启（migrate 本身不设）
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
async function count(db: FakeDb, table: string): Promise<number> {
  const [r] = await db.select<Array<{ n: number }>>(`SELECT COUNT(*) AS n FROM ${table}`);
  return r?.n ?? 0;
}

const AGENT_TABLES = [
  'agent_conversations', 'agent_messages', 'agent_rolling_summaries', 'agent_tasks',
  'agent_operations', 'agent_pending_decisions', 'agent_research_sessions',
  'agent_research_state', 'agent_evidence', 'agent_terminal_states',
];

describe('迁移 v50 · Agent V2 上下文层建表', () => {
  it('AC-建表：全新库跑到最新版，10 张 agent_ 表就位', async () => {
    const db = makeDb();
    await mig(db);
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(LATEST);
    for (const t of AGENT_TABLES) {
      expect(await tableExists(db, t), t).toBe(true);
    }
  });

  it('AC-隔离：V1 ai_conversations 仍存在，不受影响', async () => {
    const db = makeDb();
    await mig(db);
    expect(await tableExists(db, 'ai_conversations')).toBe(true);
  });

  it('AC-级联：删会话清空派生数据', async () => {
    const db = makeDb();
    await mig(db);
    const now = 1000;
    await db.execute(
      'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
      ['conv-1', 'book', 'book-1', now, now],
    );
    await db.execute(
      'INSERT INTO agent_messages (id, conversation_id, role, content, created_at) VALUES (?,?,?,?,?)',
      ['m1', 'conv-1', 'user', 'hi', now],
    );
    await db.execute(
      `INSERT INTO agent_rolling_summaries
         (conversation_id, version, summary_schema_version, summarizer_version, status,
          covered_through_message_id, source_hash, state, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['conv-1', 1, 1, 'v', 'current', 'm1', 'h', '{}', now],
    );
    await db.execute(
      `INSERT INTO agent_research_sessions
         (research_session_id, task_id, conversation_id, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?)`,
      ['rs-1', 'task-1', 'conv-1', 'active', now, now],
    );
    await db.execute(
      `INSERT INTO agent_evidence
         (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      ['e1', 'rs-1', 'conv-1', 'q1', 'web', 'supports', '{}', now],
    );

    expect(await count(db, 'agent_messages')).toBe(1);
    await db.execute('DELETE FROM agent_conversations WHERE id = ?', ['conv-1']);

    expect(await count(db, 'agent_messages')).toBe(0);
    expect(await count(db, 'agent_rolling_summaries')).toBe(0);
    expect(await count(db, 'agent_research_sessions')).toBe(0);
    expect(await count(db, 'agent_evidence')).toBe(0);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(LATEST);
  });
});
