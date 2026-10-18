/**
 * tools/bookChapters.ts — EPUB 这类没存纯文本的原文：用索引时切好的章节（chapter_chunks + paragraph_chunks）拼出正文。
 *
 * content_raw 只有文章 / PDF 落库；EPUB 在阅读器里现解析，从没存过纯文本，但建索引时已经按章节、段落切好放在库里。
 * browse_topics 读原文、在原文里搜，都在纯文本为空时回落到这里；拼法一处定死（bookTextFromChapters），
 * 读和搜的字符偏移才是同一把尺子，目录（toc）给的偏移能原样填回 read 的 offset。
 */

export interface BookChapter {
  title: string;
  text: string;
}

/** app（PlatformDatabase）和无头侧（SqlExecutor）都有的那一个方法 */
interface SelectDb {
  select<T>(sql: string, params?: unknown[]): Promise<T>;
}

/** 一本书的章节，按书里的顺序；每章的段落按 seq 拼起来。没切过就是空数组 */
export async function bookChaptersFromDb(db: SelectDb, bookId: string): Promise<BookChapter[]> {
  const rows = await db.select<Array<{ id: string; title: string | null; text: string }>>(
    `SELECT c.id AS id, c.chapter_title AS title, p.text AS text
       FROM chapter_chunks c JOIN paragraph_chunks p ON p.chapter_chunk_id = c.id
      WHERE c.book_id = ?
      ORDER BY c.summary_order ASC, p.seq ASC`,
    [bookId],
  );
  const chapters: Array<BookChapter & { id: string }> = [];
  for (const row of rows) {
    const last = chapters[chapters.length - 1];
    if (last && last.id === row.id) last.text += `\n\n${row.text}`;
    else chapters.push({ id: row.id, title: (row.title ?? '').trim(), text: row.text });
  }
  return chapters.map(({ title, text }) => ({ title, text }));
}

export interface BookToc {
  title: string;
  /** 这一章从正文第几个字开始：原样填进 read 的 offset */
  offset: number;
  chars: number;
}

/** 章节 → 一整篇正文（每章前一行章名）+ 目录 */
export function bookTextFromChapters(chapters: readonly BookChapter[]): { text: string; toc: BookToc[] } {
  const toc: BookToc[] = [];
  let text = '';
  chapters.forEach((chapter, i) => {
    const body = chapter.text.trim();
    if (!body) return;
    if (text) text += '\n\n';
    const title = chapter.title || `#${i + 1}`;
    toc.push({ title, offset: text.length, chars: body.length });
    text += `${title}\n\n${body}`;
  });
  return { text, toc };
}
