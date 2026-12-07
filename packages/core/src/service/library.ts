/**
 * 书库领域：契约 books.* 的元数据读写与 progress.*（任务 16b）。服务进程用；没有服务进程时（测试、浏览器预览）
 * 界面的进程内适配器也跑这一份，口径一致。
 *
 * 已实现：books.list / get / findBySourceUrl / cover / toc / patch，progress.get / list / save；
 * 1.8（架构 v2 任务 B4）加导入侧的 books.create / setContent / storedText / transcriptRows / findDuplicate / pendingText、
 * progress.addActiveSeconds、topics.legacyGroups（旧分组表）。
 * 还没实现（回 unavailable）：books.delete / moveToTopic 要连 wiki 文件一起动，随主题与文件写入（任务 14）搬；
 * rawText / chapters / pages / transcript / indexStatus / imagePreview / savePages 随导入类工具（任务 15）搬。
 *
 * 几处口径：
 * - BookMeta.version：books 表没有版本列，这里在服务实例内按资料计数（每次 books.patch +1），重启归零。
 *   只给客户端判断「同一实例里这条元数据新旧」用，不落库。
 * - firstOpenedAt 只记第一次：已经打开过的再给一个时间不覆盖（与老的 `AND first_opened_at IS NULL` 同义），
 *   给 null 才清回未读。
 * - progress.save 可以高频调：同一份资料还没轮到写的那笔会被后来的直接替换（只写最后一笔，前面的调用一起返回），
 *   值和库里一样时不写也不发变更。
 */
import type { ChangeBus, HandlerContext, PartialHandlers } from '../api/client.js';
import { ApiError } from '../api/protocol.js';
import type { BookMeta, ReadingProgress } from '../api/schema.js';
import type { SqlExecutor } from '../db/types.js';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  language: string | null;
  format: string;
  file_path: string;
  rel_path: string | null;
  file_hash: string | null;
  media_path: string | null;
  source_url: string | null;
  transcript_ready: number | null;
  total_chars: number | null;
  created_at: number;
  first_opened_at: number | null;
  ai_summary: string | null;
  tags: string | null;
  topic_id: string | null;
  topic_source: string | null;
  has_cover: number | null;
}

/** books.create 的一行（契约 NewBook） */
export interface NewBookInput {
  id?: string;
  filePath: string;
  title: string;
  author?: string;
  language?: string;
  format: BookMeta['format'];
  coverData?: string | null;
  mediaPath?: string | null;
  toc?: unknown[];
  sourceUrl?: string | null;
  sourceHash?: string | null;
  feedId?: string | null;
  createdAt?: number;
}

interface TranscriptRowOut {
  idx: number;
  startMs: number;
  endMs: number;
  text: string;
  cleanText: string | null;
  paragraph: number | null;
  speakerId: number | null;
}

interface ProgressRow {
  book_id: string;
  cfi_position: string | null;
  progress_percent: number | null;
  current_chapter: string | null;
  last_read_at: number | null;
}

/**
 * 列表用的列：不带封面、目录两个大字段（books.cover / books.toc 单取）。
 * transcript_ready 只对音视频算：转写句落库了才算转写完成（与 core/node/deps 的 browse_library 同口径）。
 */
const META_COLUMNS = [
  'id, title, author, language, format, file_path, rel_path, file_hash, media_path, source_url,',
  'total_chars, created_at, first_opened_at, ai_summary, tags, topic_id, topic_source,',
  "(cover_data IS NOT NULL AND cover_data != '') AS has_cover,",
  "CASE WHEN format = 'transcript' THEN EXISTS(SELECT 1 FROM transcript_segments t WHERE t.book_id = books.id) ELSE 0 END AS transcript_ready",
].join(' ');

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

function toProgress(row: ProgressRow): ReadingProgress {
  return {
    bookId: row.book_id,
    progressPercent: Math.max(0, Math.min(100, Number(row.progress_percent ?? 0))),
    currentChapter: row.current_chapter ?? null,
    lastReadAt: row.last_read_at ?? null,
    position: row.cfi_position ?? null,
  };
}

function sameProgress(a: ReadingProgress, b: ReadingProgress): boolean {
  return a.progressPercent === b.progressPercent && a.currentChapter === b.currentChapter
    && a.lastReadAt === b.lastReadAt && a.position === b.position;
}

/** `data:<mime>;base64,<data>` → { mime, data }；老数据里不是 data URL 的原样放进 data、mime 为空串 */
export function splitDataUrl(raw: string): { mime: string; data: string } {
  const m = /^data:([^;,]*)(;base64)?,/.exec(raw);
  if (!m || !m[2]) return { mime: '', data: raw };
  return { mime: m[1], data: raw.slice(m[0].length) };
}

/** books 与 reading_progress 两张表的仓储：只做存取，不发变更 */
export function libraryRepo(db: SqlExecutor) {
  const versions = new Map<string, number>();
  const toMeta = (row: BookRow): BookMeta => ({
    id: row.id,
    title: row.title,
    author: row.author ?? '',
    language: row.language ?? '',
    format: row.format as BookMeta['format'],
    filePath: row.file_path,
    relPath: row.rel_path || null,
    fileHash: row.file_hash || null,
    mediaPath: row.media_path ?? null,
    sourceUrl: row.source_url ?? null,
    transcriptReady: Boolean(row.transcript_ready),
    totalChars: row.total_chars ?? null,
    createdAt: row.created_at,
    firstOpenedAt: row.first_opened_at ?? null,
    aiSummary: row.ai_summary ?? null,
    tags: parseTags(row.tags),
    topicId: row.topic_id ?? null,
    topicSource: row.topic_source === 'user' ? 'user' : row.topic_source === 'ai' ? 'ai' : null,
    hasCover: Boolean(row.has_cover),
    version: versions.get(row.id) ?? 0,
  });

  return {
    async list(): Promise<BookMeta[]> {
      const rows = await db.select<BookRow[]>(`SELECT ${META_COLUMNS} FROM books ORDER BY created_at DESC`);
      return rows.map(toMeta);
    },
    async get(id: string): Promise<BookMeta | null> {
      const rows = await db.select<BookRow[]>(`SELECT ${META_COLUMNS} FROM books WHERE id = ?`, [id]);
      return rows[0] ? toMeta(rows[0]) : null;
    },
    async findBySourceUrl(url: string): Promise<BookMeta | null> {
      // 同一网址理论上只该有一条，防御性取最近一条
      const rows = await db.select<BookRow[]>(
        `SELECT ${META_COLUMNS} FROM books WHERE source_url = ? ORDER BY created_at DESC LIMIT 1`,
        [url],
      );
      return rows[0] ? toMeta(rows[0]) : null;
    },
    async cover(id: string): Promise<{ mime: string; data: string } | null> {
      const rows = await db.select<Array<{ cover_data: string | null }>>('SELECT cover_data FROM books WHERE id = ?', [id]);
      const raw = rows[0]?.cover_data;
      return raw ? splitDataUrl(raw) : null;
    },
    async toc(id: string): Promise<unknown[]> {
      const rows = await db.select<Array<{ toc: string | null }>>('SELECT toc FROM books WHERE id = ?', [id]);
      const raw = rows[0]?.toc;
      if (!raw) return [];
      try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    },
    /** 改可编辑字段；资料不存在回 null */
    async patch(id: string, patch: {
      title?: string;
      author?: string;
      tags?: string[];
      aiSummary?: string | null;
      firstOpenedAt?: number | null;
      sourceUrl?: string | null;
      totalChars?: number | null;
      relPath?: string | null;
      fileHash?: string | null;
      filePath?: string;
      format?: BookMeta['format'];
    }): Promise<BookMeta | null> {
      const sets: string[] = [];
      const params: unknown[] = [];
      if (patch.title !== undefined) { sets.push('title = ?'); params.push(patch.title); }
      if (patch.author !== undefined) { sets.push('author = ?'); params.push(patch.author); }
      if (patch.tags !== undefined) { sets.push('tags = ?'); params.push(JSON.stringify(patch.tags)); }
      if (patch.aiSummary !== undefined) { sets.push('ai_summary = ?'); params.push(patch.aiSummary); }
      if (patch.firstOpenedAt !== undefined) {
        // 只记第一次；给 null 清回未读
        if (patch.firstOpenedAt === null) sets.push('first_opened_at = NULL');
        else { sets.push('first_opened_at = COALESCE(first_opened_at, ?)'); params.push(patch.firstOpenedAt); }
      }
      if (patch.sourceUrl !== undefined) { sets.push('source_url = ?'); params.push(patch.sourceUrl); }
      if (patch.totalChars !== undefined) { sets.push('total_chars = ?'); params.push(patch.totalChars); }
      if (patch.relPath !== undefined) { sets.push('rel_path = ?'); params.push(patch.relPath); }
      if (patch.fileHash !== undefined) { sets.push('file_hash = ?'); params.push(patch.fileHash); }
      if (patch.filePath !== undefined) { sets.push('file_path = ?'); params.push(patch.filePath); }
      if (patch.format !== undefined) { sets.push('format = ?'); params.push(patch.format); }
      if (sets.length > 0) {
        const r = await db.execute(`UPDATE books SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
        if (r?.rowsAffected === 0) return null;
        versions.set(id, (versions.get(id) ?? 0) + 1);
      }
      return this.get(id);
    },

    /** 导入落一行（1.8 books.create）；给了 rawText 一并存正文 */
    async create(book: NewBookInput, rawText?: string): Promise<BookMeta> {
      const id = book.id ?? globalThis.crypto.randomUUID();
      await db.execute(
        `INSERT INTO books
           (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url, source_hash, feed_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, book.filePath, book.title, book.author ?? '', book.language ?? '', book.coverData ?? null, book.format,
          book.mediaPath ?? null, JSON.stringify(book.toc ?? []), book.createdAt ?? Date.now(), book.sourceUrl ?? null,
          book.sourceHash ?? null, book.feedId ?? null,
        ],
      );
      if (rawText) await this.setContent(id, rawText);
      const meta = await this.get(id);
      if (!meta) throw new Error(`books.create: 写入后读不到 ${id}`);
      return meta;
    },
    /** content_raw 以 book_id 为主键，整份替换 */
    async setContent(id: string, rawText: string): Promise<void> {
      await db.execute(
        `INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)
         ON CONFLICT(book_id) DO UPDATE SET raw_text = excluded.raw_text`,
        [id, rawText],
      );
    },
    async storedText(id: string): Promise<string | null> {
      const rows = await db.select<Array<{ raw_text: string | null }>>('SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1', [id]);
      return rows[0]?.raw_text ?? null;
    },
    async transcriptRows(id: string): Promise<TranscriptRowOut[]> {
      const rows = await db.select<Array<{
        idx: number; start_ms: number; end_ms: number; text: string; clean_text: string | null; paragraph: number | null; speaker_id: number | null;
      }>>(
        'SELECT idx, start_ms, end_ms, text, clean_text, paragraph, speaker_id FROM transcript_segments WHERE book_id = ? ORDER BY idx ASC',
        [id],
      );
      return rows.map(r => ({
        idx: r.idx,
        startMs: r.start_ms,
        endMs: r.end_ms,
        text: r.text,
        cleanText: r.clean_text ?? null,
        paragraph: r.paragraph ?? null,
        speakerId: r.speaker_id ?? null,
      }));
    },
    /** 导入查重：任一条件命中就算，返回已有那份的 id */
    async findDuplicate(q: { filePaths?: string[]; sourceUrls?: string[]; hashes?: string[] }): Promise<string | null> {
      const where: string[] = [];
      const params: unknown[] = [];
      const inList = (column: string, values: string[] | undefined) => {
        const list = [...new Set((values ?? []).filter(Boolean))];
        if (list.length === 0) return;
        where.push(`${column} IN (${list.map(() => '?').join(', ')})`);
        params.push(...list);
      };
      inList('file_path', q.filePaths);
      inList('source_url', q.sourceUrls);
      inList('file_hash', q.hashes);
      inList('source_hash', q.hashes);
      if (where.length === 0) return null;
      const rows = await db.select<Array<{ id: string }>>(`SELECT id FROM books WHERE ${where.join(' OR ')} LIMIT 1`, params);
      return rows[0]?.id ?? null;
    },
    async pendingText(kind: 'pdfPages' | 'bookText'): Promise<Array<{ id: string; format: BookMeta['format']; filePath: string; relPath: string | null }>> {
      const sql = kind === 'pdfPages'
        ? `SELECT id, format, file_path, rel_path FROM books b
           WHERE format = 'pdf' AND NOT EXISTS (SELECT 1 FROM book_pages p WHERE p.book_id = b.id)
           ORDER BY created_at DESC`
        : `SELECT id, format, file_path, rel_path FROM books b
           WHERE rel_path IS NOT NULL AND rel_path <> ''
             AND (format = 'epub'
               OR (format = 'pdf' AND EXISTS (SELECT 1 FROM book_pages p WHERE p.book_id = b.id AND p.page > 0))
               OR (format = 'transcript' AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.book_id = b.id)))
           ORDER BY created_at DESC`;
      const rows = await db.select<Array<{ id: string; format: string; file_path: string; rel_path: string | null }>>(sql);
      return rows.map(r => ({ id: r.id, format: r.format as BookMeta['format'], filePath: r.file_path, relPath: r.rel_path || null }));
    },

    async progressOf(bookId: string): Promise<ReadingProgress | null> {
      const rows = await db.select<ProgressRow[]>(
        'SELECT book_id, cfi_position, progress_percent, current_chapter, last_read_at FROM reading_progress WHERE book_id = ?',
        [bookId],
      );
      return rows[0] ? toProgress(rows[0]) : null;
    },
    async progressList(): Promise<ReadingProgress[]> {
      const rows = await db.select<ProgressRow[]>(
        'SELECT book_id, cfi_position, progress_percent, current_chapter, last_read_at FROM reading_progress',
      );
      return rows.map(toProgress);
    },
    async saveProgress(p: ReadingProgress): Promise<void> {
      await db.execute(
        `INSERT INTO reading_progress (book_id, cfi_position, progress_percent, current_chapter, last_read_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET
           cfi_position     = excluded.cfi_position,
           progress_percent = excluded.progress_percent,
           current_chapter  = excluded.current_chapter,
           last_read_at     = excluded.last_read_at`,
        [p.bookId, p.position, p.progressPercent, p.currentChapter, p.lastReadAt],
      );
    },
  };
}

export type LibraryRepo = ReturnType<typeof libraryRepo>;

/** books.* 元数据与 progress.* 的处理函数：写入后发 book / progress 变更（同一请求一个批次） */
export function createLibraryHandlers(db: SqlExecutor, bus: ChangeBus): PartialHandlers {
  const repo = libraryRepo(db);

  /**
   * 进度合并写：每份资料最多一笔在排队。排着的那笔还没轮到时，后来的直接替换它的值，调用方一起等这一笔；
   * 已经轮到了，后来的再排一笔（数据库队列先进先出，写入顺序不乱）。
   */
  const queued = new Map<string, { value: ReadingProgress; ctx: HandlerContext; done: Promise<void> }>();
  const saveProgress = (value: ReadingProgress, ctx: HandlerContext): Promise<void> => {
    const pending = queued.get(value.bookId);
    if (pending) {
      pending.value = value;
      pending.ctx = ctx;
      return pending.done;
    }
    const entry = { value, ctx, done: Promise.resolve() };
    entry.done = (async () => {
      // 读库要在数据库队列里排队：排队期间接着来的几笔都合进这一笔（只写最后的值）
      let before: ReadingProgress | null;
      try {
        before = await repo.progressOf(value.bookId);
      } finally {
        queued.delete(value.bookId);
      }
      const { value: latest, ctx: by } = entry;
      if (before && sameProgress(before, latest)) return;
      await repo.saveProgress(latest);
      bus.publish(by.origin, by.requestId, [{ entity: 'progress', op: 'upsert', key: latest.bookId, data: latest }]);
    })();
    queued.set(value.bookId, entry);
    return entry.done;
  };

  return {
    'books.list': async () => repo.list(),
    'books.get': async ({ id }) => repo.get(id),
    'books.findBySourceUrl': async ({ url }) => repo.findBySourceUrl(url),
    'books.cover': async ({ id }) => repo.cover(id),
    'books.toc': async ({ id }) => (await repo.toc(id)) as never,
    'books.patch': async ({ id, patch }, ctx) => {
      const meta = await repo.patch(id, patch);
      if (!meta) throw new ApiError('not_found', `没有这份资料：${id}`);
      bus.publish(ctx.origin, ctx.requestId, [{ entity: 'book', op: 'upsert', key: id, data: meta }]);
      return meta;
    },
    'books.storedText': async ({ id }) => repo.storedText(id),
    'books.transcriptRows': async ({ id }) => repo.transcriptRows(id),
    'books.findDuplicate': async q => repo.findDuplicate(q),
    'books.pendingText': async ({ kind }) => repo.pendingText(kind),
    'books.create': async ({ book, rawText }, ctx) => {
      const meta = await repo.create(book, rawText);
      bus.publish(ctx.origin, ctx.requestId, [{ entity: 'book', op: 'upsert', key: meta.id, data: meta }]);
      return meta;
    },
    'books.setContent': async ({ id, rawText, title }, ctx) => {
      if (!(await repo.get(id))) throw new ApiError('not_found', `没有这份资料：${id}`);
      await repo.setContent(id, rawText);
      if (title !== undefined) {
        const meta = await repo.patch(id, { title });
        if (meta) bus.publish(ctx.origin, ctx.requestId, [{ entity: 'book', op: 'upsert', key: id, data: meta }]);
      }
      return null;
    },
    'progress.get': async ({ bookId }) => repo.progressOf(bookId),
    'progress.list': async () => repo.progressList(),
    'progress.save': async (p, ctx) => {
      await saveProgress(p, ctx);
      return null;
    },
    // 阅读计时（任务 B3，原 bookAnalysisService.upsertChapterReadStatus）：按书 + 章覆盖写，不发变更（没有订阅方）
    'progress.saveChapterRead': async ({ bookId, chapterHref, readSeconds, isRead, lastActiveAt }) => {
      await db.execute(
        `INSERT INTO chapter_read_status (book_id, chapter_href, read_seconds, is_read, last_active_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(book_id, chapter_href) DO UPDATE SET
           read_seconds   = excluded.read_seconds,
           is_read        = excluded.is_read,
           last_active_at = excluded.last_active_at`,
        [bookId, chapterHref, readSeconds, isRead ? 1 : 0, lastActiveAt],
      );
      return null;
    },
    // 每天的有效阅读秒数（1.8，原界面 readingStatsService.flushNow）：累加，不发变更
    'progress.addActiveSeconds': async ({ day, seconds }) => {
      await db.execute(
        `INSERT INTO daily_reading_stats(day, active_seconds, updated_at)
         VALUES(?, ?, ?)
         ON CONFLICT(day) DO UPDATE SET
           active_seconds = active_seconds + excluded.active_seconds,
           updated_at     = excluded.updated_at`,
        [day, seconds, Date.now()],
      );
      return null;
    },
    // 旧分组表（1.8，原界面 bookService.getAllTopics）：新建的在前
    'topics.legacyGroups': async () => {
      const rows = await db.select<Array<{ id: string; name: string; summary: string | null; source: string | null }>>(
        'SELECT id, name, summary, source FROM topics ORDER BY created_at DESC',
      );
      return rows.map(r => ({ id: r.id, name: r.name, summary: r.summary ?? null, source: r.source === 'user' ? ('user' as const) : ('ai' as const) }));
    },
  };
}
