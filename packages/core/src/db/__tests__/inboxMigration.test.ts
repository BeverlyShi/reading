/**
 * 收件箱迁移 v102 / v103（关注源监测 · 批 0）+ v104 / v105（订阅文件夹）
 *
 * 钉住几件靠 SQL 本身兜底、代码层不再复查的事：
 *   - UNIQUE(feed_id, guid) + INSERT OR IGNORE 就是去重（应用层不比对）；
 *   - 删源级联删条目，但删资料不牵连条目（saved_book_id 故意不建外键）；
 *   - books.feed_id 建出来了（本期只写不读）；
 *   - feed_folders 建出来、feeds.folder_id 存量为 NULL（= 未归类），版本拨回重放不报错。
 */
import { describe, expect, it } from 'vitest';
import { latestSchemaVersion } from '../node.js';
import { migrate } from '../migrate.js';
import { count, makeMigratedDb, type TestDb } from '../../testing/db.js';

async function seedFeed(db: TestDb, id: string): Promise<void> {
  await db.execute(
    'INSERT INTO feeds (id, title, url, created_at) VALUES (?, ?, ?, 0)',
    [id, id, `https://${id}.example.com/feed.xml`],
  );
}

async function seedItem(db: TestDb, id: string, feedId: string, guid: string): Promise<{ rowsAffected: number }> {
  return db.execute(
    'INSERT OR IGNORE INTO feed_items (id, feed_id, guid, title, fetched_at) VALUES (?, ?, ?, ?, 0)',
    [id, feedId, guid, id],
  );
}

describe('inbox migration v102 / v103', () => {
  it('迁移头推进到最新，两张表就位，默认值按设计给', async () => {
    const db = await makeMigratedDb();
    expect(latestSchemaVersion()).toBe(105);

    await seedFeed(db, 'f1');
    expect(await db.select('SELECT interval_min, enabled, fail_count FROM feeds'))
      .toEqual([{ interval_min: 60, enabled: 1, fail_count: 0 }]);

    await seedItem(db, 'i1', 'f1', 'g1');
    expect(await db.select("SELECT status, saved_book_id FROM feed_items WHERE id = 'i1'"))
      .toEqual([{ status: 'unseen', saved_book_id: null }]);
    db.close();
  });

  it('同源同 guid 只留一条（去重靠 UNIQUE + INSERT OR IGNORE），不同源不互相挡', async () => {
    const db = await makeMigratedDb();
    await seedFeed(db, 'f1');
    await seedFeed(db, 'f2');

    await seedItem(db, 'i1', 'f1', 'g1');
    const again = await seedItem(db, 'i2', 'f1', 'g1');
    await seedItem(db, 'i3', 'f2', 'g1');   // 跨源不去重（第一版口径）

    expect(again.rowsAffected).toBe(0);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM feed_items')).toBe(2);
    db.close();
  });

  it('删源连带删条目；删资料只让 saved_book_id 变成悬空，不牵连条目', async () => {
    const db = await makeMigratedDb();
    await seedFeed(db, 'f1');
    await seedItem(db, 'i1', 'f1', 'g1');
    await db.execute(
      "INSERT INTO books (id, file_path, title, created_at, feed_id) VALUES ('b1', '/tmp/b1', 'b1', 0, 'f1')",
    );
    await db.execute("UPDATE feed_items SET status = 'saved', saved_book_id = 'b1' WHERE id = 'i1'");

    await db.execute("DELETE FROM books WHERE id = 'b1'");
    expect(await count(db, 'SELECT COUNT(*) AS n FROM feed_items')).toBe(1);

    await db.execute("DELETE FROM feeds WHERE id = 'f1'");
    expect(await count(db, 'SELECT COUNT(*) AS n FROM feed_items')).toBe(0);
    db.close();
  });

  it('books 多出 feed_id 列，手动导入的资料留空', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      "INSERT INTO books (id, file_path, title, created_at) VALUES ('b2', '/tmp/b2', 'b2', 0)",
    );
    expect(await db.select("SELECT feed_id FROM books WHERE id = 'b2'")).toEqual([{ feed_id: null }]);
    db.close();
  });
});

describe('inbox migration v104 / v105（订阅文件夹）', () => {
  it('feed_folders 就位；feeds 多出 folder_id，没归类的源为 NULL', async () => {
    const db = await makeMigratedDb();
    await seedFeed(db, 'f1');
    expect(await db.select("SELECT folder_id FROM feeds WHERE id = 'f1'")).toEqual([{ folder_id: null }]);

    await db.execute("INSERT INTO feed_folders (id, name, sort_order, created_at) VALUES ('d1', '技术', 0, 0)");
    await db.execute("UPDATE feeds SET folder_id = 'd1' WHERE id = 'f1'");
    expect(await db.select("SELECT folder_id FROM feeds WHERE id = 'f1'")).toEqual([{ folder_id: 'd1' }]);
    db.close();
  });

  it('文件夹名不唯一：同名可以建两个', async () => {
    const db = await makeMigratedDb();
    await db.execute("INSERT INTO feed_folders (id, name, sort_order, created_at) VALUES ('d1', '技术', 0, 0)");
    await db.execute("INSERT INTO feed_folders (id, name, sort_order, created_at) VALUES ('d2', '技术', 1, 0)");
    expect(await count(db, 'SELECT COUNT(*) AS n FROM feed_folders')).toBe(2);
    db.close();
  });

  it('旧库（停在 v103）升上来：存量源 folder_id 为 NULL', async () => {
    const db = await makeMigratedDb();
    await seedFeed(db, 'old');
    await db.execute('ALTER TABLE feeds DROP COLUMN folder_id');
    await db.execute('DROP TABLE feed_folders');
    await db.execute('UPDATE schema_version SET version = 103');

    await migrate(db);

    expect(await db.select("SELECT folder_id FROM feeds WHERE id = 'old'")).toEqual([{ folder_id: null }]);
    expect(await count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'feed_folders'"))
      .toBe(1);
    db.close();
  });

  it('版本被拨回后重放：建表幂等、列已存在视为幂等，归属原样', async () => {
    const db = await makeMigratedDb();
    await seedFeed(db, 'f1');
    await db.execute("INSERT INTO feed_folders (id, name, sort_order, created_at) VALUES ('d1', '技术', 0, 0)");
    await db.execute("UPDATE feeds SET folder_id = 'd1' WHERE id = 'f1'");
    await db.execute('UPDATE schema_version SET version = 103');

    await migrate(db);

    expect(await db.select('SELECT version FROM schema_version')).toEqual([{ version: latestSchemaVersion() }]);
    expect(await db.select("SELECT folder_id FROM feeds WHERE id = 'f1'")).toEqual([{ folder_id: 'd1' }]);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM feed_folders')).toBe(1);
    db.close();
  });
});
