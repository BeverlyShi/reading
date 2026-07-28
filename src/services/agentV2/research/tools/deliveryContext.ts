/**
 * research/tools/deliveryContext.ts — 检索交付层增强（BEV-368 方案 D）
 *
 * 背景：search_books 的 tool_result 里每个候选只有 chunk 级 snippet。短文章类问题
 * （如「把分散原因串成完整论证链」）材料粒度不足，长书候选缺少上下文。本模块只在
 * **交付层**（tool_result 的模型可见文本）追加内容，嵌入/检索粒度完全不动：
 *
 * - 短书（content_raw.raw_text 剥 HTML 后 < SHORT_BOOK_CHAR_THRESHOLD）：附该书全文，
 *   同一批次（一次 search_books 调用的所有候选）内每本书至多附一次。全文从 content_raw
 *   取而非 chunk 拼接——即使存量 chunk 尚未重建（BEV-368 分句吞小数事故），模型看到的
 *   也是完好原文。
 * - 长书（含 content_raw 缺失/为空的书——EPUB 目前不落 content_raw，见 bookService.ts
 *   头注释，故保守按长书处理，不静默放弃增强）：每个候选附邻接 chunk（同 chapter_chunk
 *   内的前一个/后一个 paragraph_chunk），单候选上下文总量截断在 ADJACENT_CONTEXT_MAX_CHARS。
 *
 * 边界：这里产出的文本只挂在 SearchToolResult.contextText 上，不touch候选 snippet、
 * 登记簿 SearchCandidateRecord、Evidence 晋升链——引用锚点仍是 candidates 里的 chunk 级
 * snippet，内部 chunkId/CFI 不经这条路径泄漏给模型（只用书名+正文/邻接文本）。
 */

import { getDb } from '../../../db';
import { isTauri } from '../../../env';
import { getContentRawText } from '../../../contentRawService';
import { stripHtml } from '../../../lightweightAiService';
import { parseRef, type NormalizedSearchResult } from '../../protocol';

/** content_raw 剥 HTML 后短于此视为「短书」，附全文 */
export const SHORT_BOOK_CHAR_THRESHOLD = 6000;

/** 短书全文区块的截断上限（与短书阈值一致：定义即是「短」，不需要再截更短） */
export const FULL_TEXT_BLOCK_MAX_CHARS = 6000;

/** 长书单候选邻接上下文的截断上限 */
export const ADJACENT_CONTEXT_MAX_CHARS = 2000;

interface BookMeta {
  isShort: boolean;
  plainText: string;
}

/** bookId → { isShort, plainText }，同一批次内重复命中同一本书只查一次 content_raw */
async function loadBookMeta(bookId: string, cache: Map<string, BookMeta>): Promise<BookMeta> {
  const cached = cache.get(bookId);
  if (cached) return cached;
  const rawText = await getContentRawText(bookId);
  const plainText = rawText ? stripHtml(rawText) : '';
  const meta: BookMeta = {
    isShort: plainText.length > 0 && plainText.length < SHORT_BOOK_CHAR_THRESHOLD,
    plainText,
  };
  cache.set(bookId, meta);
  return meta;
}

/** 取 chunkId 所属 chapter_chunk 内的前一个/后一个 paragraph_chunk 文本，合并去重后返回 */
async function loadAdjacentChunkText(chunkId: string): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();
  const selfRows = await db.select<{ chapter_chunk_id: string; seq: number }[]>(
    'SELECT chapter_chunk_id, seq FROM paragraph_chunks WHERE id = ?',
    [chunkId],
  );
  if (selfRows.length === 0) return '';
  const { chapter_chunk_id: chapterChunkId, seq } = selfRows[0];

  const neighborRows = await db.select<{ text: string; seq: number }[]>(
    'SELECT text, seq FROM paragraph_chunks WHERE chapter_chunk_id = ? AND seq IN (?, ?) ORDER BY seq ASC',
    [chapterChunkId, seq - 1, seq + 1],
  );
  return neighborRows.map((r) => r.text).join('\n');
}

/**
 * 一次 search_books 调用的全部命中 → 交付层上下文文本。无命中或全部无法定位书籍时返回
 * undefined（不产出空区块）。
 */
export async function buildBookDeliveryContext(
  results: NormalizedSearchResult[],
): Promise<string | undefined> {
  const bookResults = results.filter((r) => r.source === 'book' && r.book);
  if (bookResults.length === 0) return undefined;

  const bookMetaCache = new Map<string, BookMeta>();
  const attachedFullTextBookIds = new Set<string>();
  const sections: string[] = [];

  for (const result of bookResults) {
    const book = result.book!;
    const parsed = parseRef(book.bookRef);
    const bookId = parsed?.kind === 'book' ? parsed.id : undefined;
    if (!bookId) continue;

    const meta = await loadBookMeta(bookId, bookMetaCache);

    if (meta.isShort) {
      if (attachedFullTextBookIds.has(bookId)) continue;
      attachedFullTextBookIds.add(bookId);
      const fullText = meta.plainText.slice(0, FULL_TEXT_BLOCK_MAX_CHARS);
      sections.push(
        `【以下为《${book.bookTitle}》全文，供组织答案时理解上下文】\n${fullText}`,
      );
      continue;
    }

    // 长书（或 content_raw 缺失）：按候选附邻接 chunk
    const adjacent = await loadAdjacentChunkText(book.chunkId);
    if (!adjacent) continue;
    const truncated = adjacent.slice(0, ADJACENT_CONTEXT_MAX_CHARS);
    const location = book.chapterTitle ? `《${book.bookTitle}》· ${book.chapterTitle}` : `《${book.bookTitle}》`;
    sections.push(`【邻接上下文 · ${location}】\n${truncated}`);
  }

  return sections.length > 0 ? sections.join('\n\n') : undefined;
}
