/**
 * topicOrganize.test.ts — 旧分组表的迁移冻结保护 + 扫描版书名判断
 *
 * 用 node:sqlite（真实 SQLite + 真实迁移链）驱动，覆盖：
 *   - v22 迁移冻结保护（AC5）：存量主题全部标 'user'、已归类存量书全部钉住；
 *     新库默认 'ai'；迁移幂等。
 * 主题组织（旧分组表的增删改、导入后 AI 自动归类）早已停用，代码随架构 v2 任务 B4 删除，用例一并删掉。
 */

import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '@reading/core/db';

vi.mock('../env', () => ({ isDesktop: () => true }));
// bookService 顶层 import parsers/fileService（epubjs/pdfjs/插件），测试不触达，挡掉避免加载
vi.mock('../parsers', () => ({ getParser: () => { throw new Error('not used in test'); } }));
vi.mock('../fileService', () => ({ getFileName: (p: string) => p.split('/').pop() ?? p }));

// ── v22 迁移冻结保护（独立裸库，与 getDb 的共享库无关）─────────────────────────

function makeRawDb() {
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
type RawDb = ReturnType<typeof makeRawDb>;
const mig = (db: RawDb) => migrate(db as unknown as Parameters<typeof migrate>[0]);

async function applyUpTo(db: RawDb, target: number) {
  await db.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)');
  await db.execute('INSERT INTO schema_version VALUES (0)');
  for (const m of MIGRATIONS) {
    if (m.version <= target) {
      await db.execute(m.sql);
      await db.execute('UPDATE schema_version SET version = ?', [m.version]);
    }
  }
}

describe('v22 迁移 = 冻结保护（AC3/AC5）', () => {
  it('存量主题全部标 user、已归类存量书钉住、未归类书保持 ai', async () => {
    const db = makeRawDb();
    await applyUpTo(db, 21);
    // v21 状态 seed：两个主题（当年 AI 聚出来的）+ 三本书（两本已归类、一本未归类）
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t1', '注意力']);
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t2', '睡眠']);
    await db.execute("INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES ('b1','/b1','b1',0,'t1')");
    await db.execute("INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES ('b2','/b2','b2',0,'t2')");
    await db.execute("INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES ('b3','/b3','b3',0,NULL)");

    await mig(db);

    const topics = await db.select<Array<{ id: string; source: string }>>('SELECT id, source FROM topics ORDER BY id');
    expect(topics).toEqual([{ id: 't1', source: 'user' }, { id: 't2', source: 'user' }]);
    const books = await db.select<Array<{ id: string; topic_source: string }>>('SELECT id, topic_source FROM books ORDER BY id');
    expect(books).toEqual([
      { id: 'b1', topic_source: 'user' },
      { id: 'b2', topic_source: 'user' },
      { id: 'b3', topic_source: 'ai' },
    ]);
  });

  it('迁移幂等：连跑两次不报错、冻结结果不变', async () => {
    const db = makeRawDb();
    await applyUpTo(db, 21);
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t1', '注意力']);
    await mig(db);
    await mig(db);
    const rows = await db.select<Array<{ source: string }>>('SELECT source FROM topics');
    expect(rows).toEqual([{ source: 'user' }]);
  });

  it('全新库：source/topic_source 列默认 ai', async () => {
    const db = makeRawDb();
    await mig(db);
    await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,0,0)', ['t-new', '新主题']);
    const rows = await db.select<Array<{ source: string }>>("SELECT source FROM topics WHERE id = 't-new'");
    expect(rows[0].source).toBe('ai');
  });
});

// ── BEV-189：扫描版 PDF 低信息量书名判断 ────────────────────────────────────

describe('isLowInfoTitle（BEV-189 扫描版兜底分支）', () => {
  it('低信息量：纯数字/日期、过短、通用词开头', async () => {
    const { isLowInfoTitle } = await import('../bookService');
    expect(isLowInfoTitle('扫描件_2024')).toBe(true);
    expect(isLowInfoTitle('2024-01-15')).toBe(true);
    expect(isLowInfoTitle('abc')).toBe(true);
    expect(isLowInfoTitle('未命名文档')).toBe(true);
    expect(isLowInfoTitle('Untitled 3')).toBe(true);
    expect(isLowInfoTitle('document_final')).toBe(true);
  });

  it('有意义书名不误判', async () => {
    const { isLowInfoTitle } = await import('../bookService');
    expect(isLowInfoTitle('万历十五年')).toBe(false);
    expect(isLowInfoTitle('认知觉醒')).toBe(false);
    expect(isLowInfoTitle('Thinking, Fast and Slow')).toBe(false);
  });
});
