/**
 * bookPages —— PDF 的逐页文字（表 book_pages，迁移 v114）。两侧宿主共用：前端经 getDb 拿连接，
 * 无头侧经 node:sqlite；写入只算语句、不执行——前端的多语句写必须走 executeBatchAtomic
 * （plugin-sql 连接池上逐条 BEGIN/COMMIT 不在同一条连接），无头侧自己包事务。
 *
 * 一本书的全部行一次写完：先删旧行再插新行，同一批原子提交，中途被打断不会留半本。
 */
import type { SqlExecutor } from './db/types.js';

export interface BookPage {
  /** 页码，从 1 起 */
  page: number;
  text: string;
  /** 这一页抽得到文字；扫描页、空白页为 false */
  hasText: boolean;
}

export interface BookPageInput {
  page: number;
  text: string;
}

export interface BookPagesStatement {
  sql: string;
  params: unknown[];
}

/**
 * 补抽失败的哨兵：page = 0 的一行（真实页码从 1 起，不会撞上）。
 * 文件找不到或解析失败的书插这一行，补抽选书时按「有没有行」判断，下次启动就不再重试；
 * 删书时随外键一起清掉，重新导入时整本重写也会把它删掉。比在 settings 里另存一个失败 id 集合
 * 少一份要和书库对账的状态。
 */
export const BOOK_PAGES_FAILED_PAGE = 0;

/** 一条多值 INSERT 带多少页：每页 4 个参数，远低于 SQLite 的参数上限 */
const INSERT_CHUNK = 100;

/** 整本重写的语句：删掉这本书的旧行（含失败哨兵），再按页插入。has_text 按去空白后是否有字算。 */
export function bookPagesStatements(bookId: string, pages: readonly BookPageInput[]): BookPagesStatement[] {
  const statements: BookPagesStatement[] = [{ sql: 'DELETE FROM book_pages WHERE book_id = ?', params: [bookId] }];
  for (let i = 0; i < pages.length; i += INSERT_CHUNK) {
    const chunk = pages.slice(i, i + INSERT_CHUNK);
    statements.push({
      sql: `INSERT INTO book_pages (book_id, page, text, has_text) VALUES ${chunk.map(() => '(?, ?, ?, ?)').join(', ')}`,
      params: chunk.flatMap(p => [bookId, p.page, p.text, p.text.trim().length > 0 ? 1 : 0]),
    });
  }
  return statements;
}

/** 补抽失败：整本换成一行哨兵（见 BOOK_PAGES_FAILED_PAGE） */
export function bookPagesFailedStatements(bookId: string): BookPagesStatement[] {
  return [
    { sql: 'DELETE FROM book_pages WHERE book_id = ?', params: [bookId] },
    {
      sql: "INSERT INTO book_pages (book_id, page, text, has_text) VALUES (?, ?, '', 0)",
      params: [bookId, BOOK_PAGES_FAILED_PAGE],
    },
  ];
}

/** 一本书的逐页文字，按页码升序；没存过（或只有失败哨兵）返回空数组 */
export async function listBookPages(db: Pick<SqlExecutor, 'select'>, bookId: string): Promise<BookPage[]> {
  const rows = await db.select<Array<{ page: number; text: string | null; has_text: number }>>(
    'SELECT page, text, has_text FROM book_pages WHERE book_id = ? AND page > ? ORDER BY page',
    [bookId, BOOK_PAGES_FAILED_PAGE],
  );
  return rows.map(row => ({ page: Number(row.page), text: row.text ?? '', hasText: Boolean(row.has_text) }));
}
