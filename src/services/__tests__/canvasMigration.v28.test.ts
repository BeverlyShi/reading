/**
 * canvasMigration.v28.test.ts — BEV-207 / 主题去重①（BEV-219）来源固化迁移回归
 *
 * v28 给 canvas_clusters 追加一列 source_book_id（这次提炼来自哪本书），并把存量簇经
 * source_message_id → ai_conversations.book_id 回填。纯 ALTER ADD COLUMN + UPDATE，不重建表、不删数据。
 * 本文件用 node:sqlite（真实 SQLite）直接驱动**生产迁移代码** db.ts 的 MIGRATIONS + migrate()，
 * 覆盖 BEV-219 验收：
 *
 *   AC-列就位：全新空库跑到最新版无错，source_book_id 列真实存在。
 *   AC-回填·项目锚跨书溯源：project 锚簇（book_id 为空）经来源消息追到产出它的书 → source_book_id = 那本书。
 *   AC-回填·书锚一致：book 锚簇的 source_book_id 回填 = 自身 book_id（同一本书，口径自洽）。
 *   AC-追不到留空：来源对话已随书删除（source_message_id 指向不存在的对话）→ source_book_id 仍为 NULL。
 *   AC-无来源消息留空：用户框选自建簇（source_message_id 为 NULL）→ source_book_id 仍为 NULL。
 *   AC-零丢失：升级后簇行数不变、其余字段逐行一致。
 *   AC-幂等：连跑两次 migrate() 不报错、版本停在最新、回填值不变。
 */

import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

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
async function sourceBookId(db: FakeDb, clusterId: string): Promise<string | null> {
  const [r] = await db.select<Array<{ source_book_id: string | null }>>(
    'SELECT source_book_id FROM canvas_clusters WHERE id=?', [clusterId],
  );
  return r?.source_book_id ?? null;
}

/**
 * 在 v27 状态下 seed 一套真机同形的数据：
 *  - 两本书 book-A / book-B，各有一条 AI 回复（ai_conversations）。
 *  - cA：book 锚簇（领地），来源消息 = book-A 的回复 → 回填应得 book-A。
 *  - cP：project 锚簇（综合区，book_id 为空），来源消息 = book-B 的回复 → 回填应得 book-B（跨书溯源）。
 *  - cGone：project 锚簇，来源消息指向不存在的对话（来源书已删、对话随之 CASCADE）→ 应留空。
 *  - cUser：book 锚簇，用户框选自建（source_message_id 为 NULL）→ 应留空。
 */
async function seedV27(db: FakeDb) {
  for (const [id, title] of [['book-A', 'A书'], ['book-B', 'B书']]) {
    await db.execute(
      `INSERT INTO books (id, file_path, title, author, language, format, created_at) VALUES (?,?,?,?,?,?,?)`,
      [id, `/tmp/${id}.epub`, title, '作者', 'zh', 'epub', 900],
    );
  }
  await db.execute(
    `INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)`,
    ['proj-1', '投资与产业链分析', 1000, 1000],
  );
  // AI 回复：cA 来自 book-A，cP 来自 book-B
  await db.execute(
    `INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?,?,?,?,?)`,
    ['msg-A', 'book-A', 'assistant', 'A 的回答', 1001],
  );
  await db.execute(
    `INSERT INTO ai_conversations (id, book_id, role, content, created_at) VALUES (?,?,?,?,?)`,
    ['msg-B', 'book-B', 'assistant', 'B 的回答', 1002],
  );
  // cA：book 锚（领地）
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ['cA', 'book-A', null, 'msg-A', 'A 原文', '主题A', 'ai', 0, 0, 0, 1010],
  );
  // cP：project 锚（综合区）——book_id 为空，但来源消息可追到 book-B
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ['cP', null, 'proj-1', 'msg-B', 'B 原文', 'SpaceX供应链', 'ai', 10, 20, 0, 1011],
  );
  // cGone：project 锚，来源消息指向已删对话 → 追不到
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ['cGone', null, 'proj-1', 'msg-deleted', null, '孤儿来源', 'ai', 30, 40, 0, 1012],
  );
  // cUser：book 锚，用户框选自建，无来源消息
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ['cUser', 'book-A', null, null, null, null, 'user', 50, 60, 1, 1013],
  );
}

describe('迁移 v28 · 主题去重来源固化（source_book_id 回填）', () => {
  it('AC-列就位：全新空库跑到最新版无错，source_book_id 列存在', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'canvas_clusters')).toContain('source_book_id');
  });

  it('AC-回填 + 留空 + 零丢失：v27 seed 升级后各簇 source_book_id 符合溯源规则', async () => {
    const db = makeDb();
    await applyUpTo(db, 27);
    await seedV27(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // book 锚簇：回填 = 自身来源书（== book_id），口径自洽
    expect(await sourceBookId(db, 'cA')).toBe('book-A');
    // project 锚簇（book_id 为空）：经来源消息跨书追到产出它的 book-B —— BEV-207 核心场景
    expect(await sourceBookId(db, 'cP')).toBe('book-B');
    // 来源对话已删（source_message_id 追不到）→ 留空
    expect(await sourceBookId(db, 'cGone')).toBeNull();
    // 用户框选自建（无来源消息）→ 留空
    expect(await sourceBookId(db, 'cUser')).toBeNull();

    // 零丢失：簇行数不变（v30 只改锚点、不删行）
    const [{ nc }] = await db.select<Array<{ nc: number }>>('SELECT COUNT(*) AS nc FROM canvas_clusters');
    expect(nc).toBe(4);
    // cP（project 锚 + 可溯源到 book-B）→ v30(BEV-229) 据 source_book_id 把它改挂回 book-B（节点属于书）；
    // 其余字段（来源消息/标题/坐标）不动。source_book_id 仍为 book-B（v28 的回填不被 v30 覆盖）。
    const [cP] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_clusters WHERE id=?', ['cP']);
    expect(cP).toMatchObject({
      id: 'cP', book_id: 'book-B', project_id: null, source_message_id: 'msg-B',
      title: 'SpaceX供应链', position_x: 10, position_y: 20,
    });
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、回填值不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 27);
    await seedV27(db);
    await mig(db);
    await mig(db); // 再跑一次
    expect(await version(db)).toBe(LATEST);
    expect(await sourceBookId(db, 'cP')).toBe('book-B');
    expect(await sourceBookId(db, 'cGone')).toBeNull();
  });
});
