// @vitest-environment node
/**
 * migration.v62_v63.test.ts — C3/C4（docs/C2-C4-实施方案.md）触发存量重生成的迁移冒烟
 *
 * v62：把 language='en' 书的 paragraph_chunks.context_text 置 NULL，触发
 *   ensureBookIndexed/ensureBooksIndexed 现成入口按「context_text IS NULL」用新的
 *   英文模板重新注释；中文书不动。
 * v63：清空 chunk_fts，触发幂等的 backfill_chunk_fts 按新的（剥掉书名前缀的）分词逻辑
 *   全量重建。
 *
 * 覆盖：
 *   AC-列位：全新空库跑到最新版无错。
 *   AC-英文书重置：v61 状态下 seed 中/英文书各一个 chunk，迁移后仅英文书 context_text
 *     为 NULL，中文书不受影响。
 *   AC-FTS 清空：v61 状态下 seed 一行 chunk_fts，迁移后清空。
 *   AC-幂等：连跑两次 migrate() 版本停在最新，不报错。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '@reading/core/db';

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

describe('迁移 v62 · 英文书 context_text 重置（C3 触发重新注释）', () => {
  it('AC-列位：全新空库跑到最新版无错', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });

  it('AC-英文书重置：仅 language=en 的书的 context_text 被置 NULL，中文书不受影响', async () => {
    const db = makeDb();
    await applyUpTo(db, 61);

    await db.execute(
      `INSERT INTO books (id, file_path, title, author, language, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ['book-en', '/tmp/en.epub', 'English Book', '', 'en', 1000],
    );
    await db.execute(
      `INSERT INTO books (id, file_path, title, author, language, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ['book-zh', '/tmp/zh.epub', '中文书', '', 'zh', 1000],
    );
    await db.execute(
      `INSERT INTO chapter_chunks (id, book_id, chapter_href, chapter_title, char_count, cfi_start, cfi_end, summary_order, extraction_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, ?)`,
      ['cc-en', 'book-en', 'ch1', 'Chapter 1', 100, null, null, 0, 1000, 1000],
    );
    await db.execute(
      `INSERT INTO chapter_chunks (id, book_id, chapter_href, chapter_title, char_count, cfi_start, cfi_end, summary_order, extraction_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, ?)`,
      ['cc-zh', 'book-zh', 'ch1', '第一章', 100, null, null, 0, 1000, 1000],
    );
    await db.execute(
      `INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq, context_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['p-en', 'book-en', 'cc-en', 'Paragraph text', 14, null, null, 0, 'This passage is from "Chapter 1", …'],
    );
    await db.execute(
      `INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq, context_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['p-zh', 'book-zh', 'cc-zh', '正文', 2, null, null, 0, '本段出自「第一章」，讨论……'],
    );

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const rows = await db.select<Array<{ id: string; context_text: string | null }>>(
      'SELECT id, context_text FROM paragraph_chunks ORDER BY id',
    );
    expect(rows).toEqual([
      { id: 'p-en', context_text: null },
      { id: 'p-zh', context_text: '本段出自「第一章」，讨论……' },
    ]);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});

describe('迁移 v63 · chunk_fts 清空重建（C4 触发按新分词逻辑重建）', () => {
  it('AC-FTS 清空：迁移后存量 chunk_fts 行被清空', async () => {
    const db = makeDb();
    await applyUpTo(db, 62);

    await db.execute(
      'INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?, ?, ?)',
      ['本段 出自 测试书 第一章', 'p1', 'b1'],
    );
    const before = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM chunk_fts');
    expect(before[0].n).toBe(1);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const after = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM chunk_fts');
    expect(after[0].n).toBe(0);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});
