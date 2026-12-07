import { bookPagesStatements, listBookPages, type BookPage, type BookPageInput } from '@reading/core/bookPages';
import { executeBatchAtomic, getDb } from './db';
import { isDesktop } from './env';

export async function getContentRawText(bookId: string): Promise<string> {
  if (!isDesktop()) return '';
  const db = await getDb();
  const rows = await db.select<{ raw_text: string }[]>(
    'SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  return rows[0]?.raw_text ?? '';
}

/** PDF 的逐页文字，按页码升序；没存过返回空数组。查法与无头侧 listBookPagesFromDb 同一份（core 的 bookPages） */
export async function getBookPages(bookId: string): Promise<BookPage[]> {
  if (!isDesktop()) return [];
  return listBookPages(await getDb(), bookId);
}

/** 整本重写一本书的逐页文字（先删旧行再插，同一批原子提交） */
export async function saveBookPages(bookId: string, pages: readonly BookPageInput[]): Promise<void> {
  if (!isDesktop()) return;
  await executeBatchAtomic(bookPagesStatements(bookId, pages));
}
