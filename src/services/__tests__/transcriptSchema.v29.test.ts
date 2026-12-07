// @vitest-environment node
/**
 * transcriptSchema.v29.test.ts — BEV-209 / 子1（BEV-214）视频/音频转写·数据底座迁移回归
 *
 * v29（原拟 v28，因与并行分支 BEV-207 迁移号撞车顺延）为「转写」内容类型铺地基，
 * 全部追加式 DDL（ALTER ADD COLUMN + 新建子表），对现有数据零破坏：
 *   - books.media_path —— 原媒体文件路径（可空）。
 *   - transcript_segments(book_id, idx, start_ms, end_ms, text, clean_text?, paragraph?) —— 逐句转写表，跳播最小单位。
 *
 * 用 node:sqlite（真实 SQLite）直接驱动**生产迁移代码** db.ts 的 MIGRATIONS + migrate()，覆盖 BEV-214 验收：
 *   AC-列就位：全新空库跑到最新版无错，media_path 列与 transcript_segments 表/列真实存在。
 *   AC-写读：可写入/读取 format='transcript' 的 book 及其逐句转写，读回逐字段一致。
 *   AC-零破坏：v27 seed 的旧 book 升级后逐行无损、行数不变。
 *   AC-级联：foreign_keys=ON 下删 book → 其 transcript_segments 自动清空（与 delete_book_with_degrade 一致）。
 *   AC-幂等：连跑两次 migrate() 不报错、版本停在最新、数据不变。
 */

import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '@reading/core/db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

/** 与 plugin-sql 的 Database 同构的最小适配器 */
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
async function columns(db: FakeDb, table: string): Promise<string[]> {
  const rows = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table})`);
  return rows.map(r => r.name);
}
async function tableExists(db: FakeDb, table: string): Promise<boolean> {
  const rows = await db.select<Array<{ n: number }>>(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?", [table],
  );
  return rows[0]?.n > 0;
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

async function insertTranscriptBook(db: FakeDb, id = 'tb-1', path = '/Users/me/Movies/talk.mp4') {
  await db.execute(
    `INSERT INTO books (id, file_path, title, author, language, format, media_path, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [id, path, 'talk', '', '', 'transcript', path, 2000],
  );
  // 三句转写，含一句已清洗 + 段落归并
  const segs: Array<[number, number, number, string, string | null, number | null]> = [
    [0, 0, 3200, '大家好', null, 0],
    [1, 3200, 7800, '今天我们聊学习', '今天我们聊学习。', 0],
    [2, 7800, 12000, '第一个原则', null, 1],
  ];
  for (const [idx, s, e, text, clean, para] of segs) {
    await db.execute(
      `INSERT INTO transcript_segments (book_id, idx, start_ms, end_ms, text, clean_text, paragraph)
       VALUES (?,?,?,?,?,?,?)`,
      [id, idx, s, e, text, clean, para],
    );
  }
}

describe('迁移 v29 · 视频/音频转写数据底座（BEV-214）', () => {
  it('AC-列就位：空库跑到最新版无错，media_path 列与 transcript_segments 表/列存在', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'books')).toContain('media_path');
    expect(await tableExists(db, 'transcript_segments')).toBe(true);
    expect(await columns(db, 'transcript_segments')).toEqual(
      expect.arrayContaining(['book_id', 'idx', 'start_ms', 'end_ms', 'text', 'clean_text', 'paragraph']),
    );
  });

  // BEV-250：v33 给 transcript_segments 追加 speaker_id（播客 diarization）
  it('AC-说话人列（BEV-250 v33）：transcript_segments 含 speaker_id', async () => {
    const db = makeDb();
    await mig(db);
    expect(await columns(db, 'transcript_segments')).toContain('speaker_id');
  });

  it('AC-写读：可写入/读取 transcript book 与逐句转写，字段一致', async () => {
    const db = makeDb();
    await mig(db);
    await insertTranscriptBook(db);

    const [book] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM books WHERE id=?', ['tb-1']);
    expect(book).toMatchObject({ id: 'tb-1', format: 'transcript', media_path: '/Users/me/Movies/talk.mp4' });

    const segs = await db.select<Array<Record<string, unknown>>>(
      'SELECT idx, start_ms, end_ms, text, clean_text, paragraph FROM transcript_segments WHERE book_id=? ORDER BY idx', ['tb-1'],
    );
    expect(segs).toHaveLength(3);
    expect(segs[1]).toMatchObject({ idx: 1, start_ms: 3200, end_ms: 7800, text: '今天我们聊学习', clean_text: '今天我们聊学习。', paragraph: 0 });
    expect(segs[2]).toMatchObject({ idx: 2, clean_text: null, paragraph: 1 });
  });

  it('AC-零破坏：v27 seed 的旧 book 升级后逐行无损', async () => {
    const db = makeDb();
    await applyUpTo(db, 27);
    await db.execute(
      `INSERT INTO books (id, file_path, title, author, language, format, created_at) VALUES (?,?,?,?,?,?,?)`,
      ['old-1', '/tmp/old.epub', '旧书', '作者', 'zh', 'epub', 900],
    );

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const [old] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM books WHERE id=?', ['old-1']);
    expect(old).toMatchObject({ id: 'old-1', title: '旧书', format: 'epub', media_path: null });
    const [{ nb }] = await db.select<Array<{ nb: number }>>('SELECT COUNT(*) AS nb FROM books');
    expect(nb).toBe(1);
  });

  it('AC-级联：foreign_keys=ON 下删 book → 其 transcript_segments 清空', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute('PRAGMA foreign_keys = ON');
    await insertTranscriptBook(db);

    await db.execute('DELETE FROM books WHERE id=?', ['tb-1']);
    const [{ n }] = await db.select<Array<{ n: number }>>(
      'SELECT COUNT(*) AS n FROM transcript_segments WHERE book_id=?', ['tb-1'],
    );
    expect(n).toBe(0);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、数据不变', async () => {
    const db = makeDb();
    await mig(db);
    await insertTranscriptBook(db);
    await mig(db); // 再跑一次
    expect(await version(db)).toBe(LATEST);
    const [{ n }] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM transcript_segments');
    expect(n).toBe(3);
  });
});
