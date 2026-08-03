/**
 * migration.v61.test.ts — agent_research_sessions.status 遗留值 'complete' 清洗回归（P2-9）
 *
 * 用 node:sqlite 直接驱动生产迁移代码 db.ts 的 MIGRATIONS + migrate()，覆盖：
 *  - AC-清洗：v60 状态下 seed 的 'complete' 行迁移后变为 'completed'。
 *  - AC-不误伤：其余状态值（active/answer_pending/completed/partial/blocked/cancelled）原样保留。
 *  - AC-幂等：连跑两次 migrate() 版本停在最新、不报错。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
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

async function version(db: FakeDb): Promise<number> {
  const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
  return rows[0]?.version ?? -1;
}
async function applyUpTo(db: FakeDb, target: number) {
  await db.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)');
  await db.execute('INSERT INTO schema_version VALUES (0)');
  for (const m of MIGRATIONS) {
    if (m.version <= target) {
      await db.execute(m.sql);
      await db.execute('UPDATE schema_version SET version = ?', [m.version]);
    }
  }
}
async function insertConversation(db: FakeDb, id: string) {
  await db.execute(
    'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
    [id, null, null, 1000, 1000],
  );
}
async function insertSession(db: FakeDb, id: string, taskId: string, conversationId: string, status: string) {
  return db.execute(
    `INSERT INTO agent_research_sessions
       (research_session_id, task_id, conversation_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?)`,
    [id, taskId, conversationId, status, 1000, 1000],
  );
}
async function statusOf(db: FakeDb, id: string): Promise<string> {
  const rows = await db.select<Array<{ status: string }>>(
    'SELECT status FROM agent_research_sessions WHERE research_session_id = ?', [id],
  );
  return rows[0]?.status;
}

describe("迁移 v61 · agent_research_sessions.status 遗留值 'complete' 清洗", () => {
  it("AC-清洗：v60 状态下 seed 的 'complete' 行迁移后变为 'completed'", async () => {
    const db = makeDb();
    await applyUpTo(db, 60);
    await insertConversation(db, 'conv-1');
    await insertSession(db, 'rs-legacy', 'task-legacy', 'conv-1', 'complete');

    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await statusOf(db, 'rs-legacy')).toBe('completed');
  });

  it('AC-不误伤：其余状态值原样保留', async () => {
    const db = makeDb();
    await applyUpTo(db, 60);
    await insertConversation(db, 'conv-1');
    const untouched = ['active', 'answer_pending', 'completed', 'partial', 'blocked', 'cancelled'];
    for (const [i, status] of untouched.entries()) {
      await insertSession(db, `rs-${i}`, `task-${i}`, 'conv-1', status);
    }

    await mig(db);

    for (const [i, status] of untouched.entries()) {
      expect(await statusOf(db, `rs-${i}`)).toBe(status);
    }
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});
