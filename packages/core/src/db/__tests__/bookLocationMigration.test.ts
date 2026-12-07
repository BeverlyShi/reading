/**
 * 迁移 v110 / v111（主题即文件夹）：books 加 rel_path / file_hash 两列与 rel_path 索引。
 *
 * 钉住：存量书两列都是 NULL（= 还没落盘）；能按前缀批量改 rel_path；版本被拨回重放不报错。
 */
import { describe, expect, it } from 'vitest';
import { latestSchemaVersion } from '../node.js';
import { migrate } from '../migrate.js';
import { makeMigratedDb, seedBook } from '../../testing/db.js';

describe('book location migration v110 / v111', () => {
  it('两列建出来、存量为 NULL，索引就位', async () => {
    const db = await makeMigratedDb();
    expect(latestSchemaVersion()).toBe(116);
    await seedBook(db, 'b1');
    expect(await db.select('SELECT rel_path, file_hash FROM books WHERE id = ?', ['b1']))
      .toEqual([{ rel_path: null, file_hash: null }]);
    const indexes = await db.select<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'books' AND name = 'idx_books_rel_path'",
    );
    expect(indexes).toHaveLength(1);
    db.close();
  });

  it('写入位置与按文件夹前缀改键', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await seedBook(db, 'b2');
    await db.execute('UPDATE books SET rel_path = ?, file_hash = ? WHERE id = ?', ['甲/论文/a.pdf', 'h1', 'b1']);
    await db.execute('UPDATE books SET rel_path = ?, file_hash = ? WHERE id = ?', ['甲乙/b.pdf', 'h2', 'b2']);
    await db.execute(
      'UPDATE books SET rel_path = ? || substr(rel_path, ?) WHERE substr(rel_path, 1, ?) = ?',
      ['乙', '甲'.length + 1, '甲/'.length, '甲/'],
    );
    expect(await db.select('SELECT id, rel_path FROM books ORDER BY id'))
      .toEqual([{ id: 'b1', rel_path: '乙/论文/a.pdf' }, { id: 'b2', rel_path: '甲乙/b.pdf' }]);
    db.close();
  });

  it('版本被拨回后重放：列已存在视为幂等，数据原样', async () => {
    const db = await makeMigratedDb();
    await seedBook(db, 'b1');
    await db.execute('UPDATE books SET rel_path = ? WHERE id = ?', ['甲/a.pdf', 'b1']);
    await db.execute('UPDATE schema_version SET version = 108');
    await migrate(db);
    expect(await db.select('SELECT version FROM schema_version')).toEqual([{ version: 116 }]);
    expect(await db.select('SELECT rel_path FROM books')).toEqual([{ rel_path: '甲/a.pdf' }]);
    db.close();
  });
});
