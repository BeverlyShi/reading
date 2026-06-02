import { getDb } from './db';
import { isTauri } from './env';

export async function getContentRawText(bookId: string): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();
  const rows = await db.select<{ raw_text: string }[]>(
    'SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  return rows[0]?.raw_text ?? '';
}
