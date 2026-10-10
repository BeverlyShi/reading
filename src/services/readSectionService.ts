/**
 * readSectionService.ts — 顺序精读连续原文（BEV-321 第②刀）。
 * 与语义检索(searchSimilarChunks)互补：当碎片段落不足以回答「作者如何推导」等
 * 需要连续上下文的问题时，以某段为锚、按 paragraph_chunks 的 seq 取前后相邻段落。
 *
 * V1 已退役（BEV-379），本模块保留：BEV-378 动态上下文窗口的能力参照
 * （V2 侧接入前勿作为死代码清理）。
 */

import { getDb } from './db';

export interface ReadSectionResult {
  bookId: string;
  chapterId: string | null;      // 命中的章节（chapter_chunks.id）
  chapterTitle: string | null;
  segments: {
    paragraphId: string;
    seq: number;
    text: string;
    cfiStart: string | null;
    cfiEnd: string | null;
  }[];
  truncated: boolean;            // 撞 maxChars 上限被截断
}

/**
 * 模式A：整章顺序精读（按 seq 升序）。
 * @param bookId 书籍 ID
 * @param chapterId 章节 ID（chapter_chunks.id）
 * @param maxChars 默认 6000；累计字符数达到即停
 */
export async function readSection(params: {
  bookId: string;
  chapterId?: string;      // 模式A：整章顺序精读
  paragraphId?: string;    // 模式B：以该段为锚，取前后相邻段
  before?: number;         // 默认 2，上限 10
  after?: number;          // 默认 5，上限 20
  maxChars?: number;       // 默认 6000
}): Promise<ReadSectionResult> {
  const {
    bookId,
    chapterId,
    paragraphId,
    before = 2,
    after = 5,
    maxChars = 6000,
  } = params;

  // 两模式二选一校验
  const hasChapterId = !!chapterId;
  const hasParagraphId = !!paragraphId;
  if ((hasChapterId && hasParagraphId) || (!hasChapterId && !hasParagraphId)) {
    throw new Error(
      // i18n-exception: 调用方传参错误，只给开发者 / agent 看；测试断言了这段中文
      'readSection: 必须恰好传入 chapterId（模式A）或 paragraphId（模式B）其中之一'
    );
  }

  // 钳制 before/after 到上限
  const beforeClamped = Math.max(0, Math.min(before, 10));
  const afterClamped = Math.max(0, Math.min(after, 20));

  if (hasChapterId) {
    // 模式A：整章顺序精读
    return readSectionByChapter(bookId, chapterId, maxChars);
  } else {
    // 模式B：以段为锚取前后相邻
    return readSectionByParagraph(
      bookId,
      paragraphId!,
      beforeClamped,
      afterClamped,
      maxChars
    );
  }
}

/**
 * 模式A 实现：整章按 seq 升序取，maxChars 截断。
 */
async function readSectionByChapter(
  bookId: string,
  chapterId: string,
  maxChars: number
): Promise<ReadSectionResult> {
  const db = await getDb();

  // 查章信息
  const chapterRows = await db.select<
    Array<{ id: string; chapter_title: string | null }>
  >(
    'SELECT id, chapter_title FROM chapter_chunks WHERE id = $1 AND book_id = $2',
    [chapterId, bookId]
  );

  if (chapterRows.length === 0) {
    // 章节不存在或 book_id 不匹配
    return {
      bookId,
      chapterId: null,
      chapterTitle: null,
      segments: [],
      truncated: false,
    };
  }

  const chapterRow = chapterRows[0];

  // 按 seq 升序查该章所有段落
  const paragraphs = await db.select<Record<string, unknown>[]>(
    `SELECT id, seq, text, cfi_start, cfi_end
       FROM paragraph_chunks
       WHERE chapter_chunk_id = $1
       ORDER BY seq ASC`,
    [chapterId]
  );

  return formatSegments(
    bookId,
    chapterId,
    chapterRow.chapter_title,
    paragraphs as Array<{
      id: string;
      seq: number;
      text: string;
      cfi_start: string | null;
      cfi_end: string | null;
    }>,
    maxChars
  );
}

/**
 * 模式B 实现：以段为锚，查该段 chapter_chunk_id + seq，
 * 再取同章 seq ∈ [seq-before, seq+after] 按 seq 升序。
 */
async function readSectionByParagraph(
  bookId: string,
  paragraphId: string,
  before: number,
  after: number,
  maxChars: number
): Promise<ReadSectionResult> {
  const db = await getDb();

  // 查锚段的 chapter_chunk_id + seq
  const anchorRows = await db.select<
    Array<{
      id: string;
      chapter_chunk_id: string;
      seq: number;
      book_id: string;
    }>
  >(
    `SELECT id, chapter_chunk_id, seq, book_id FROM paragraph_chunks
       WHERE id = $1`,
    [paragraphId]
  );

  if (anchorRows.length === 0) {
    // paragraphId 不存在
    return {
      bookId,
      chapterId: null,
      chapterTitle: null,
      segments: [],
      truncated: false,
    };
  }

  const anchor = anchorRows[0];

  // paragraphId 是全局唯一主键（来自本会话 sources），以锚段自身的 book_id 为准——
  // 传入的 bookId 只是提示（多书会话「指定单书」轮的候选不带 bookId，调用方兜底可能给错书），
  // 不做硬校验以免假失败；返回值 bookId 恒为实际归属书。
  const actualBookId = anchor.book_id;

  const chapterId = anchor.chapter_chunk_id;
  const anchorSeq = anchor.seq;

  // 查章信息
  const chapterRows = await db.select<
    Array<{ id: string; chapter_title: string | null }>
  >(
    'SELECT id, chapter_title FROM chapter_chunks WHERE id = $1',
    [chapterId]
  );

  if (chapterRows.length === 0) {
    return {
      bookId: actualBookId,
      chapterId: null,
      chapterTitle: null,
      segments: [],
      truncated: false,
    };
  }

  const chapterRow = chapterRows[0];

  // 取 seq ∈ [anchorSeq-before, anchorSeq+after] 按 seq 升序
  const minSeq = Math.max(0, anchorSeq - before);
  const maxSeq = anchorSeq + after;

  const paragraphs = await db.select<Record<string, unknown>[]>(
    `SELECT id, seq, text, cfi_start, cfi_end
       FROM paragraph_chunks
       WHERE chapter_chunk_id = $1 AND seq >= $2 AND seq <= $3
       ORDER BY seq ASC`,
    [chapterId, minSeq, maxSeq]
  );

  return formatSegments(
    actualBookId,
    chapterId,
    chapterRow.chapter_title,
    paragraphs as Array<{
      id: string;
      seq: number;
      text: string;
      cfi_start: string | null;
      cfi_end: string | null;
    }>,
    maxChars
  );
}

/**
 * 格式化段落列表，处理 maxChars 截断。
 * maxChars 截断语义：逐段累加 text 长度，加入某段后 >= maxChars 即停止（该段保留）；
 * truncated 仅当确有后续段落被舍弃才为 true（最后一段恰好超限不算截断）。
 */
function formatSegments(
  bookId: string,
  chapterId: string | null,
  chapterTitle: string | null,
  paragraphs: Array<{
    id: string;
    seq: number;
    text: string;
    cfi_start: string | null;
    cfi_end: string | null;
  }>,
  maxChars: number
): ReadSectionResult {
  const segments = [];
  let accumulatedChars = 0;
  let truncated = false;

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    segments.push({
      paragraphId: p.id,
      seq: p.seq,
      text: p.text,
      cfiStart: p.cfi_start,
      cfiEnd: p.cfi_end,
    });
    accumulatedChars += p.text.length;

    // 撞上限即停；仅当确有后续段落被舍弃才算截断
    if (accumulatedChars >= maxChars) {
      truncated = i < paragraphs.length - 1;
      break;
    }
  }

  return {
    bookId,
    chapterId,
    chapterTitle,
    segments,
    truncated,
  };
}

// ── 单块 / 整章取数（MCP read_source_context 的取数口）────────────────────────

/** 一个段落块 + 它所属章的标题。形状与 core 的 McpChunk 一致（结构化类型直接满足） */
export interface ParagraphChunkRef {
  id: string;
  bookId: string;
  chapterChunkId: string;
  seq: number;
  text: string;
  chapterTitle?: string;
}

interface ParagraphChunkRow {
  id: string;
  book_id: string;
  chapter_chunk_id: string;
  seq: number;
  text: string;
  chapter_title: string | null;
}

const PARAGRAPH_CHUNK_SELECT =
  `SELECT p.id, p.book_id, p.chapter_chunk_id, p.seq, p.text, c.chapter_title
     FROM paragraph_chunks p
     LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id`;

function toParagraphChunkRef(row: ParagraphChunkRow): ParagraphChunkRef {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterChunkId: row.chapter_chunk_id,
    seq: row.seq,
    text: row.text,
    ...(row.chapter_title ? { chapterTitle: row.chapter_title } : {}),
  };
}

/** 按 id 取一个段落块；库里没有这个 id 时返回 null（调用方据此报错，不静默给空） */
export async function findParagraphChunk(chunkId: string): Promise<ParagraphChunkRef | null> {
  const db = await getDb();
  const rows = await db.select<ParagraphChunkRow[]>(
    `${PARAGRAPH_CHUNK_SELECT} WHERE p.id = $1`,
    [chunkId],
  );
  return rows.length > 0 ? toParagraphChunkRef(rows[0]) : null;
}

/** 同一章的全部段落块，按 seq 升序 = 原文顺序 */
export async function listChapterParagraphChunks(chapterChunkId: string): Promise<ParagraphChunkRef[]> {
  const db = await getDb();
  const rows = await db.select<ParagraphChunkRow[]>(
    `${PARAGRAPH_CHUNK_SELECT} WHERE p.chapter_chunk_id = $1 ORDER BY p.seq ASC`,
    [chapterChunkId],
  );
  return rows.map(toParagraphChunkRef);
}
