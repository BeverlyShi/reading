import { getDb } from './db';
import { isTauri } from './env';
import type {
  MindmapNode, MindmapMeta, PendingBatch,
  BatchStatus, NodeType, NodeSource, BookType,
} from '@/types/mindmap';

type DB = Awaited<ReturnType<typeof getDb>>;

// ── Row types ──────────────────────────────────────────────────────────────

interface NodeRow {
  id: string;
  book_id: string;
  parent_id: string | null;
  label: string;
  detail: string | null;
  source_quote: string | null;
  cfi_hint: string | null;
  node_type: string;
  node_source: string;
  chapter_ref: string | null;
  is_locked: number;
  is_deleted: number;
  sort_order: number;
  position_x: number | null;
  position_y: number | null;
  created_at: number;
  updated_at: number;
}

interface MetaRow {
  book_id: string;
  book_type: string | null;
  root_locked: number;
  last_generated_at: number | null;
  generated_chapters: string | null;
  update_interval_pages: number;
  created_at: number;
}

interface BatchRow {
  id: string;
  book_id: string;
  chapter_href: string;
  text_content: string;
  cfi_start: string | null;
  cfi_end: string | null;
  status: string;
  retry_count: number;
  error_msg: string | null;
  created_at: number;
  updated_at: number;
}

// ── Converters ─────────────────────────────────────────────────────────────

function toNode(row: NodeRow): MindmapNode {
  return {
    id: row.id,
    bookId: row.book_id,
    parentId: row.parent_id,
    label: row.label,
    detail: row.detail,
    sourceQuote: row.source_quote,
    cfiHint: row.cfi_hint,
    nodeType: row.node_type as NodeType,
    nodeSource: row.node_source as NodeSource,
    chapterRef: row.chapter_ref,
    isLocked: row.is_locked === 1,
    isDeleted: row.is_deleted === 1,
    sortOrder: row.sort_order,
    positionX: row.position_x,
    positionY: row.position_y,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMeta(row: MetaRow): MindmapMeta {
  return {
    bookId: row.book_id,
    bookType: (row.book_type as BookType) ?? null,
    rootLocked: row.root_locked === 1,
    lastGeneratedAt: row.last_generated_at,
    generatedChapters: row.generated_chapters ? JSON.parse(row.generated_chapters) : [],
    updateIntervalPages: row.update_interval_pages,
  };
}

function toBatch(row: BatchRow): PendingBatch {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterHref: row.chapter_href,
    textContent: row.text_content,
    cfiStart: row.cfi_start,
    cfiEnd: row.cfi_end,
    status: row.status as BatchStatus,
    retryCount: row.retry_count,
    errorMsg: row.error_msg,
  };
}

// ── Meta ───────────────────────────────────────────────────────────────────

export async function getMeta(bookId: string): Promise<MindmapMeta | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<MetaRow[]>(
    'SELECT * FROM mind_map_meta WHERE book_id = ? LIMIT 1',
    [bookId],
  );
  return rows[0] ? toMeta(rows[0]) : null;
}

export async function upsertMeta(meta: MindmapMeta): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `INSERT INTO mind_map_meta
       (book_id, book_type, root_locked, last_generated_at, generated_chapters, update_interval_pages, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       book_type             = excluded.book_type,
       root_locked           = excluded.root_locked,
       last_generated_at     = excluded.last_generated_at,
       generated_chapters    = excluded.generated_chapters,
       update_interval_pages = excluded.update_interval_pages`,
    [
      meta.bookId,
      meta.bookType,
      meta.rootLocked ? 1 : 0,
      meta.lastGeneratedAt,
      JSON.stringify(meta.generatedChapters),
      meta.updateIntervalPages,
      Date.now(),
    ],
  );
}

// ── Nodes ──────────────────────────────────────────────────────────────────

export async function getNodes(bookId: string): Promise<MindmapNode[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<NodeRow[]>(
    'SELECT * FROM mind_map_nodes WHERE book_id = ? AND is_deleted = 0 ORDER BY sort_order ASC',
    [bookId],
  );
  return rows.map(toNode);
}

export async function upsertNode(node: MindmapNode): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();

  const existing = await db.select<Array<{ is_locked: number }>>(
    'SELECT is_locked FROM mind_map_nodes WHERE id = ? LIMIT 1',
    [node.id],
  );
  if (existing[0]?.is_locked === 1 && node.nodeSource === 'ai') return;

  const now = Date.now();
  await db.execute(
    `INSERT INTO mind_map_nodes
       (id, book_id, parent_id, label, detail, source_quote, cfi_hint,
        node_type, node_source, chapter_ref, is_locked, is_deleted,
        sort_order, position_x, position_y, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       label        = excluded.label,
       detail       = excluded.detail,
       source_quote = excluded.source_quote,
       cfi_hint     = excluded.cfi_hint,
       chapter_ref  = excluded.chapter_ref,
       sort_order   = excluded.sort_order,
       position_x   = excluded.position_x,
       position_y   = excluded.position_y,
       updated_at   = excluded.updated_at`,
    [
      node.id, node.bookId, node.parentId, node.label, node.detail,
      node.sourceQuote, node.cfiHint, node.nodeType, node.nodeSource,
      node.chapterRef, node.isLocked ? 1 : 0, node.isDeleted ? 1 : 0,
      node.sortOrder, node.positionX, node.positionY, node.createdAt, now,
    ],
  );
}

export async function softDeleteNode(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'UPDATE mind_map_nodes SET is_deleted = 1, updated_at = ? WHERE id = ?',
    [Date.now(), id],
  );
}

export async function lockNode(id: string, locked: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'UPDATE mind_map_nodes SET is_locked = ?, updated_at = ? WHERE id = ?',
    [locked ? 1 : 0, Date.now(), id],
  );
}

// ── Pending batches ────────────────────────────────────────────────────────

const STALE_PROCESSING_MS = 5 * 60 * 1000;

export async function getPendingBatches(bookId: string): Promise<PendingBatch[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const staleThreshold = Date.now() - STALE_PROCESSING_MS;

  // Batches stuck in 'processing' after a crash are treated as failed
  await db.execute(
    `UPDATE mind_map_pending_batches
     SET status = 'failed', updated_at = ?
     WHERE book_id = ? AND status = 'processing' AND updated_at < ?`,
    [Date.now(), bookId, staleThreshold],
  );

  const rows = await db.select<BatchRow[]>(
    `SELECT * FROM mind_map_pending_batches
     WHERE book_id = ? AND status IN ('pending', 'failed')
     ORDER BY created_at ASC`,
    [bookId],
  );
  return rows.map(toBatch);
}

export async function createPendingBatch(
  batch: Omit<PendingBatch, 'status' | 'retryCount' | 'errorMsg'>,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();
  await db.execute(
    `INSERT INTO mind_map_pending_batches
       (id, book_id, chapter_href, text_content, cfi_start, cfi_end,
        status, retry_count, error_msg, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?)`,
    [batch.id, batch.bookId, batch.chapterHref, batch.textContent,
     batch.cfiStart, batch.cfiEnd, now, now],
  );
}

export async function updateBatchStatus(
  id: string,
  status: BatchStatus,
  errorMsg?: string,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `UPDATE mind_map_pending_batches
     SET status = ?, error_msg = ?, retry_count = retry_count + ?, updated_at = ?
     WHERE id = ?`,
    [status, errorMsg ?? null, status === 'failed' ? 1 : 0, Date.now(), id],
  );
}

// ── Atomic transactions ────────────────────────────────────────────────────

export async function writeBatchWithNodes(
  batchId: string,
  nodes: MindmapNode[],
  metaPatch: Partial<MindmapMeta> & { bookId: string },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();

  await db.execute('BEGIN');
  try {
    for (const node of nodes) {
      await db.execute(
        `INSERT INTO mind_map_nodes
           (id, book_id, parent_id, label, detail, source_quote, cfi_hint,
            node_type, node_source, chapter_ref, is_locked, is_deleted,
            sort_order, position_x, position_y, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           label        = excluded.label,
           detail       = excluded.detail,
           source_quote = excluded.source_quote,
           cfi_hint     = excluded.cfi_hint,
           sort_order   = excluded.sort_order,
           updated_at   = excluded.updated_at
         WHERE mind_map_nodes.is_locked = 0`,
        [
          node.id, node.bookId, node.parentId, node.label, node.detail,
          node.sourceQuote, node.cfiHint, node.nodeType, node.nodeSource,
          node.chapterRef, node.sortOrder, node.positionX, node.positionY,
          node.createdAt, now,
        ],
      );
    }

    await db.execute(
      `UPDATE mind_map_pending_batches SET status = 'done', updated_at = ? WHERE id = ?`,
      [now, batchId],
    );

    await patchMetaInTx(db, metaPatch, now);
    await db.execute('COMMIT');
  } catch (e) {
    await db.execute('ROLLBACK');
    throw e;
  }
}

export async function rewriteAllNodes(
  bookId: string,
  newNodes: MindmapNode[],
  metaPatch: Partial<MindmapMeta> & { bookId: string },
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const now = Date.now();

  await db.execute('BEGIN');
  try {
    // Preserve locked AI nodes — user explicitly locked them
    await db.execute(
      `UPDATE mind_map_nodes SET is_deleted = 1, updated_at = ?
       WHERE book_id = ? AND node_source = 'ai' AND is_deleted = 0 AND is_locked = 0`,
      [now, bookId],
    );

    for (const node of newNodes) {
      await db.execute(
        `INSERT INTO mind_map_nodes
           (id, book_id, parent_id, label, detail, source_quote, cfi_hint,
            node_type, node_source, chapter_ref, is_locked, is_deleted,
            sort_order, position_x, position_y, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           is_deleted   = 0,
           label        = excluded.label,
           detail       = excluded.detail,
           source_quote = excluded.source_quote,
           cfi_hint     = excluded.cfi_hint,
           sort_order   = excluded.sort_order,
           updated_at   = excluded.updated_at`,
        [
          node.id, node.bookId, node.parentId, node.label, node.detail,
          node.sourceQuote, node.cfiHint, node.nodeType, node.nodeSource,
          node.chapterRef, node.sortOrder, node.positionX, node.positionY,
          node.createdAt, now,
        ],
      );
    }

    await patchMetaInTx(db, metaPatch, now);
    await db.execute('COMMIT');
  } catch (e) {
    await db.execute('ROLLBACK');
    throw e;
  }
}

// ── Private ────────────────────────────────────────────────────────────────

async function patchMetaInTx(
  db: DB,
  meta: Partial<MindmapMeta> & { bookId: string },
  now: number,
): Promise<void> {
  await db.execute(
    `INSERT INTO mind_map_meta
       (book_id, book_type, root_locked, last_generated_at, generated_chapters, update_interval_pages, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       book_type             = COALESCE(excluded.book_type,             mind_map_meta.book_type),
       root_locked           = COALESCE(excluded.root_locked,           mind_map_meta.root_locked),
       last_generated_at     = COALESCE(excluded.last_generated_at,     mind_map_meta.last_generated_at),
       generated_chapters    = COALESCE(excluded.generated_chapters,    mind_map_meta.generated_chapters),
       update_interval_pages = COALESCE(excluded.update_interval_pages, mind_map_meta.update_interval_pages)`,
    [
      meta.bookId,
      meta.bookType ?? null,
      meta.rootLocked != null ? (meta.rootLocked ? 1 : 0) : null,
      meta.lastGeneratedAt ?? null,
      meta.generatedChapters ? JSON.stringify(meta.generatedChapters) : null,
      meta.updateIntervalPages ?? null,
      now,
    ],
  );
}
