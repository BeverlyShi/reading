/**
 * mindmapServiceV2.ts
 * 新脑图系统的数据库读写层（mm_nodes / sentences / chapter_read_status / mm_book_status）
 */

import { getDb } from './db';
import { isTauri } from './env';
import type {
  NewMindmapNode,
  Sentence,
  ChapterReadStatus,
  MmBookStatus,
  NodeSentenceRow,
  ChapterProcessingData,
} from '../types/mindmap';

// ── 类型转换工具 ─────────────────────────────────────────────────────────────

function rowToNode(r: Record<string, unknown>): NewMindmapNode {
  return {
    id: r.id as string,
    bookId: r.book_id as string,
    parentId: (r.parent_id as string | null) ?? null,
    label: r.label as string,
    detail: (r.detail as string | null) ?? null,
    nodeType: r.node_type as NewMindmapNode['nodeType'],
    nodeSource: r.node_source as NewMindmapNode['nodeSource'],
    chapterRef: (r.chapter_ref as string | null) ?? null,
    sortOrder: r.sort_order as number,
    isLocked: Boolean(r.is_locked),
    isDeleted: Boolean(r.is_deleted),
    createdAt: r.created_at as number,
    updatedAt: r.updated_at as number,
  };
}

function rowToSentence(r: Record<string, unknown>): Sentence {
  return {
    id: r.id as string,
    bookId: r.book_id as string,
    chapterHref: r.chapter_href as string,
    ordinal: r.ordinal as number,
    text: r.text as string,
    cfiRange: r.cfi_range as string,
    createdAt: r.created_at as number,
    chunkId: (r.chunk_id as string | null) ?? null,
    seqInChunk: (r.seq_in_chunk as number | null) ?? null,
  };
}

function rowToChapterReadStatus(r: Record<string, unknown>): ChapterReadStatus {
  return {
    bookId: r.book_id as string,
    chapterHref: r.chapter_href as string,
    readSeconds: r.read_seconds as number,
    isRead: Boolean(r.is_read),
    lastActiveAt: r.last_active_at as number,
  };
}

function rowToMmBookStatus(r: Record<string, unknown>): MmBookStatus {
  let phase2Progress: { done: number; total: number } | null = null;
  if (r.phase2_progress) {
    try {
      phase2Progress = JSON.parse(r.phase2_progress as string);
    } catch {
      // ignore
    }
  }
  return {
    bookId: r.book_id as string,
    phase1Done: Boolean(r.phase1_done),
    phase2Done: Boolean(r.phase2_done),
    phase2Progress,
    lastError: (r.last_error as string | null) ?? null,
    embeddingStatus: (r.embedding_status as MmBookStatus['embeddingStatus'] | null) ?? 'pending',
    embeddingModel: (r.embedding_model as string | null) ?? null,
  };
}

// ── 节点读写 ─────────────────────────────────────────────────────────────────

/** 读取某本书的全部未删除论点节点 */
export async function getNewNodes(bookId: string): Promise<NewMindmapNode[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT * FROM mm_nodes
     WHERE book_id = ? AND is_deleted = 0
     ORDER BY sort_order ASC`,
    [bookId],
  );
  return rows.map(rowToNode);
}

/** 读取某本书某章的全部论点节点（用于检查该章是否已提取）*/
export async function getChapterNodes(
  bookId: string,
  chapterRef: string,
): Promise<NewMindmapNode[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT * FROM mm_nodes
     WHERE book_id = ? AND chapter_ref = ? AND is_deleted = 0
     ORDER BY sort_order ASC`,
    [bookId, chapterRef],
  );
  return rows.map(rowToNode);
}

/** 用户编辑节点 label */
export async function updateNodeLabel(id: string, label: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `UPDATE mm_nodes SET label = ?, updated_at = ? WHERE id = ?`,
    [label, Date.now(), id],
  );
}

/** 软删除节点及其所有子孙节点 */
export async function softDeleteNode(id: string, bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  // 递归 CTE 收集所有子孙节点，单条 UPDATE 批量软删除
  await db.execute(
    `UPDATE mm_nodes SET is_deleted = 1, updated_at = ?
     WHERE id IN (
       WITH RECURSIVE descendants(id) AS (
         SELECT id FROM mm_nodes WHERE id = ? AND book_id = ? AND is_deleted = 0
         UNION ALL
         SELECT n.id FROM mm_nodes n
         INNER JOIN descendants d ON n.parent_id = d.id
         WHERE n.is_deleted = 0 AND n.book_id = ?
       )
       SELECT id FROM descendants
     )`,
    [now, id, bookId, bookId],
  );
}

/** 切换节点锁定状态 */
export async function toggleNodeLock(id: string, isLocked: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `UPDATE mm_nodes SET is_locked = ?, updated_at = ? WHERE id = ?`,
    [isLocked ? 1 : 0, Date.now(), id],
  );
}

// ── 句子读写 ─────────────────────────────────────────────────────────────────

/** 读取某节点关联的所有句子（按 seq 排序）*/
export async function getSentencesForNode(nodeId: string): Promise<Sentence[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT s.*
     FROM node_sentences ns
     JOIN sentences s ON ns.sentence_id = s.id
     WHERE ns.node_id = ?
     ORDER BY ns.seq ASC`,
    [nodeId],
  );
  return rows.map(rowToSentence);
}

/** 返回某本书中所有关联了至少一条原文句子的节点 ID 集合（用于大纲视觉区分）*/
export async function getNodeIdsWithSentences(bookId: string): Promise<Set<string>> {
  if (!isTauri()) return new Set();
  const db = await getDb();
  const rows = await db.select<{ node_id: string }[]>(
    `SELECT DISTINCT ns.node_id
     FROM node_sentences ns
     JOIN mm_nodes n ON ns.node_id = n.id
     WHERE n.book_id = ? AND n.is_deleted = 0`,
    [bookId],
  );
  return new Set(rows.map(r => r.node_id));
}

/** 读取某章的所有句子（传给 Worker）*/
export async function getSentencesByChapter(
  bookId: string,
  chapterHref: string,
): Promise<Sentence[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT * FROM sentences
     WHERE book_id = ? AND chapter_href = ?
     ORDER BY ordinal ASC`,
    [bookId, chapterHref],
  );
  return rows.map(rowToSentence);
}

/** 读取某本书所有已完成 Phase 1 的章节 href 列表（优先从 chapter_chunks 读取，降级到 sentences）*/
export async function getAnnotatedChapterHrefs(bookId: string): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();

  // 优先从 chapter_chunks 读取（v6 新路径）
  const chunkRows = await db.select<{ chapter_href: string }[]>(
    `SELECT DISTINCT chapter_href FROM chapter_chunks WHERE book_id = ? ORDER BY summary_order ASC`,
    [bookId],
  );
  if (chunkRows.length > 0) {
    return chunkRows.map((r) => r.chapter_href);
  }

  // 降级：旧路径（v5 数据，无 chapter_chunks）
  const sentRows = await db.select<{ chapter_href: string }[]>(
    `SELECT DISTINCT chapter_href FROM sentences WHERE book_id = ? ORDER BY chapter_href`,
    [bookId],
  );
  return sentRows.map((r) => r.chapter_href);
}

// ── 已读章节状态 ─────────────────────────────────────────────────────────────

/** 读取某本书所有已读章节的 href 集合 */
export async function getReadChapters(bookId: string): Promise<Set<string>> {
  if (!isTauri()) return new Set();
  const db = await getDb();
  const rows = await db.select<{ chapter_href: string }[]>(
    `SELECT chapter_href FROM chapter_read_status WHERE book_id = ? AND is_read = 1`,
    [bookId],
  );
  return new Set(rows.map((r) => r.chapter_href));
}

/** 读取单章节的已读状态 */
export async function getChapterReadStatus(
  bookId: string,
  chapterHref: string,
): Promise<ChapterReadStatus | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT * FROM chapter_read_status WHERE book_id = ? AND chapter_href = ?`,
    [bookId, chapterHref],
  );
  return rows.length > 0 ? rowToChapterReadStatus(rows[0]) : null;
}

/** 写入 / 更新已读章节状态 */
export async function upsertChapterReadStatus(status: ChapterReadStatus): Promise<void> {
  if (!isTauri()) return;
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

/** 读取书籍的两阶段处理状态 */
export async function getMmBookStatus(bookId: string): Promise<MmBookStatus | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT * FROM mm_book_status WHERE book_id = ?`,
    [bookId],
  );
  return rows.length > 0 ? rowToMmBookStatus(rows[0]) : null;
}

/** 标记阶段一完成 */
export async function markPhase1Done(bookId: string): Promise<void> {
  if (!isTauri()) return;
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
  if (!isTauri()) return;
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

/** 写入处理错误信息 */
export async function setBookStatusError(bookId: string, error: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    `INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, last_error, created_at, updated_at)
     VALUES (?, 0, 0, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET last_error = excluded.last_error, updated_at = excluded.updated_at`,
    [bookId, error, now, now],
  );
}

/** 读取所有需要传给 Phase 2 的章节数据（带语义分块，降级到平铺句子）*/
export async function getChunksForProcessing(
  bookId: string,
  chapterHrefs: string[],
  tocTitles: Map<string, string>,
): Promise<ChapterProcessingData[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const result: ChapterProcessingData[] = [];

  for (const href of chapterHrefs) {
    const title = tocTitles.get(href) ?? href;

    // 读取该章的 chapter_chunk（含抽取状态，用于断点续跑）
    const ccRows = await db.select<{ id: string; summary_order: number; extraction_status: string }[]>(
      `SELECT id, summary_order, extraction_status FROM chapter_chunks
       WHERE book_id = ? AND chapter_href = ?
       ORDER BY summary_order ASC LIMIT 1`,
      [bookId, href],
    );

    if (ccRows.length === 0) {
      // 降级：无 chapter_chunk（旧 v5 数据），直接读 sentences
      const sentences = await getSentencesByChapter(bookId, href);
      if (sentences.length === 0) continue;

      // 模拟单一 chunk 结构，让调用方保持一致逻辑
      result.push({
        href,
        title,
        chapterChunkId: `legacy_${href}`,
        extractionStatus: 'pending' as const,
        chunks: [{
          id: `legacy_chunk_${href}`,
          text: sentences.map((s) => s.text).join(''),
          cfiStart: sentences[0]?.cfiRange ?? null,
          sentences: sentences.map((s, idx) => ({
            id: s.id,
            text: s.text,
            seqInChunk: idx + 1,
            cfiRange: s.cfiRange,
            ordinal: s.ordinal,
          })),
        }],
      });
      continue;
    }

    const chapterChunkId = ccRows[0].id;
    const extractionStatus = (ccRows[0].extraction_status ?? 'pending') as import('../types/mindmap').ExtractionStatus;

    // 读取该 chapter_chunk 下所有 paragraph_chunks（按 seq）
    const pcRows = await db.select<{
      id: string;
      text: string;
      cfi_start: string | null;
      seq: number;
    }[]>(
      `SELECT id, text, cfi_start, seq FROM paragraph_chunks
       WHERE chapter_chunk_id = ? ORDER BY seq ASC`,
      [chapterChunkId],
    );

    if (pcRows.length === 0) continue;

    // 读取每个 paragraph_chunk 的句子
    const chunks: ChapterProcessingData['chunks'] = [];
    for (const pc of pcRows) {
      const sentRows = await db.select<{
        id: string;
        text: string;
        seq_in_chunk: number | null;
        cfi_range: string;
        ordinal: number;
      }[]>(
        `SELECT id, text, seq_in_chunk, cfi_range, ordinal
         FROM sentences WHERE chunk_id = ?
         ORDER BY COALESCE(seq_in_chunk, ordinal) ASC`,
        [pc.id],
      );

      if (sentRows.length === 0) continue;

      chunks.push({
        id: pc.id,
        text: pc.text,
        cfiStart: pc.cfi_start,
        sentences: sentRows.map((s, idx) => ({
          id: s.id,
          text: s.text,
          seqInChunk: s.seq_in_chunk ?? idx + 1,
          cfiRange: s.cfi_range,
          ordinal: s.ordinal,
        })),
      });
    }

    if (chunks.length > 0) {
      result.push({ href, title, chapterChunkId, extractionStatus, chunks });
    }
  }

  return result;
}

/** 旧接口保留，方便其他地方使用（内部调用 getChunksForProcessing）*/
export async function getChaptersForWorker(
  bookId: string,
  chapterHrefs: string[],
  tocTitles: Map<string, string>,
): Promise<
  Array<{
    href: string;
    title: string;
    sentences: Array<{ id: string; text: string; cfiRange: string; ordinal: number }>;
  }>
> {
  if (!isTauri()) return [];
  const result = [];
  for (const href of chapterHrefs) {
    const sentences = await getSentencesByChapter(bookId, href);
    result.push({
      href,
      title: tocTitles.get(href) ?? href,
      sentences: sentences.map((s) => ({
        id: s.id,
        text: s.text,
        cfiRange: s.cfiRange,
        ordinal: s.ordinal,
      })),
    });
  }
  return result;
}

/** 更新章节块的抽取状态 */
export async function updateChapterExtractionStatus(
  chapterChunkId: string,
  status: 'processing' | 'done' | 'failed',
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `UPDATE chapter_chunks SET extraction_status = ?, updated_at = ? WHERE id = ?`,
    [status, Date.now(), chapterChunkId],
  );
}

// ── 断点续跑辅助 ─────────────────────────────────────────────────────────────

/**
 * 将上次运行时停留在 `processing` 状态的章节重置为 `pending`。
 * 在每次 Phase 2 启动前调用，确保中断的章节这次能被重新处理。
 */
export async function resetStuckProcessingChapters(bookId: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `UPDATE chapter_chunks
     SET extraction_status = 'pending', updated_at = ?
     WHERE book_id = ? AND extraction_status = 'processing'`,
    [Date.now(), bookId],
  );
}

/**
 * 从已有的 mm_nodes 重建该章节的结构化摘要（用于断点续跑时补全 summaryChain）。
 * 当章节 extraction_status = 'done' 但需要为后续章节提供上下文时使用。
 *
 * 输出格式示例：
 * 核心论点：慢性压力会破坏大脑和身体
 * - 压力-成功循环的陷阱
 * - 慢性压力是致命的
 */
export async function getChapterNodeSummary(
  bookId: string,
  chapterHref: string,
  maxChars = 600,
): Promise<string> {
  if (!isTauri()) return '';
  const db = await getDb();
  const rows = await db.select<{ label: string; detail: string | null; node_type: string }[]>(
    `SELECT label, detail, node_type FROM mm_nodes
     WHERE book_id = ? AND chapter_ref = ? AND is_deleted = 0
       AND node_type IN ('core_argument', 'sub_argument')
     ORDER BY sort_order ASC`,
    [bookId, chapterHref],
  );

  if (rows.length === 0) return '';

  const core = rows.find((r) => r.node_type === 'core_argument');
  const subs = rows.filter((r) => r.node_type === 'sub_argument');

  const lines: string[] = [];
  if (core) lines.push(`核心论点：${core.label}`);
  for (const sub of subs) {
    lines.push(`- ${sub.label}${sub.detail ? `：${sub.detail}` : ''}`);
  }

  return lines.join('\n').slice(0, maxChars);
}

// ── 节点合并辅助（Worker 回调使用）─────────────────────────────────────────

/** 从 DB 读取 node_sentences 关联（用于 store 内存缓存）*/
export async function getNodeSentenceRows(bookId: string): Promise<NodeSentenceRow[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<{ node_id: string; sentence_id: string; seq: number }[]>(
    `SELECT ns.node_id, ns.sentence_id, ns.seq
     FROM node_sentences ns
     JOIN mm_nodes n ON ns.node_id = n.id
     WHERE n.book_id = ? AND n.is_deleted = 0
     ORDER BY ns.seq ASC`,
    [bookId],
  );
  return rows.map((r) => ({ nodeId: r.node_id, sentenceId: r.sentence_id, seq: r.seq }));
}
