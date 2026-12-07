/**
 * commands —— 原 Rust 侧的多表事务命令（src-tauri/src/lib.rs 逐条搬迁）。
 *
 * 这些操作跨多张表且带降级语义，中途失败会留脏数据，故一律走 `BEGIN IMMEDIATE … COMMIT`
 * 单事务，失败 ROLLBACK。SQL 与事务边界与 Rust 版逐句对应，行为不得漂移。
 */
import type { SqlExecutor } from '../db/types.js';
import { chunkFtsTableExists, ftsTokenize, stripBookTitlePrefix } from '../fts/index.js';

function nowMs(): number {
  return Date.now();
}

/** 在单事务里跑一段逻辑：失败 ROLLBACK 并原样抛出。 */
async function inTransaction<T>(db: SqlExecutor, fn: () => Promise<T>): Promise<T> {
  await db.execute('BEGIN IMMEDIATE');
  try {
    const result = await fn();
    await db.execute('COMMIT');
    return result;
  } catch (e) {
    await db.execute('ROLLBACK').catch(() => {});
    throw e;
  }
}

// ── write_chapter_phase1 ────────────────────────────────────────────────────

export interface ChapterChunkInput {
  id: string;
  bookId: string;
  chapterHref: string;
  chapterTitle?: string | null;
  charCount: number;
  cfiStart?: string | null;
  cfiEnd?: string | null;
  summaryOrder: number;
}

export interface ParagraphChunkInput {
  id: string;
  bookId: string;
  chapterChunkId: string;
  text: string;
  charCount: number;
  cfiStart?: string | null;
  cfiEnd?: string | null;
  seq: number;
  /** C1 结构感知切块：属于某个被切成多块的结构组时非空，同组多块共享同一 id。 */
  structGroupId?: string | null;
}

export interface SentenceInput {
  id: string;
  bookId: string;
  chapterHref: string;
  chunkId?: string | null;
  seqInChunk?: number | null;
  ordinal: number;
  text: string;
  cfiRange: string;
  createdAt: number;
}

/**
 * 原子写入一章的语义分块数据（chapter_chunk + paragraph_chunks + sentences）。
 * 幂等：先删该章旧数据再写，支持重跑。
 */
export async function writeChapterPhase1(
  db: SqlExecutor,
  chapterChunk: ChapterChunkInput,
  paragraphChunks: ParagraphChunkInput[],
  sentences: SentenceInput[]
): Promise<void> {
  await inTransaction(db, async () => {
    const now = nowMs();
    // chunk_fts（FTS5 虚表）可能尚未迁移到位（老库迁移在 getDb 时才跑）。
    // 护栏：表不存在则本次跳过全部 FTS 读写，不让分块写入回滚。
    const ftsAvailable = await chunkFtsTableExists(db);

    // 1. 删除该章旧数据（幂等，支持重跑）
    //    先删 chunk_fts（依赖 paragraph_chunks 行还在，须在删 paragraph_chunks 之前）、
    //    再删 sentences（引用 paragraph_chunks）、paragraph_chunks，最后 chapter_chunks
    if (ftsAvailable) {
      await db.execute(
        'DELETE FROM chunk_fts WHERE chunk_id IN ' +
          '(SELECT id FROM paragraph_chunks WHERE chapter_chunk_id IN ' +
          '(SELECT id FROM chapter_chunks WHERE book_id = ? AND chapter_href = ?))',
        [chapterChunk.bookId, chapterChunk.chapterHref]
      );
    }

    await db.execute('DELETE FROM sentences WHERE book_id = ? AND chapter_href = ?', [
      chapterChunk.bookId,
      chapterChunk.chapterHref,
    ]);

    await db.execute(
      'DELETE FROM paragraph_chunks WHERE chapter_chunk_id IN ' +
        '(SELECT id FROM chapter_chunks WHERE book_id = ? AND chapter_href = ?)',
      [chapterChunk.bookId, chapterChunk.chapterHref]
    );

    await db.execute('DELETE FROM chapter_chunks WHERE book_id = ? AND chapter_href = ?', [
      chapterChunk.bookId,
      chapterChunk.chapterHref,
    ]);

    // 2. 插入 chapter_chunk
    await db.execute(
      `INSERT OR IGNORE INTO chapter_chunks
          (id, book_id, chapter_href, chapter_title, char_count,
           cfi_start, cfi_end, summary_order, extraction_status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [
        chapterChunk.id,
        chapterChunk.bookId,
        chapterChunk.chapterHref,
        chapterChunk.chapterTitle ?? null,
        chapterChunk.charCount,
        chapterChunk.cfiStart ?? null,
        chapterChunk.cfiEnd ?? null,
        chapterChunk.summaryOrder,
        now,
        now,
      ]
    );

    // 3. 插入 paragraph_chunks（同时落 FTS 分词）
    for (const pc of paragraphChunks) {
      await db.execute(
        `INSERT OR IGNORE INTO paragraph_chunks
              (id, book_id, chapter_chunk_id, text, char_count, cfi_start, cfi_end, seq, struct_group_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          pc.id,
          pc.bookId,
          pc.chapterChunkId,
          pc.text,
          pc.charCount,
          pc.cfiStart ?? null,
          pc.cfiEnd ?? null,
          pc.seq,
          pc.structGroupId ?? null,
        ]
      );

      if (ftsAvailable) {
        await db.execute('INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?, ?, ?)', [
          ftsTokenize(pc.text),
          pc.id,
          pc.bookId,
        ]);
      }
    }

    // 4. 插入 sentences（带 chunk_id / seq_in_chunk）
    for (const s of sentences) {
      await db.execute(
        `INSERT OR IGNORE INTO sentences
              (id, book_id, chapter_href, chunk_id, seq_in_chunk, ordinal, text, cfi_range, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          s.id,
          s.bookId,
          s.chapterHref,
          s.chunkId ?? null,
          s.seqInChunk ?? null,
          s.ordinal,
          s.text,
          s.cfiRange,
          s.createdAt,
        ]
      );
    }

    // 5. 触碰 mm_book_status（确保记录存在）
    await db.execute(
      `INSERT INTO mm_book_status (book_id, phase1_done, phase2_done, created_at, updated_at)
        VALUES (?, 0, 0, ?, ?)
        ON CONFLICT(book_id) DO UPDATE SET updated_at = excluded.updated_at`,
      [chapterChunk.bookId, now, now]
    );
  });
}

// ── update_chunk_contexts_batch ─────────────────────────────────────────────

export interface ChunkContextInput {
  chunkId: string;
  bookId: string;
  contextText: string;
}

/**
 * 批量写入 chunk 的上下文注释（单事务逐条）：
 * 1. UPDATE paragraph_chunks.context_text
 * 2. chunk_fts 已就绪时，取该行原 text 与新 context_text 拼接重新分词，UPDATE tokens
 */
export async function updateChunkContextsBatch(
  db: SqlExecutor,
  items: ChunkContextInput[]
): Promise<void> {
  await inTransaction(db, async () => {
    const ftsAvailable = await chunkFtsTableExists(db);

    for (const item of items) {
      await db.execute('UPDATE paragraph_chunks SET context_text = ? WHERE id = ?', [
        item.contextText,
        item.chunkId,
      ]);

      if (!ftsAvailable) continue;

      const rows = await db.select<Array<{ text: string }>>(
        'SELECT text FROM paragraph_chunks WHERE id = ?',
        [item.chunkId]
      );
      if (rows.length === 0) continue;

      // C4：分词前先剥掉 context_text 开头的旧版书名前缀。
      const tokens = ftsTokenize(`${stripBookTitlePrefix(item.contextText)}\n${rows[0].text}`);
      const r = await db.execute('UPDATE chunk_fts SET tokens = ? WHERE chunk_id = ?', [
        tokens,
        item.chunkId,
      ]);
      if (r.rowsAffected === 0) {
        // 该 chunk 在 chunk_fts 里本来就没有行（老库从未跑过 backfillChunkFts）：
        // 裸 UPDATE 会静默丢失这次更新——改走 INSERT 兜底，避免 BM25 永远召回不到它。
        await db.execute('INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?, ?, ?)', [
          tokens,
          item.chunkId,
          item.bookId,
        ]);
      }
    }
  });
}

// ── delete_book_with_degrade ────────────────────────────────────────────────

/**
 * 删一本书：软删该书的 canvas 书锚行（节点/簇/边）+ 清悬空 project_books 成员行 +
 * DELETE books（经 FK CASCADE 清 content_raw / chunks / translations / kg_* 子表）。
 * project 锚的研究产出不被触及——「内容随来源走、思考永远留下」。
 *
 * CASCADE 需 FK 开启；`PRAGMA foreign_keys` 是 per-connection 且事务内设置无效，
 * 故先在事务外置 ON（node:sqlite / plugin-sql 都是单连接语义）。
 */
export async function deleteBookWithDegrade(db: SqlExecutor, bookId: string): Promise<void> {
  await db.execute('PRAGMA foreign_keys = ON');

  await inTransaction(db, async () => {
    // 1. 软删书锚 canvas 行（节点/簇/边）；project 锚行（book_id IS NULL）不受影响
    for (const sql of [
      'UPDATE canvas_nodes    SET is_deleted = 1 WHERE book_id = ? AND is_deleted = 0',
      'UPDATE canvas_clusters SET is_deleted = 1 WHERE book_id = ? AND is_deleted = 0',
      'UPDATE canvas_edges    SET is_deleted = 1 WHERE book_id = ? AND is_deleted = 0',
    ]) {
      await db.execute(sql, [bookId]);
    }

    // 2. 清该书在各项目的引用成员行（避免悬空 project_books）
    await db.execute('DELETE FROM project_books WHERE book_id = ?', [bookId]);

    // 2b. 清该书在 canvas_node_sources 中的孤儿行（无 FK，代码维护完整性 —— BEV-244）
    await db.execute('DELETE FROM canvas_node_sources WHERE book_id = ?', [bookId]);

    // 3. 删书本体 —— FK CASCADE 清 content_raw / chunks / translations / kg_* 等子表
    await db.execute('DELETE FROM books WHERE id = ?', [bookId]);

    // 4. 级联删不到的两样（任务 16b 从界面 removeBook 挪进来，和删书同一个事务）：
    //    全文检索行（fts5 虚表没有外键）；订阅条目的「已收录」指向（不建外键，置空让条目退回没收录）
    if (await chunkFtsTableExists(db)) await db.execute('DELETE FROM chunk_fts WHERE book_id = ?', [bookId]);
    await db.execute('UPDATE feed_items SET saved_book_id = NULL WHERE saved_book_id = ?', [bookId]);
  });
}

// ── delete_topic_with_degrade ───────────────────────────────────────────────

/**
 * 删除主题（硬删，含项目层降级）：
 *   1. 该主题名下所有项目（含历史软删）连同其 project 锚画布产出整体硬删——project_id
 *      在 canvas_* 是裸列、无 FK，须按 project_id 显式删；project_books / project_node_* /
 *      canvas_layout / synthesis_sources 也是无 FK 裸表，硬删须显式清，否则留孤儿。
 *   2. 成员书 topic_id→NULL 回未分类（书本体与其数据键在 book_id，永不丢）。
 *   3. 删 topics 行。
 */
export async function deleteTopicWithDegrade(db: SqlExecutor, topicId: string): Promise<void> {
  await db.execute('PRAGMA foreign_keys = ON');

  await inTransaction(db, async () => {
    // 1. 该主题名下所有项目（含历史软删行）——逐个硬删其项目层全部数据
    const projects = await db.select<Array<{ id: string }>>(
      'SELECT id FROM projects WHERE source_topic_id = ?',
      [topicId]
    );
    for (const { id: pid } of projects) {
      // synthesis_sources 须在删 canvas_nodes 前清（靠子查询取节点）；
      // 删 canvas_clusters 会经 cluster_id CASCADE 连带删簇内节点，剩余游离节点由其后显式删收尾。
      for (const sql of [
        'DELETE FROM synthesis_sources WHERE synth_node_id IN (SELECT id FROM canvas_nodes WHERE project_id = ?)',
        "DELETE FROM canvas_layout WHERE scope_kind = 'project' AND scope_id = ?",
        'DELETE FROM project_node_inclusions WHERE project_id = ?',
        'DELETE FROM project_node_overrides  WHERE project_id = ?',
        'DELETE FROM project_books           WHERE project_id = ?',
        'DELETE FROM canvas_edges            WHERE project_id = ?',
        // 删簇前清理关联的无 FK 表（cluster_merged_sources、cluster_embeddings），防孤儿行
        'DELETE FROM cluster_merged_sources WHERE cluster_id IN (SELECT id FROM canvas_clusters WHERE project_id = ?)',
        'DELETE FROM cluster_embeddings     WHERE cluster_id IN (SELECT id FROM canvas_clusters WHERE project_id = ?)',
        'DELETE FROM canvas_clusters         WHERE project_id = ?',
        'DELETE FROM canvas_nodes            WHERE project_id = ?',
      ]) {
        await db.execute(sql, [pid]);
      }
    }

    // 2. 删项目行
    await db.execute('DELETE FROM projects WHERE source_topic_id = ?', [topicId]);

    // 3. 成员书回未分类（topic_source 置 'ai' 交还 AI 重聚类）；书本体与数据不动
    await db.execute(
      "UPDATE books SET topic_id = NULL, topic_source = 'ai' WHERE topic_id = ?",
      [topicId]
    );

    // 4. 删主题
    await db.execute('DELETE FROM topics WHERE id = ?', [topicId]);
  });
}

// ── move_book_to_topic ──────────────────────────────────────────────────────

/** 主题对应的活项目（未建项目时为 null，等「深入研究」时建 + 开场对账兜底）。 */
async function projectOfTopic(db: SqlExecutor, topicId: string): Promise<string | null> {
  const rows = await db.select<Array<{ id: string }>>(
    'SELECT id FROM projects WHERE source_topic_id = ? AND is_deleted = 0 LIMIT 1',
    [topicId]
  );
  return rows[0]?.id ?? null;
}

/**
 * 移动书到主题（原子）。语义与 Rust 版逐句对应：
 *   1. UPDATE books 落新主题与 topic_source；
 *   2. 跨主题时：脱离旧主题项目（撤成员 + 撤并入 + 软删旧项目的该书内容节点，
 *      canvas_layout 坐标行保留为 inert，便于撤销复位）；接入新主题项目（补成员行）。
 */
export async function moveBookToTopic(
  db: SqlExecutor,
  bookId: string,
  topicId: string | null,
  source: string
): Promise<void> {
  await inTransaction(db, async () => {
    const rows = await db.select<Array<{ topic_id: string | null }>>(
      'SELECT topic_id FROM books WHERE id = ?',
      [bookId]
    );
    const oldTopic = rows[0]?.topic_id ?? null;

    await db.execute('UPDATE books SET topic_id = ?, topic_source = ? WHERE id = ?', [
      topicId,
      source,
      bookId,
    ]);

    // 同主题（含撤销到原位）→ 无需同步项目成员关系
    if (oldTopic === topicId) return;

    if (oldTopic) {
      const oldPid = await projectOfTopic(db, oldTopic);
      if (oldPid) {
        for (const sql of [
          'DELETE FROM project_books WHERE project_id = ? AND book_id = ?',
          'DELETE FROM project_included_books WHERE project_id = ? AND book_id = ?',
          "UPDATE canvas_nodes SET is_deleted = 1 WHERE project_id = ? AND node_type = 'content' AND content_book_id = ?",
        ]) {
          await db.execute(sql, [oldPid, bookId]);
        }
      }
    }

    if (topicId) {
      const newPid = await projectOfTopic(db, topicId);
      if (newPid) {
        await db.execute(
          'INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)',
          [newPid, bookId, nowMs()]
        );
      }
    }
  });
}
