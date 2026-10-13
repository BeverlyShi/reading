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
import { runPhase1, settleIndexing } from '../services/indexingService';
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
    console.log(`[rechunk] "${book.title}" is a transcript; indexed via the transcription flow, skipping`);
    return;
  }
  console.log(`[rechunk] Rebuilding "${book.title}" (${book.id})`);
  await deleteChunkEmbeddings(book.id);
  await runPhase1(book);
  // runPhase1 在有 DeepSeek key 时**不做**向量化（裸嵌入已跳过，只留 pending 状态），
  // 向量由 settleIndexing 的「上下文注释 → backfill」链路承担。本工具直调 runPhase1，
  // 不经 ensureBookIndexed，必须自己补这一步——否则重建完的书是零向量、状态卡 pending，
  // 且 needsCtxRebuild 因 embeddingModel 为 null 判不出来，不会自愈。
  // 这里 await 而非 void：让「重建完成」的日志名副其实，也让 rechunkAllBooks 逐本串行。
  await settleIndexing(book.id);
  console.log(`[rechunk] Rebuilt "${book.title}"`);
}

export async function rechunkBook(bookId: string): Promise<void> {
  const books = await getAllBooks();
  const book = books.find((b) => b.id === bookId);
  if (!book) {
    console.error(`[rechunk] Book not found: bookId=${bookId}`);
    return;
  }
  await rechunkOne(book);
}

export async function rechunkAllBooks(): Promise<void> {
  const books = await getAllBooks();
  console.log(`[rechunk] ${books.length} books; rebuilding one by one`);
  let done = 0;
  for (const book of books) {
    try {
      await rechunkOne(book);
    } catch (e) {
      console.error(`[rechunk] Failed to rebuild "${book.title}":`, e);
    } finally {
      done++;
      console.log(`[rechunk] Progress ${done}/${books.length}`);
    }
  }
  console.log('[rechunk] All books rebuilt');
}

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__rechunkBook = rechunkBook;
  (window as unknown as Record<string, unknown>).__rechunkAllBooks = rechunkAllBooks;
  console.log('[rechunk] DEV tools ready: __rechunkBook(bookId) / __rechunkAllBooks()');
}
