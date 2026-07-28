/**
 * migration.v52.test.ts — v52 补救 chat_evidence 表结构漂移回归
 *
 * 背景见 docs/chat_evidence-表结构漂移-问题定位与修复方案.md：本地库曾被已丢弃的
 * Agent-V2 实验代码把 chat_evidence 重建为 conversation_id+source 主键结构，而
 * schema_version 停在 51，迁移器无从察觉。v52 无差别 DROP 后重放 v47 DDL 补救。
 *
 * 覆盖：
 *  - AC-补救：构造漂移结构 + version=51，跑 v52 后表结构回到 v47 定义
 *    （conversation_book_id 主键、idx_chat_evidence_conv 索引存在、漂移列消失）。
 *  - AC-正常库：正常升级链跑过 v52 后，aiChatLedgerStore 的真实 SQL 读写往返
 *    不报 no such column（store 内部吞错降级，故同时断言 console.warn 未触发）。
 *  - AC-幂等：补救后再跑 migrate() 版本停在最新、结构不变。
 */
import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import { MIGRATIONS, migrate } from '../db';
import { loadPersistedLedger, appendEvidence, appendConflicts, clearLedger } from '../aiChatLedgerStore';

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

type ColInfo = { name: string; pk: number; notnull: number };
const tableInfo = (db: FakeDb, table: string) =>
  db.select<ColInfo[]>(`PRAGMA table_info(${table})`);

async function indexExists(db: FakeDb, name: string): Promise<boolean> {
  const rows = await db.select<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='index' AND name=?", [name],
  );
  return rows.length > 0;
}

/**
 * 把库精确停在 v51 状态（而非「跑到最新版再把 schema_version 拨回 51」）——
 * BEV-368 v54 会重建 ai_conversations/agent_* 等表，若先跑到 LATEST 再回拨版本号，
 * 这些表已经是 v54 后的结构、与「真实 v51 状态」不符，injectDrift 的漂移模拟会失真。
 */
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

/** 把 v51 状态的库改造成生产环境观察到的漂移形态：chat_evidence 实验表结构 */
async function injectDrift(db: FakeDb) {
  await db.execute(`
    DROP TABLE chat_evidence;
    DROP TABLE chat_evidence_conflicts;
    CREATE TABLE "chat_evidence" (
      conversation_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('book', 'web')),
      e_id INTEGER NOT NULL,
      chunk_id TEXT,
      quote TEXT,
      url TEXT, page_title TEXT, published_at TEXT, fetched_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rejected')),
      registered_by TEXT NOT NULL DEFAULT 'main',
      round INTEGER NOT NULL DEFAULT 0,
      rejected_reason TEXT, rejected_times INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, source, e_id)
    );
    CREATE TABLE "chat_evidence_conflicts" (
      conversation_id TEXT NOT NULL,
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      found_by TEXT,
      PRIMARY KEY (conversation_id, a, b)
    );
    INSERT INTO chat_evidence (conversation_id, source, e_id, quote, created_at)
      VALUES ('agent-uuid-1', 'web', 1, '实验数据', 1000);
    UPDATE schema_version SET version = 51;
  `);
}

describe('迁移 v52 · 补救 chat_evidence 表结构漂移', () => {
  it('AC-补救：漂移结构 + version=51 → 跑 v52 后回到 v47 定义（BEV-368 v54 续把该列改名 conversation_id）', async () => {
    const db = makeDb();
    await applyUpTo(db, 51);
    await injectDrift(db);

    await mig(db);

    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(LATEST);

    // chat_evidence：v52 回到 v47 定义（conversation_book_id 主键）后，v54 统一会话键把该列
    // 改名 conversation_id（漂移实验列 source/registered_by 早已随 v52 的 DROP 消失）
    const cols = await tableInfo(db, 'chat_evidence');
    const byName = new Map(cols.map(c => [c.name, c]));
    expect(byName.get('conversation_id')?.pk).toBe(1);
    expect(byName.get('e_id')?.pk).toBe(2);
    expect(byName.has('conversation_book_id')).toBe(false);
    expect(byName.has('source')).toBe(false);
    expect(byName.has('registered_by')).toBe(false);
    for (const c of ['chunk_id', 'source_index', 'quote', 'supports', 'evidence_book_id',
                     'book_title', 'chapter_title', 'cfi_start', 'cfi_end', 'created_at']) {
      expect(byName.has(c), c).toBe(true);
    }
    expect(await indexExists(db, 'idx_chat_evidence_conv')).toBe(true);

    // chat_evidence_conflicts：同款改名，conversation_id + a + b 复合主键
    const ccols = await tableInfo(db, 'chat_evidence_conflicts');
    const cByName = new Map(ccols.map(c => [c.name, c]));
    expect(cByName.get('conversation_id')?.pk).toBe(1);
    expect(cByName.has('note')).toBe(true);
    expect(cByName.has('conversation_book_id')).toBe(false);
    expect(cByName.has('found_by')).toBe(false);

    // 实验数据随 DROP 清空
    const [n] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM chat_evidence');
    expect(n.n).toBe(0);
  });

  it('AC-幂等：补救后再跑 migrate() 版本停在最新、v47 结构可写', async () => {
    const db = makeDb();
    await applyUpTo(db, 51);
    await injectDrift(db);
    await mig(db);
    await mig(db);

    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(LATEST);

    await db.execute(
      `INSERT INTO chat_evidence
         (conversation_id, e_id, chunk_id, source_index, quote, supports,
          cfi_start, cfi_end, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['book:book-1', 1, 'ch-1', 0, '引文', '["q1"]', '', '', 1000],
    );
    const [n] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM chat_evidence');
    expect(n.n).toBe(1);
  });

  it('AC-正常库：跑过 v52 后 aiChatLedgerStore 真实 SQL 读写往返无错', async () => {
    const warn = vi.spyOn(console, 'warn');

    // getDb（mock 的 plugin-sql）内部跑完整迁移链到最新版
    expect(await loadPersistedLedger('book-A')).toEqual({
      evidence: [], conflicts: [], nextEvidenceId: 1,
    });

    await appendEvidence('book-A', [{
      id: 3,
      quote: '注意力残留会持续占用认知带宽。',
      source: 'book',
      sourceIndex: 2,
      chunkId: 'chunk-9',
      bookId: 'book-A',
      bookTitle: '深度工作',
      chapterTitle: '第一章',
      cfiStart: 'epubcfi(/6/4!/4/2/1:0)',
      cfiEnd: 'epubcfi(/6/4!/4/2/1:20)',
      supports: ['q1', 'q2'],
    }]);
    await appendConflicts('book-A', [{ a: 1, b: 3, note: '结论相反' }]);

    const loaded = await loadPersistedLedger('book-A');
    expect(loaded.evidence).toEqual([{
      id: 3,
      quote: '注意力残留会持续占用认知带宽。',
      source: 'book',
      sourceIndex: 2,
      chunkId: 'chunk-9',
      bookId: 'book-A',
      bookTitle: '深度工作',
      chapterTitle: '第一章',
      cfiStart: 'epubcfi(/6/4!/4/2/1:0)',
      cfiEnd: 'epubcfi(/6/4!/4/2/1:20)',
      supports: ['q1', 'q2'],
    }]);
    expect(loaded.conflicts).toEqual([{ a: 1, b: 3, note: '结论相反' }]);
    expect(loaded.nextEvidenceId).toBe(4);

    await clearLedger('book-A');
    expect(await loadPersistedLedger('book-A')).toEqual({
      evidence: [], conflicts: [], nextEvidenceId: 1,
    });

    // store 内部吞错降级（no such column 只会表现为 warn + 空账本），故显式断言无告警
    const ledgerWarns = warn.mock.calls.filter(args => String(args[0]).includes('[aiChatLedger]'));
    expect(ledgerWarns).toEqual([]);
    warn.mockRestore();
  });
});
