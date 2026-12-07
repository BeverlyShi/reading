/**
 * 迁移 v114（PDF 按页存）：book_pages 表，以及 core 的 bookPages 读写语句。
 *
 * 钉住：表与主键就位；整本重写先删后插（失败哨兵也被删）；读页按页码升序、不含哨兵；
 * 删书随外键清掉；版本被拨回重放不报错。
 */
import { describe, expect, it } from 'vitest';
import { latestSchemaVersion } from '../node.js';
import { migrate } from '../migrate.js';
import { count, makeMigratedDb, seedBook, type TestDb } from '../../testing/db.js';
import { bookPagesFailedStatements, bookPagesStatements, listBookPages, type BookPagesStatement } from '../../bookPages.js';
import { deleteBookWithDegrade } from '../../commands/index.js';
import { listBookPagesFromDb } from '../../node/deps.js';

async function run(db: TestDb, statements: BookPagesStatement[]) {
  for (const s of statements) await db.execute(s.sql, s.params);
}

describe('book pages migration v114', () => {
  it('建表，空白页 has_text = 0，按页码升序读回', async () => {
    const db = await makeMigratedDb();
    expect(latestSchemaVersion()).toBe(115);
    await seedBook(db, 'b1');
    await run(db, bookPagesStatements('b1', [
      { page: 2, text: '  ' },
      { page: 1, text: '第一页' },
      { page: 3, text: '第三页' },
    ]));
    expect(await listBookPages(db, 'b1')).toEqual([
      { page: 1, text: '第一页', hasText: true },
      { page: 2, text: '  ', hasText: false },
      { page: 3, text: '第三页', hasText: true },
    ]);
    expect(await listBookPagesFromDb(db, 'b1')).toHaveLength(3);
    db.close();
  });

  it('整本重写：旧行与失败哨兵都被替换；超过一批的页数分多条插入', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await run(db, bookPagesFailedStatements('b1'));
    expect(await count(db, "SELECT COUNT(*) AS n FROM book_pages WHERE book_id = 'b1'")).toBe(1);
    expect(await listBookPages(db, 'b1')).toEqual([]);

    const pages = Array.from({ length: 250 }, (_, i) => ({ page: i + 1, text: i % 2 ? '' : `p${i + 1}` }));
    const statements = bookPagesStatements('b1', pages);
    expect(statements.length).toBe(4); // 1 删 + 3 批插
    await run(db, statements);
    const rows = await listBookPages(db, 'b1');
    expect(rows).toHaveLength(250);
    expect(rows[0]).toEqual({ page: 1, text: 'p1', hasText: true });
    expect(rows[1]).toEqual({ page: 2, text: '', hasText: false });
    expect(await count(db, "SELECT COUNT(*) AS n FROM book_pages WHERE book_id = 'b1' AND page = 0")).toBe(0);
    db.close();
  });

  it('删书时随书清掉', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await run(db, bookPagesStatements('b1', [{ page: 1, text: 'x' }]));
    await deleteBookWithDegrade(db, 'b1');
    expect(await count(db, "SELECT COUNT(*) AS n FROM book_pages WHERE book_id = 'b1'")).toBe(0);
    db.close();
  });

  it('版本被拨回后重放：表已存在不报错，数据原样', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await run(db, bookPagesStatements('b1', [{ page: 1, text: 'x' }]));
    await db.execute('UPDATE schema_version SET version = 113');
    await migrate(db);
    expect(await db.select('SELECT version FROM schema_version')).toEqual([{ version: 115 }]);
    expect(await listBookPages(db, 'b1')).toEqual([{ page: 1, text: 'x', hasText: true }]);
    db.close();
  });
});
