/**
 * rechunk.ts（BEV-368 存量重建入口，仅 DEV 环境挂载）
 *
 * 背景：分句管线曾把句末小数（如「订单约10.5亿」）误切并把切出的短句静默丢弃，
 * 导致 paragraph_chunks 文本出现「中间缺字」。sentenceExtractor 修复后，
 * 已入库的旧书仍是修复前的（有缺陷的）分块结果，需要手动触发重建。
 *
 * 用法（开发环境 devtools console）：
 *   await __rechunkBook('bookId')   — 重建单本书（先清空该书 chunk_embeddings，再全量重跑 phase1）
 *   await __rechunkAllBooks()       — 逐本重建全部书籍（transcript 格式跳过，索引流程不同）
 *
 * 不在启动时自动触发；由用户在浏览器 devtools console 手动调用。
 */

import { getDb } from '../services/db';
import { getAllBooks } from '../services/bookService';
import { runPhase1 } from '../services/indexingService';
import type { Book } from '../types/book';

/**
 * 显式删除该书的 chunk_embeddings，不依赖 FK 级联。
 * write_chapter_phase1 重跑后，paragraph_chunks 的 id 可能被复用也可能失效，
 * 若不清空旧向量，backfill 会因 chunk_id 已存在 embedding 而跳过，残留与新文本不匹配的旧向量。
 */
async function deleteChunkEmbeddings(bookId: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM chunk_embeddings WHERE book_id = ?', [bookId]);
}

async function rechunkOne(book: Book): Promise<void> {
  if (book.format === 'transcript') {
    console.log(`[rechunk] 《${book.title}》为 transcript 格式，走转写流程索引，跳过`);
    return;
  }
  console.log(`[rechunk] 开始重建《${book.title}》(${book.id})`);
  await deleteChunkEmbeddings(book.id);
  await runPhase1(book);
  console.log(`[rechunk] 《${book.title}》重建完成`);
}

export async function rechunkBook(bookId: string): Promise<void> {
  const books = await getAllBooks();
  const book = books.find((b) => b.id === bookId);
  if (!book) {
    console.error(`[rechunk] 找不到 bookId=${bookId}`);
    return;
  }
  await rechunkOne(book);
}

export async function rechunkAllBooks(): Promise<void> {
  const books = await getAllBooks();
  console.log(`[rechunk] 共 ${books.length} 本书，开始逐本重建`);
  let done = 0;
  for (const book of books) {
    try {
      await rechunkOne(book);
    } catch (e) {
      console.error(`[rechunk] 《${book.title}》重建失败:`, e);
    } finally {
      done++;
      console.log(`[rechunk] 进度 ${done}/${books.length}`);
    }
  }
  console.log('[rechunk] 全部书籍重建完成');
}

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__rechunkBook = rechunkBook;
  (window as unknown as Record<string, unknown>).__rechunkAllBooks = rechunkAllBooks;
  console.log('[rechunk] DEV 工具就绪：__rechunkBook(bookId) / __rechunkAllBooks()');
}
