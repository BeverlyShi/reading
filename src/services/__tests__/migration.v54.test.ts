/**
 * migration.v54.test.ts — 统一研究会话会话键迁移回归（BEV-368）
 *
 * 用 node:sqlite 直接驱动生产迁移代码 db.ts 的 MIGRATIONS + migrate()，覆盖：
 *  - AC-列就位：全新空库跑到最新版无错，ai_conversations/chat_evidence/chat_evidence_conflicts
 *    的会话键列已改名 conversation_id（book_id / conversation_book_id 不再存在）。
 *  - AC-回填·项目归并：同项目下两本书的旧对话合并到同一 project:项目id 会话。
 *  - AC-回填·多项目最早：一本书属于多个项目时，归到 added_at 最早的那个。
 *  - AC-回填·散书兜底：不属于任何项目的书，落 book:书id。
 *  - AC-账本合并去重：同项目下两本书各自 e_id=1 的证据归并后按主键去重，不报错。
 *  - AC-agent 唯一匹配：topic:项目名 唯一匹配项目名时，agent_* 六表全部迁到 project:项目id，
 *    scope_kind/scope_id 同步；FK 级联关系随新键继续生效。
 *  - AC-agent 不迁移：项目名重名 / 项目已删 的旧 topic: 会话保持原键不动；book: 前缀零迁移。
 *  - AC-幂等：连跑两次 migrate() 版本停在最新、结构与数据不变。
 *
 * 注：v68（跨主题连续时间线）之后所有会话键会被再次归并成 'global:main'，凡断言 v54 自身
 * 回填口径（project:/book:）的用例改用 applyOnly(db, 54) 停在 54 上，不再跑到最新版。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON'); // 验证迁移内部 foreign_keys=OFF 包裹是否到位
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
/**
 * 只跑指定版本的那一条迁移。v68（跨主题连续时间线）会把所有会话键再次归并成 'global:main'，
 * 跑到最新版就看不见 v54 自己的回填口径了——凡是断言「归并到 project:/book:」的用例必须
 * 停在 54 上；不涉及会话键的用例（列就位 / 账本去重 / 幂等）继续跑全量迁移。
 */
async function applyOnly(db: FakeDb, target: number) {
  const migration = MIGRATIONS.find(m => m.version === target);
  if (!migration) throw new Error(`缺少迁移 v${target}`);
  await db.execute(migration.sql);
  await db.execute('UPDATE schema_version SET version = ?', [target]);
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
 * v53 状态下 seed 一套真机同形的存量数据：
 *  - 三本书：bookA/bookB 同属项目「主题甲」，bookD 同时属于「主题甲」（较晚加入）与「项目X」
 *    （较早加入），bookC 不属于任何项目（散书）。
 *  - ai_conversations：4 条历史消息，一书一条，覆盖归并 / 多项目择早 / 散书兜底三种回填口径。
 *  - chat_evidence：bookA/bookB 各自的 e_id=1 证据（归并后撞主键，验证去重不报错）+ bookC 的
 *    e_id=1（无冲突，正常留存）。chat_evidence_conflicts：bookA 一条冲突关系。
 *  - agent_conversations：conv-ok（topic:主题甲，唯一匹配）/ conv-dup（topic:重名主题，两个
 *    项目重名不迁移）/ conv-gone（topic:已删除主题，无匹配项目不迁移）/ conv-book（book:bookC，
 *    零迁移）。conv-ok 挂了 agent_messages/tasks/evidence/research_sessions/rolling_summaries
 *    各一行，验证六表同步迁移且 FK 级联在新键下继续生效。
 */
async function seedV53(db: FakeDb) {
  for (const [id, title] of [['bookA', 'A书'], ['bookB', 'B书'], ['bookC', 'C书'], ['bookD', 'D书']]) {
    await db.execute(
      'INSERT INTO books (id, file_path, title, author, language, format, created_at) VALUES (?,?,?,?,?,?,?)',
      [id, `/tmp/${id}.epub`, title, '作者', 'zh', 'epub', 900],
    );
  }

  await db.execute(
    'INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)',
    ['proj-1', '主题甲', 1000, 1000],
  );
  await db.execute(
    'INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)',
    ['proj-x', '项目X', 1000, 1000],
  );
  await db.execute(
    'INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)',
    ['proj-dup-a', '重名主题', 1000, 1000],
  );
  await db.execute(
    'INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)',
    ['proj-dup-b', '重名主题', 1000, 1000],
  );

  await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['proj-1', 'bookA', 1000]);
  await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['proj-1', 'bookB', 2000]);
  // bookD：先加入 proj-x（更早），后加入 proj-1（更晚）→ 应归到 proj-x
  await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['proj-x', 'bookD', 500]);
  await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['proj-1', 'bookD', 3000]);

  // ai_conversations（v53 形态：book_id 列）
  await db.execute(
    'INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?,?,?,?,?)',
    ['msg-A', 'bookA', 'user', 'A 的提问', 100],
  );
  await db.execute(
    'INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?,?,?,?,?)',
    ['msg-B', 'bookB', 'assistant', 'B 的回答', 200],
  );
  await db.execute(
    'INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?,?,?,?,?)',
    ['msg-C', 'bookC', 'user', 'C 的提问（散书）', 300],
  );
  await db.execute(
    'INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?,?,?,?,?)',
    ['msg-D', 'bookD', 'user', 'D 的提问（多项目）', 400],
  );

  // chat_evidence / chat_evidence_conflicts（v53 形态：conversation_book_id 列）
  await db.execute(
    `INSERT INTO chat_evidence (conversation_book_id, e_id, chunk_id, source_index, quote, supports, cfi_start, cfi_end, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    ['bookA', 1, 'chunk-A1', 0, 'A 的引文', '[]', '', '', 100],
  );
  await db.execute(
    `INSERT INTO chat_evidence (conversation_book_id, e_id, chunk_id, source_index, quote, supports, cfi_start, cfi_end, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    ['bookB', 1, 'chunk-B1', 0, 'B 的引文（撞 e_id）', '[]', '', '', 200],
  );
  await db.execute(
    `INSERT INTO chat_evidence (conversation_book_id, e_id, chunk_id, source_index, quote, supports, cfi_start, cfi_end, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    ['bookC', 1, 'chunk-C1', 0, 'C 的引文（散书）', '[]', '', '', 300],
  );
  await db.execute(
    'INSERT INTO chat_evidence_conflicts (conversation_book_id, a, b, note) VALUES (?,?,?,?)',
    ['bookA', 1, 2, 'A 冲突'],
  );

  // agent_conversations 四种场景 + conv-ok 挂全量派生数据
  await db.execute(
    'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
    ['topic:主题甲', 'topic', '主题甲', 1000, 1000],
  );
  await db.execute(
    'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
    ['topic:重名主题', 'topic', '重名主题', 1000, 1000],
  );
  await db.execute(
    'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
    ['topic:已删除主题', 'topic', '已删除主题', 1000, 1000],
  );
  await db.execute(
    'INSERT INTO agent_conversations (id, scope_kind, scope_id, created_at, updated_at) VALUES (?,?,?,?,?)',
    ['book:bookC', 'book', 'bookC', 1000, 1000],
  );

  await db.execute(
    'INSERT INTO agent_messages (id, conversation_id, role, content, created_at) VALUES (?,?,?,?,?)',
    ['am-1', 'topic:主题甲', 'user', '你好', 1000],
  );
  await db.execute(
    'INSERT INTO agent_tasks (task_id, run_id, conversation_id, request, contract, created_at) VALUES (?,?,?,?,?,?)',
    ['task-1', 'run-1', 'topic:主题甲', '{}', '{}', 1000],
  );
  await db.execute(
    `INSERT INTO agent_research_sessions (research_session_id, task_id, conversation_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?)`,
    ['rs-1', 'task-1', 'topic:主题甲', 'active', 1000, 1000],
  );
  await db.execute(
    `INSERT INTO agent_evidence (id, research_session_id, conversation_id, question_id, source_type, relation, payload, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    ['ae-1', 'rs-1', 'topic:主题甲', 'q1', 'book', 'supports', '{}', 1000],
  );
  await db.execute(
    `INSERT INTO agent_rolling_summaries
       (conversation_id, version, summary_schema_version, summarizer_version, status,
        covered_through_message_id, source_hash, state, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    ['topic:主题甲', 1, 1, 'v1', 'current', 'am-1', 'h', '{}', 1000],
  );
}

describe('迁移 v54 · 统一研究会话会话键（book_id/topic:主题名 → conversationKeyFor）', () => {
  it('AC-列就位：全新库跑到最新版，会话键列已改名', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const aiCols = await columns(db, 'ai_conversations');
    expect(aiCols).toContain('conversation_id');
    expect(aiCols).not.toContain('book_id');

    const evCols = await columns(db, 'chat_evidence');
    expect(evCols).toContain('conversation_id');
    expect(evCols).not.toContain('conversation_book_id');

    const cfCols = await columns(db, 'chat_evidence_conflicts');
    expect(cfCols).toContain('conversation_id');
    expect(cfCols).not.toContain('conversation_book_id');
  });

  it('AC-回填：项目归并 / 多项目择早 / 散书兜底，零丢失', async () => {
    const db = makeDb();
    await applyUpTo(db, 53);
    await seedV53(db);

    await applyOnly(db, 54);

    const rows = await db.select<Array<{ id: string; conversation_id: string }>>(
      'SELECT id, conversation_id FROM ai_conversations ORDER BY id',
    );
    const byId = new Map(rows.map(r => [r.id, r.conversation_id]));
    // 归并：bookA/bookB 同属 proj-1 → 同一会话
    expect(byId.get('msg-A')).toBe('project:proj-1');
    expect(byId.get('msg-B')).toBe('project:proj-1');
    // 散书兜底
    expect(byId.get('msg-C')).toBe('book:bookC');
    // 多项目择早：bookD 属于 proj-x（500）与 proj-1（3000）→ 归到 proj-x
    expect(byId.get('msg-D')).toBe('project:proj-x');

    // 零丢失：4 条历史消息全在
    expect(rows.length).toBe(4);
  });

  it('AC-账本合并去重：同项目两本书撞 e_id 不报错，各自不冲突的证据都留存', async () => {
    const db = makeDb();
    await applyUpTo(db, 53);
    await seedV53(db);

    await mig(db);

    const proj1Evidence = await db.select<Array<{ e_id: number; chunk_id: string }>>(
      "SELECT e_id, chunk_id FROM chat_evidence WHERE conversation_id = 'project:proj-1'",
    );
    // bookA/bookB 归并后撞 (project:proj-1, e_id=1) 主键，INSERT OR IGNORE 只留一条
    expect(proj1Evidence.length).toBe(1);
    expect(['chunk-A1', 'chunk-B1']).toContain(proj1Evidence[0].chunk_id);

    const bookCEvidence = await db.select<Array<{ e_id: number }>>(
      "SELECT e_id FROM chat_evidence WHERE conversation_id = 'book:bookC'",
    );
    expect(bookCEvidence.length).toBe(1);

    const conflicts = await db.select<Array<{ conversation_id: string; a: number; b: number }>>(
      'SELECT conversation_id, a, b FROM chat_evidence_conflicts',
    );
    expect(conflicts).toEqual([{ conversation_id: 'project:proj-1', a: 1, b: 2 }]);
  });

  it('AC-agent 唯一匹配：topic:项目名 迁到 project:项目id，六表同步 + FK 级联在新键下继续生效', async () => {
    const db = makeDb();
    await applyUpTo(db, 53);
    await seedV53(db);

    await applyOnly(db, 54);

    const conv = await db.select<Array<{ id: string; scope_kind: string; scope_id: string }>>(
      "SELECT id, scope_kind, scope_id FROM agent_conversations WHERE scope_id = 'proj-1' OR id = 'project:proj-1'",
    );
    expect(conv).toEqual([{ id: 'project:proj-1', scope_kind: 'project', scope_id: 'proj-1' }]);

    for (const [table, col] of [
      ['agent_messages', 'id'], ['agent_tasks', 'task_id'], ['agent_evidence', 'id'],
      ['agent_research_sessions', 'research_session_id'], ['agent_rolling_summaries', 'conversation_id'],
    ] as const) {
      const rows = await db.select<Array<{ conversation_id: string }>>(
        `SELECT conversation_id FROM ${table} WHERE conversation_id = 'project:proj-1'`,
      );
      expect(rows.length, table).toBe(1);
      void col;
    }

    // FK 级联在新键下继续生效：删父会话，派生数据随之清空
    await db.execute("DELETE FROM agent_conversations WHERE id = 'project:proj-1'");
    for (const table of ['agent_messages', 'agent_tasks', 'agent_research_sessions', 'agent_evidence', 'agent_rolling_summaries']) {
      const [r] = await db.select<Array<{ n: number }>>(
        `SELECT COUNT(*) AS n FROM ${table} WHERE conversation_id = 'project:proj-1'`,
      );
      // agent_tasks 无 FK，删父会话不会级联；其余五表随 ON DELETE CASCADE 清空
      expect(r.n, table).toBe(table === 'agent_tasks' ? 1 : 0);
    }
  });

  it('AC-agent 不迁移：项目名重名 / 项目已删 的旧 topic: 会话保持原键，book: 前缀零迁移', async () => {
    const db = makeDb();
    await applyUpTo(db, 53);
    await seedV53(db);

    await applyOnly(db, 54);

    const ids = (await db.select<Array<{ id: string }>>('SELECT id FROM agent_conversations ORDER BY id')).map(r => r.id);
    expect(ids).toContain('topic:重名主题');
    expect(ids).toContain('topic:已删除主题');
    expect(ids).toContain('book:bookC');
    expect(ids).not.toContain('topic:主题甲'); // 唯一匹配的那条已迁走
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、数据不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 53);
    await seedV53(db);
    await mig(db);
    const before = await db.select('SELECT * FROM ai_conversations ORDER BY id');

    await mig(db);
    expect(await version(db)).toBe(LATEST);
    const after = await db.select('SELECT * FROM ai_conversations ORDER BY id');
    expect(after).toEqual(before);
  });
});
