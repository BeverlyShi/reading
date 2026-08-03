/**
 * research/tools/deliveryContext.ts — 检索交付层增强（BEV-368 方案 D，BEV-380 同轮去重）
 *
 * 背景：search_books 的 tool_result 里每个候选只有 chunk 级 snippet。短文章类问题
 * （如「把分散原因串成完整论证链」）材料粒度不足，长书候选缺少上下文。本模块只在
 * **交付层**（tool_result 的模型可见文本）追加内容，嵌入/检索粒度完全不动：
 *
 * - 短书（content_raw.raw_text 剥 HTML 后 < SHORT_BOOK_CHAR_THRESHOLD）：附该书全文，
 *   **整轮**（一次 executeSearchTurn 内所有 search_books 调用共享同一个 TurnDeliveryState）
 *   每本书至多附一次全文——同轮第二次及以后命中同一短书的调用改渲染短桩，指向已经携带
 *   全文的候选别名（BEV-380：真实 trace 里同一短书在同轮两个调用各自附一次全文，模型
 *   可见文本里出现重复拷贝）。全文从 content_raw 取而非 chunk 拼接——即使存量 chunk
 *   尚未重建（BEV-368 分句吞小数事故），模型看到的也是完好原文。
 * - 长书（含 content_raw 缺失/为空的书——EPUB 目前不落 content_raw，见 bookService.ts
 *   头注释，故保守按长书处理，不静默放弃增强）：每个候选附邻接 chunk（同 chapter_chunk
 *   内的前一个/后一个 paragraph_chunk），单候选上下文总量截断在 ADJACENT_CONTEXT_MAX_CHARS。
 *   长书分支不做跨调用去重——这条冗余不在 BEV-380 范围内。
 *
 * 去重决策在执行时（toolExecutor.ts 调用本模块时）做出并固化进落库的 SearchToolResult.
 * contextText——渲染函数（loopMessages.ts renderSearchToolResult）保持纯函数，只原样输出
 * 已经算好的 contextText，不重新查状态去重（研究环 transcript 重放必须逐字节稳定）。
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
import { adjacentSeqs, assembleAdjacentContextBlock } from '../../../retrieval/neighbors';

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

/**
 * 整轮共享的去重状态（BEV-380）：跨 executeSearchTurn 内多个 search_books 调用传递同一个
 * 实例。bookMetaCache 避免重复调用同一本书只查一次 content_raw；deliveredAliasesByBook 记录
 * 每本短书本轮已经通过哪些候选别名交付过全文——后到的调用据此判定「该不该再附一次全文」，
 * 并把已知别名塞进短桩提示里，让模型知道去哪找。
 */
export interface TurnDeliveryState {
  bookMetaCache: Map<string, BookMeta>;
  deliveredAliasesByBook: Map<string, string[]>;
}

/** 每次 executeSearchTurn 开始时调用一次，产出全新的整轮去重状态 */
export function createTurnDeliveryState(): TurnDeliveryState {
  return { bookMetaCache: new Map(), deliveredAliasesByBook: new Map() };
}

/** bookId → { isShort, plainText }，同一轮内重复命中同一本书只查一次 content_raw */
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

/**
 * 取 chunkId 所属 chapter_chunk 内的前一个/后一个 paragraph_chunk 文本（按 seq 升序）。
 * 「取哪些 seq」的决策在核心 adjacentSeqs（retrieval/neighbors.ts），这里只管查库。
 */
async function loadAdjacentChunkTexts(chunkId: string): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const selfRows = await db.select<{ chapter_chunk_id: string; seq: number }[]>(
    'SELECT chapter_chunk_id, seq FROM paragraph_chunks WHERE id = ?',
    [chunkId],
  );
  if (selfRows.length === 0) return [];
  const { chapter_chunk_id: chapterChunkId, seq } = selfRows[0];

  const [prevSeq, nextSeq] = adjacentSeqs(seq);
  const neighborRows = await db.select<{ text: string; seq: number }[]>(
    'SELECT text, seq FROM paragraph_chunks WHERE chapter_chunk_id = ? AND seq IN (?, ?) ORDER BY seq ASC',
    [chapterChunkId, prevSeq, nextSeq],
  );
  return neighborRows.map((r) => r.text);
}

/**
 * 一次 search_books 调用的全部命中 → 交付层上下文文本。无命中或全部无法定位书籍时返回
 * undefined（不产出空区块）。
 *
 * @param results 本次调用的命中结果
 * @param resultAliases resultRef → 模型可见别名，取自本次调用刚登记/复用出的候选记录
 *   （toolExecutor.ts 在候选登记完成之后才调用本函数，故别名总是齐的）。用于短桩提示
 *   引用「内容已经在哪个别名里」，不参与去重判定本身。
 * @param turnState 整轮共享去重状态（BEV-380），缺省时退化为单次调用内去重（旧行为，
 *   供不关心跨调用场景的调用点/测试直接用）。
 */
export async function buildBookDeliveryContext(
  results: NormalizedSearchResult[],
  resultAliases: Map<string, string> = new Map(),
  turnState: TurnDeliveryState = createTurnDeliveryState(),
): Promise<string | undefined> {
  const bookResults = results.filter((r) => r.source === 'book' && r.book);
  if (bookResults.length === 0) return undefined;

  // 本次调用内已附过全文/已渲染过短桩的 bookId——同一调用内多候选命中同一本书，
  // 行为与旧版一致：只附一次，且不为“自己刚附过”再补一句短桩。
  const attachedThisCallBookIds = new Set<string>();
  const stubbedThisCallBookIds = new Set<string>();
  const sections: string[] = [];

  for (const result of bookResults) {
    const book = result.book!;
    const parsed = parseRef(book.bookRef);
    const bookId = parsed?.kind === 'book' ? parsed.id : undefined;
    if (!bookId) continue;

    const meta = await loadBookMeta(bookId, turnState.bookMetaCache);

    if (meta.isShort) {
      const alias = resultAliases.get(result.resultRef);
      const deliveredAliases = turnState.deliveredAliasesByBook.get(bookId);

      if (deliveredAliases) {
        // 本轮内该书全文已经交付过：把本候选的别名并入已知列表（供后续调用的短桩引用），
        // 若这次全文正是本调用自己刚附上的（attachedThisCallBookIds 命中），沿用旧行为
        // 静默跳过，不再补一句短桩；只有「本轮更早的调用已经附过」才需要提示短桩。
        if (alias && !deliveredAliases.includes(alias)) deliveredAliases.push(alias);
        if (attachedThisCallBookIds.has(bookId)) continue;
        if (stubbedThisCallBookIds.has(bookId)) continue;
        stubbedThisCallBookIds.add(bookId);
        const aliasSegment = deliveredAliases.length > 0 ? ` ${deliveredAliases.join('/')}` : '';
        sections.push(
          `【《${book.bookTitle}》内容已于本轮${aliasSegment}全量返回，本次调用无新增内容】`,
        );
        continue;
      }

      attachedThisCallBookIds.add(bookId);
      turnState.deliveredAliasesByBook.set(bookId, alias ? [alias] : []);
      const fullText = meta.plainText.slice(0, FULL_TEXT_BLOCK_MAX_CHARS);
      sections.push(
        `【以下为《${book.bookTitle}》全文，供组织答案时理解上下文】\n${fullText}`,
      );
      continue;
    }

    // 长书（或 content_raw 缺失）：按候选附邻接 chunk。不做跨调用去重——不在本次范围内。
    const neighborTexts = await loadAdjacentChunkTexts(book.chunkId);
    const block = assembleAdjacentContextBlock({
      bookTitle: book.bookTitle,
      chapterTitle: book.chapterTitle,
      neighborTexts,
      maxChars: ADJACENT_CONTEXT_MAX_CHARS,
    });
    if (!block) continue;
    sections.push(block);
  }

  return sections.length > 0 ? sections.join('\n\n') : undefined;
}
