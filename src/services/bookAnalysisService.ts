/**
 * bookAnalysisService.ts
 * 导入流水线 + 阅读状态的数据库读写层（mm_book_status / chapter_read_status）。
 *
 * 历史：原 mindmapServiceV2.ts。脑图功能移除（BEV-193）后，
 * 仅保留分块/向量化状态管理与已读章节落库——RAG 语义检索与阅读统计的依赖。
 */

import { getDb } from './db';
import { isDesktop } from './env';
import type { ChapterReadStatus, MmBookStatus } from '../types/mindmap';

// ── 类型转换工具 ─────────────────────────────────────────────────────────────

function rowToMmBookStatus(r: Record<string, unknown>): MmBookStatus {
  return {
    bookId: r.book_id as string,
    phase1Done: Boolean(r.phase1_done),
    lastError: (r.last_error as string | null) ?? null,
    embeddingStatus: (r.embedding_status as MmBookStatus['embeddingStatus'] | null) ?? 'pending',
    embeddingModel: (r.embedding_model as string | null) ?? null,
    languageBackfilled: Boolean(r.language_backfilled),
  };
}

// ── 已读章节状态 ─────────────────────────────────────────────────────────────

/** 写入 / 更新已读章节状态（供阅读统计使用）*/
export async function upsertChapterReadStatus(status: ChapterReadStatus): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  await db.execute(
    `INSERT INTO chapter_read_status
       (book_id, chapter_href, read_seconds, is_read, last_active_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(book_id, chapter_href) DO UPDATE SET
       read_seconds   = excluded.read_seconds,
       is_read        = excluded.is_read,
       last_active_at = excluded.last_active_at`,
    [
      status.bookId,
      status.chapterHref,
      status.readSeconds,
      status.isRead ? 1 : 0,
      status.lastActiveAt,
    ],
  );
}

// ── 处理状态 ─────────────────────────────────────────────────────────────────

/** 读取书籍的导入处理状态 */
export async function getMmBookStatus(bookId: string): Promise<MmBookStatus | null> {
  if (!isDesktop()) return null;
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT * FROM mm_book_status WHERE book_id = ?`,
    [bookId],
  );
  return rows.length > 0 ? rowToMmBookStatus(rows[0]) : null;
}

/**
 * 书是否可语义检索：分块完成且向量化至少部分成功。
 * BEV-300 检索端「无索引」显式化：检索侧据此把「没向量」和「有向量但 0 命中」区分开，
 * 不再让无索引的书静默返回空结果。住本文件（纯状态读）而非 indexingService，
 * 避免检索调用方经编排服务拖进 pdfjs 等重依赖。
 */
export async function isBookSearchable(bookId: string): Promise<boolean> {
  try {
    const s = await getMmBookStatus(bookId);
    return !!s?.phase1Done && (s.embeddingStatus === 'done' || s.embeddingStatus === 'partial');
  } catch {
    return true; // 状态读取失败不拦检索：保守放行，交给检索自身兜底
  }
}

/**
 * 取书籍的索引状态（BEV-301）：区分「未建」「在建」「就绪」「无key」四态。
 * 供对话端按状态返回不同文案。
 */
export type BookIndexState = 'ready' | 'indexing' | 'none' | 'no_key';

/** 处理状态 → 索引态的唯一映射，单查与批量查共用 */
function toIndexState(s: MmBookStatus | null): BookIndexState {
  if (s?.phase1Done && (s.embeddingStatus === 'done' || s.embeddingStatus === 'partial')) {
    return 'ready';
  }
  if (s?.embeddingStatus === 'pending') return 'indexing';
  if (s?.embeddingStatus === 'skipped') return 'no_key';
  return 'none';
}

export async function getBookIndexState(bookId: string): Promise<BookIndexState> {
  try {
    return toIndexState(await getMmBookStatus(bookId));
  } catch {
    return 'none'; // 状态读取失败默认未建
  }
}

/**
 * 批量读索引态（BEV-363）。一次 IN 查询取代每本一次往返——研究环规划前要把范围内
 * 每本书的索引态都查清，逐本查在主题展开出十几本书时就是十几次往返。
 * 语义与 getBookIndexState 逐本调用一致：查不到或读失败一律 'none'。
 */
export async function getBookIndexStates(
  bookIds: string[],
): Promise<Map<string, BookIndexState>> {
  const states = new Map<string, BookIndexState>();
  if (bookIds.length > 0 && isDesktop()) {
    try {
      const db = await getDb();
      const rows = await db.select<Record<string, unknown>[]>(
        `SELECT * FROM mm_book_status WHERE book_id IN (${bookIds.map(() => '?').join(',')})`,
        bookIds,
      );
      for (const row of rows) {
        const status = rowToMmBookStatus(row);
        states.set(status.bookId, toIndexState(status));
      }
    } catch {
      // 读取失败默认未建，与单本查询同口径
    }
  }
  for (const id of bookIds) if (!states.has(id)) states.set(id, 'none');
  return states;
}

/** 一本书的索引进度原始状态（形状与 core 的 McpBookIndexStatus 一致，结构化类型直接满足） */
export interface BookIndexStatusRow {
  bookId: string;
  embeddingStatus: string;
  chunked: boolean;
}

/**
 * 全库的索引进度（MCP browse_library / search_library 的取数口）。
 * 这里只透出原始状态不翻译：翻成「可搜 / 索引构建中 / 索引失败」的那把尺子在
 * core 的 tools/indexState.ts，app 与无头 MCP 共用同一份，两侧口径不会漂。
 */
export async function listBookIndexStatus(): Promise<BookIndexStatusRow[]> {
  if (!isDesktop()) return [];
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    'SELECT book_id, embedding_status, phase1_done FROM mm_book_status',
  );
  return rows.map(row => ({
    bookId: row.book_id as string,
    embeddingStatus: (row.embedding_status as string | null) ?? 'pending',
    chunked: Boolean(row.phase1_done),
  }));
}

/** 标记阶段一（分块）完成 */
export async function markPhase1Done(bookId: string): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    `INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, created_at, updated_at)
     VALUES (?, 1, 0, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET phase1_done = 1, updated_at = excluded.updated_at`,
    [bookId, now, now],
  );
}

/** 更新 embedding 完成状态 */
export async function updateEmbeddingStatus(
  bookId: string,
  status: MmBookStatus['embeddingStatus'],
  model: string | null,
): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    `INSERT INTO mm_book_status (book_id, embedding_status, embedding_model, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       embedding_status = excluded.embedding_status,
       embedding_model  = excluded.embedding_model,
       updated_at       = excluded.updated_at`,
    [bookId, status, model, now, now],
  );
}

/** BEV-380：标记该书已跑过一次正文语言检测（无论结果是否成功回填 books.language），
 *  避免存量回填在 ensureBooksIndexed 每次遍历时对同一本书反复重算 */
export async function markLanguageBackfilled(bookId: string): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    `INSERT INTO mm_book_status (book_id, language_backfilled, created_at, updated_at)
     VALUES (?, 1, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET language_backfilled = 1, updated_at = excluded.updated_at`,
    [bookId, now, now],
  );
}

/** 写入处理错误信息 */
export async function setBookStatusError(bookId: string, error: string): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    `INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, last_error, created_at, updated_at)
     VALUES (?, 0, 0, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET last_error = excluded.last_error, updated_at = excluded.updated_at`,
    [bookId, error, now, now],
  );
}
