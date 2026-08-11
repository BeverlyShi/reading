/**
 * migration.v68.test.ts — 跨主题连续时间线的会话键归并回归（B 块）
 *
 * 骨架同 migration.v54.test.ts：用 node:sqlite 直接驱动生产迁移代码 db.ts 的 MIGRATIONS +
 * migrate()，PRAGMA foreign_keys=ON 开着跑（验证迁移内部的 foreign_keys=OFF 包裹到位）。覆盖：
 *  - AC-列就位：ai_conversations 有 env / legacy_conversation_id，agent_messages 有
 *    legacy_conversation_id。
 *  - AC-归并：两个 project 会话 + 一个 book 会话的历史全部落到 'global:main'，条数不变、
 *    时间序不变，旧键原样留在 legacy_conversation_id 里。
 *  - AC-摘要清空：多份滚动摘要归并必撞主键，按设计整表清空交给维护链路重建。
 *  - AC-父行与悬空：agent_conversations 只剩 'global:main'，四张子表无悬空 conversation_id。
 *  - AC-幂等：连跑两次 migrate() 版本停在最新、数据不变。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;
const GLOBAL = 'global:main';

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

async function version(db: FakeDb): Promise<number> {
  const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
  return rows[0]?.version ?? -1;
}
async function columns(db: FakeDb, table: string): Promise<string[]> {
  const rows = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table})`);
  return rows.map(r => r.name);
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

/**
 * v67 状态下 seed 三个旧会话：project:p1 / project:p2 / book:b1。
 * ai_conversations 六条消息交错落在三个会话上（时间序刻意与会话分组不一致，验证归并后
 * 仍按 created_at 自然交错成一条时间线）；agent_* 每个会话各挂一套派生数据，其中滚动摘要
 * 三份（归并必撞主键的场景）。
 */
async function seedV67(db: FakeDb) {
  const messages: Array<[string, string, string, number]> = [
    ['m1', 'project:p1', 'user', 100],
    ['m2', 'project:p1', 'assistant', 200],
    ['m3', 'book:b1', 'user', 300],
    ['m4', 'project:p2', 'user', 400],
    ['m5', 'project:p2', 'assistant', 500],
    ['m6', 'book:b1', 'assistant', 600],
  ];
  for (const [id, conv, role, ts] of messages) {
    await db.execute(
      'INSERT INTO ai_conversations (id, conversation_id, role, content, created_at) VALUES (?,?,?,?,?)',
      [id, conv, role, `${id} 的内容`, ts],
    );
  }

  for (const [id, kind, scopeId] of [
    ['project:p1', 'project', 'p1'],
    ['project:p2', 'project', 'p2'],
    ['book:b1', 'book', 'b1'],
  ]) {
    await db.execute(
      'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
      [id, kind, scopeId, 1000, 1000],
    );
    await db.execute(
      'INSERT INTO agent_messages (id, conversation_id, role, content, created_at) VALUES (?,?,?,?,?)',
      [`am-${id}`, id, 'user', '你好', 1000],
    );
    await db.execute(
      'INSERT INTO agent_tasks (task_id, run_id, conversation_id, request, contract, created_at) VALUES (?,?,?,?,?,?)',
      [`task-${id}`, `run-${id}`, id, '{}', '{}', 1000],
    );
    await db.execute(
      `INSERT INTO agent_research_sessions (research_session_id, task_id, conversation_id, status, created_at, updated_at)
       VALUES (?,?,?,?,?,?)`,
      [`rs-${id}`, `task-${id}`, id, 'active', 1000, 1000],
    );
    await db.execute(
      `INSERT INTO agent_evidence (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [`ae-${id}`, `rs-${id}`, id, 'q1', 'book', 'supports', '{}', 1000],
    );
    await db.execute(
      `INSERT INTO agent_rolling_summaries
         (conversation_id, version, summary_schema_version, summarizer_version, status,
          covered_through_message_id, source_hash, state, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, 1, 1, 'v1', 'current', `am-${id}`, 'h', '{}', 1000],
    );
  }
}

describe('迁移 v68 · 跨主题连续时间线（project:/book: → global:main）', () => {
  it('AC-列就位：全新库跑到最新版，留痕三列就位', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const aiCols = await columns(db, 'ai_conversations');
    expect(aiCols).toContain('env');
    expect(aiCols).toContain('legacy_conversation_id');
    expect(await columns(db, 'agent_messages')).toContain('legacy_conversation_id');
  });

  it('AC-归并：两个 project 会话 + 一个 book 会话的历史全部落到 global:main，条数与时间序不变，旧键留证', async () => {
    const db = makeDb();
    await applyUpTo(db, 67);
    await seedV67(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const rows = await db.select<Array<{ id: string; conversation_id: string; legacy_conversation_id: string; created_at: number }>>(
      'SELECT id, conversation_id, legacy_conversation_id, created_at FROM ai_conversations ORDER BY created_at ASC',
    );
    // 零丢失 + 时间序即一条连续时间线
    expect(rows.map(r => r.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    expect(rows.every(r => r.conversation_id === GLOBAL)).toBe(true);
    // 旧键原样备份（迁移留证）
    expect(rows.find(r => r.id === 'm3')?.legacy_conversation_id).toBe('book:b1');
    expect(rows.find(r => r.id === 'm4')?.legacy_conversation_id).toBe('project:p2');
    // env 不回填：旧消息没有环境留痕，UI 据此不冒假分隔线
    const envs = await db.select<Array<{ env: string | null }>>('SELECT env FROM ai_conversations');
    expect(envs.every(r => r.env === null)).toBe(true);
  });

  it('AC-agent 侧：四张子表全部重挂 global:main（agent_messages 留证），摘要整表清空', async () => {
    const db = makeDb();
    await applyUpTo(db, 67);
    await seedV67(db);

    await mig(db);

    for (const table of ['agent_messages', 'agent_tasks', 'agent_research_sessions', 'agent_evidence']) {
      const rows = await db.select<Array<{ conversation_id: string }>>(`SELECT conversation_id FROM ${table}`);
      expect(rows.length, table).toBe(3);
      expect(rows.every(r => r.conversation_id === GLOBAL), table).toBe(true);
    }
    const legacy = await db.select<Array<{ legacy_conversation_id: string }>>(
      'SELECT legacy_conversation_id FROM agent_messages ORDER BY legacy_conversation_id',
    );
    expect(legacy.map(r => r.legacy_conversation_id)).toEqual(['book:b1', 'project:p1', 'project:p2']);

    // 摘要清空：N 份归并必撞主键，交给维护链路按新会话原文重建（设计决定，见迁移注释）
    const [summaries] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM agent_rolling_summaries');
    expect(summaries.n).toBe(0);
  });

  it('AC-父行与悬空：agent_conversations 只剩 global:main，子表无悬空外键', async () => {
    const db = makeDb();
    await applyUpTo(db, 67);
    await seedV67(db);

    await mig(db);

    const convs = await db.select<Array<{ id: string; scope_kind: string | null; scope_id: string | null }>>(
      'SELECT id, scope_kind, scope_id FROM agent_conversations',
    );
    expect(convs).toEqual([{ id: GLOBAL, scope_kind: null, scope_id: null }]);

    for (const table of ['agent_messages', 'agent_research_sessions', 'agent_evidence']) {
      const [orphans] = await db.select<Array<{ n: number }>>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE conversation_id IS NOT NULL
           AND conversation_id NOT IN (SELECT id FROM agent_conversations)`,
      );
      expect(orphans.n, table).toBe(0);
    }
    // FK 仍然有效：删掉唯一父行，子表随 ON DELETE CASCADE 清空（agent_tasks 无 FK，不级联）
    await db.execute('DELETE FROM agent_conversations WHERE id = ?', [GLOBAL]);
    for (const table of ['agent_messages', 'agent_research_sessions', 'agent_evidence']) {
      const [r] = await db.select<Array<{ n: number }>>(`SELECT COUNT(*) AS n FROM ${table}`);
      expect(r.n, table).toBe(0);
    }
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、数据不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 67);
    await seedV67(db);
    await mig(db);
    const before = await db.select('SELECT * FROM ai_conversations ORDER BY id');
    const beforeConvs = await db.select('SELECT * FROM agent_conversations ORDER BY id');

    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM ai_conversations ORDER BY id')).toEqual(before);
    expect(await db.select('SELECT * FROM agent_conversations ORDER BY id')).toEqual(beforeConvs);
  });
});
