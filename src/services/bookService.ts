import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getDb } from './db';
import { getParser } from './parsers';
import { getFileName } from './fileService';
import { enqueueLightweightAi, type LightweightAiResult } from './lightweightAiService';
import type { ParseSource } from './parsers/base';
import type { Book, BookProgress, ReaderSettings, ReaderTheme, Topic, TopicSource } from '@/types/book';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';

// ── DB row shapes ──────────────────────────────────────────────────────────

export type LightweightAiCallback = (bookId: string, result: LightweightAiResult) => void;

interface BookRow {
  id: string;
  file_path: string;
  title: string;
  author: string;
  language: string;
  cover_data: string | null;
  format: string;
  total_chars: number | null;
  toc: string | null;
  created_at: number;
  ai_summary: string | null;
  tags: string | null;
  topic_id: string | null;
  topic_source: string | null;
}

interface ProgressRow {
  book_id: string;
  cfi_position: string | null;
  progress_percent: number;
  current_chapter: string | null;
  last_read_at: number | null;
}

// ── Mapping ────────────────────────────────────────────────────────────────

function toBook(row: BookRow, progress?: ProgressRow): Book {
  let tags: string[] | undefined;
  try {
    const parsed = JSON.parse(row.tags ?? '[]');
    tags = Array.isArray(parsed) ? parsed : undefined;
  } catch {
    tags = undefined;
  }

  return {
    id: row.id,
    filePath: row.file_path,
    title: row.title,
    author: row.author,
    language: row.language,
    coverData: row.cover_data ?? undefined,
    format: row.format as Book['format'],
    totalChars: row.total_chars ?? undefined,
    toc: row.toc ? JSON.parse(row.toc) : undefined,
    createdAt: row.created_at,
    aiSummary: row.ai_summary ?? undefined,
    tags,
    topicId: row.topic_id ?? null,
    topicSource: row.topic_source === 'user' ? 'user' : 'ai',
    progress: progress
      ? {
          progressPercent: progress.progress_percent,
          currentChapter: progress.current_chapter ?? undefined,
          lastReadAt: progress.last_read_at ?? undefined,
          cfiPosition: progress.cfi_position ?? undefined,
        }
      : undefined,
  };
}

// ── Public API ─────────────────────────────────────────────────────────────

export async function getAllBooks(): Promise<Book[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const [books, progresses] = await Promise.all([
    db.select<BookRow[]>(
      'SELECT id, file_path, title, author, language, cover_data, format, total_chars, toc, created_at, ai_summary, tags, topic_id, topic_source FROM books ORDER BY created_at DESC',
    ),
    db.select<ProgressRow[]>('SELECT * FROM reading_progress'),
  ]);
  const progressMap = new Map(progresses.map(p => [p.book_id, p]));
  return books.map(row => toBook(row, progressMap.get(row.id)));
}

export async function importBook(
  source: ParseSource,
  onStatsReady?: (bookId: string, totalChars: number) => void,
  onDeepParseError?: (bookId: string, error: string) => void,
  onLightweightAiDone?: LightweightAiCallback,
): Promise<Book> {
  const filePath = source.path;

  if (isTauri()) {
    const db = await getDb();
    const existing = await db.select<BookRow[]>(
      'SELECT id FROM books WHERE file_path = ? LIMIT 1',
      [filePath]
    );
    if (existing.length > 0) throw new Error('DUPLICATE');
  }

  const parser = getParser(source);
  const parsed = await parser.quickParse(source);

  console.log(`[importBook] quickParse 完成 format=${parsed.format} title="${parsed.title}" rawText=${parsed.rawText?.length ?? 0}字 seedText=${parsed.seedText?.length ?? 0}字`);

  const id = crypto.randomUUID();
  const now = Date.now();

  const fallback = parsed.format === 'article'
    ? (() => { try { return new URL(filePath).hostname; } catch { return ''; } })()
    : getFileName(filePath).replace(/\.(epub|pdf)$/i, '');
  const title = parsed.title || fallback || '未知书名';

  const sourceUrl = parsed.format === 'article' ? filePath : null;

  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books
         (id, file_path, title, author, language, cover_data, format, toc, created_at, source_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, filePath, title, parsed.author, parsed.language,
       parsed.coverData, parsed.format, JSON.stringify(parsed.toc), now, sourceUrl]
    );

    // ── quickParse 完成后立即触发 lightweight AI ─────────────────────────────
    // Article：rawText 是完整正文
    // EPUB：seedText 是书名 + 作者 + 目录章节标题（无 item.load()，无 ReadableStream 风险）
    // PDF：quickParse 无正文，等 deepParse 完成后触发
    if (parsed.rawText) {
      await db.execute(
        'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
        [id, parsed.rawText],
      ).catch(err => console.warn('[content_raw article]', err));
      console.log(`[importBook] 触发轻量 AI（article），种子文本 ${parsed.rawText.length} 字`);
      enqueueLightweightAi(id, parsed.rawText, onLightweightAiDone);
    } else if (parsed.seedText) {
      console.log(`[importBook] 触发轻量 AI（epub quickParse），种子文本 ${parsed.seedText.length} 字`);
      enqueueLightweightAi(id, parsed.seedText, onLightweightAiDone);
    } else {
      console.warn(`[importBook] 无种子文本，跳过轻量 AI — format=${parsed.format} rawText=${JSON.stringify(parsed.rawText)} seedText=${JSON.stringify(parsed.seedText)}`);
    }

    parser.deepParse(source).then(async result => {
      if (result.scanError === 'SCANNED_PDF') {
        onDeepParseError?.(id, 'SCANNED_PDF');
        return;
      }
      const db = await getDb();
      await db.execute('UPDATE books SET total_chars = ? WHERE id = ?', [result.totalChars, id]);
      if (result.rawText) {
        // PDF：deepParse 完成后才有正文
        await db.execute(
          'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
          [id, result.rawText],
        ).catch(err => console.warn('[content_raw pdf]', err));
        console.log(`[importBook] 触发轻量 AI（pdf deepParse），种子文本 1500 字`);
        enqueueLightweightAi(id, result.rawText.slice(0, 1500), onLightweightAiDone);
      } else if (result.seedText && !parsed.seedText) {
        // EPUB deepParse 成功且 quickParse 未触发时的补充（通常不会走到这里）
        console.log(`[importBook] 触发轻量 AI（epub deepParse 补充），种子文本 ${result.seedText.length} 字`);
        enqueueLightweightAi(id, result.seedText, onLightweightAiDone);
      }
      onStatsReady?.(id, result.totalChars);
    }).catch(err => console.warn('[deepParse]', err));
  } else {
    parser.deepParse(source).then(result => {
      if (!result.scanError) onStatsReady?.(id, result.totalChars);
    }).catch(err => console.warn('[deepParse]', err));
  }

  return toBook({
    id, file_path: filePath, title,
    author: parsed.author, language: parsed.language,
    cover_data: parsed.coverData, format: parsed.format,
    total_chars: null, toc: JSON.stringify(parsed.toc), created_at: now,
    ai_summary: null, tags: null, topic_id: null, topic_source: null,
  });
}

/**
 * 删一本书（BEV-173 / A-5）：走 Rust 原子命令 `delete_book_with_degrade`——软删该书的 canvas
 * 书锚行 + 清悬空 project_books + DELETE books(CASCADE 清子表)。project 锚的研究产出不被触及。
 * 注：A-2 已摘掉 canvas_*→books 的 CASCADE，故必须由应用层显式降级，不能再裸 DELETE（否则 canvas 行变孤儿）。
 */
export async function removeBook(id: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('delete_book_with_degrade', { input: { bookId: id } });
}

export async function updateBookMeta(
  id: string,
  data: Partial<Pick<Book, 'title' | 'author'>>
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const fields: string[] = [];
  const values: unknown[] = [];
  if (data.title !== undefined) { fields.push('title = ?'); values.push(data.title); }
  if (data.author !== undefined) { fields.push('author = ?'); values.push(data.author); }
  if (!fields.length) return;
  values.push(id);
  await db.execute(`UPDATE books SET ${fields.join(', ')} WHERE id = ?`, values);
}

export async function saveProgress(
  bookId: string,
  progress: BookProgress
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `INSERT INTO reading_progress
       (book_id, cfi_position, progress_percent, current_chapter, last_read_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET
       cfi_position     = excluded.cfi_position,
       progress_percent = excluded.progress_percent,
       current_chapter  = excluded.current_chapter,
       last_read_at     = excluded.last_read_at`,
    [
      bookId,
      progress.cfiPosition ?? null,
      progress.progressPercent,
      progress.currentChapter ?? null,
      progress.lastReadAt ?? null,
    ]
  );
}

export async function getReaderSettings(): Promise<ReaderSettings> {
  if (!isTauri()) return { ...READER_SETTINGS_DEFAULTS };
  const db = await getDb();
  const rows = await db.select<Array<{ key: string; value: string }>>(
    "SELECT key, value FROM settings WHERE key IN ('reader_font_family', 'reader_font_size', 'reader_theme')"
  );
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return {
    fontFamily: map['reader_font_family'] ?? READER_SETTINGS_DEFAULTS.fontFamily,
    fontSize:   map['reader_font_size'] ? Number(map['reader_font_size']) : READER_SETTINGS_DEFAULTS.fontSize,
    theme:      (map['reader_theme'] as ReaderTheme) ?? READER_SETTINGS_DEFAULTS.theme,
  };
}

export async function saveReaderSettings(patch: Partial<ReaderSettings>): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const pairs: [string, string][] = [];
  if (patch.fontFamily !== undefined) pairs.push(['reader_font_family', patch.fontFamily]);
  if (patch.fontSize   !== undefined) pairs.push(['reader_font_size',   String(patch.fontSize)]);
  if (patch.theme      !== undefined) pairs.push(['reader_theme',       patch.theme]);
  for (const [k, v] of pairs) {
    await db.execute(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [k, v]
    );
  }
}

export async function getPanelWidth(defaultWidth: number): Promise<number> {
  if (!isTauri()) return defaultWidth;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'mindmap_panel_width'"
  );
  const v = Number(rows[0]?.value);
  return Number.isFinite(v) && v >= 320 ? v : defaultWidth;
}

export async function savePanelWidth(width: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('mindmap_panel_width', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [String(Math.round(width))]
  );
}

// 通用面板宽度读写（AI 对话面板、右侧画布/知识图谱面板）
export async function getPanelWidthByKey(key: string, defaultWidth: number): Promise<number> {
  if (!isTauri()) return defaultWidth;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    'SELECT value FROM settings WHERE key = ?',
    [key],
  );
  const v = Number(rows[0]?.value);
  return Number.isFinite(v) && v >= 200 ? v : defaultWidth;
}

export async function savePanelWidthByKey(key: string, width: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, String(Math.round(width))],
  );
}

export async function getMindmapLayoutDirection(): Promise<'left-right' | 'top-down'> {
  if (!isTauri()) return 'left-right';
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'mindmap_layout_direction'"
  );
  const v = rows[0]?.value;
  return v === 'top-down' ? 'top-down' : 'left-right';
}

export async function saveMindmapLayoutDirection(direction: 'left-right' | 'top-down'): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('mindmap_layout_direction', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [direction]
  );
}

// BEV-144：画布删除簇「以后不再提示」偏好——勾选后后续删除簇直接执行、不再弹确认框（全局，单用户）
export async function getCanvasSkipDeleteConfirm(): Promise<boolean> {
  if (!isTauri()) return false;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'canvas_skip_delete_cluster_confirm'"
  );
  return rows[0]?.value === 'true';
}

export async function saveCanvasSkipDeleteConfirm(skip: boolean): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('canvas_skip_delete_cluster_confirm', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [skip ? 'true' : 'false']
  );
}

// BEV-185：内容库「分组方式」偏好——单视图 + 「按主题分组/不分组」开关。
// 默认按主题分组（主题是核心组织维度）；用户手动选择后持久化、跨会话恢复（优先于默认）。
export type LibraryGroupMode = 'grouped' | 'flat';

export async function getLibraryGroupMode(): Promise<LibraryGroupMode> {
  if (!isTauri()) return 'grouped';
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'library_group_mode'"
  );
  return rows[0]?.value === 'flat' ? 'flat' : 'grouped';
}

export async function saveLibraryGroupMode(mode: LibraryGroupMode): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('library_group_mode', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [mode]
  );
}

// BEV-185：分组态下各主题分组的折叠状态——存折叠（collapsed）的分组键数组。
// 键 = topic.id；「未归类」分组用 '__none__'（与 TopicsView 的 UNCLASSIFIED 对齐）。
export async function getLibraryCollapsedTopics(): Promise<string[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'library_collapsed_topics'"
  );
  try {
    const parsed = JSON.parse(rows[0]?.value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export async function saveLibraryCollapsedTopics(ids: string[]): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('library_collapsed_topics', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [JSON.stringify(ids)]
  );
}

// ── 主题组织（BEV-159 / C）─────────────────────────────────────────────────
// 三原则：来源标识（source 列）/ 手动优先（手动动作置 'user'，AI 永不覆盖）/ 轻重分工（主题只组织不研究）。

export async function getAllTopics(): Promise<Topic[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  // 创建时间倒序：新建的主题永远出现在主题视图最上面（验收反馈）
  const rows = await db.select<Array<{ id: string; name: string; source: string | null }>>(
    'SELECT id, name, source FROM topics ORDER BY created_at DESC',
  );
  return rows.map(r => ({ id: r.id, name: r.name, source: r.source === 'user' ? 'user' : 'ai' }));
}

/** 新建用户主题（source='user'，AI 永不解散/改名）。同名主题已存在时报错。 */
export async function createTopic(name: string): Promise<Topic> {
  const normalized = name.trim();
  if (!normalized) throw new Error('主题名不能为空');
  if (!isTauri()) return { id: crypto.randomUUID(), name: normalized, source: 'user' };
  const db = await getDb();
  const dup = await db.select<Array<{ id: string }>>(
    'SELECT id FROM topics WHERE name = ? COLLATE NOCASE LIMIT 1',
    [normalized],
  );
  if (dup.length > 0) throw new Error(`主题「${normalized}」已存在`);
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.execute(
    "INSERT INTO topics (id, name, source, created_at, updated_at) VALUES (?, ?, 'user', ?, ?)",
    [id, normalized, now, now],
  );
  return { id, name: normalized, source: 'user' };
}

/** 主题改名。手动动作 → source 置 'user'（此后 AI 不得解散/改名，AC4）。 */
export async function renameTopic(id: string, name: string): Promise<void> {
  const normalized = name.trim();
  if (!normalized) throw new Error('主题名不能为空');
  if (!isTauri()) return;
  const db = await getDb();
  const dup = await db.select<Array<{ id: string }>>(
    'SELECT id FROM topics WHERE name = ? COLLATE NOCASE AND id != ? LIMIT 1',
    [normalized, id],
  );
  if (dup.length > 0) throw new Error(`主题「${normalized}」已存在`);
  await db.execute(
    "UPDATE topics SET name = ?, source = 'user', updated_at = ? WHERE id = ?",
    [normalized, Date.now(), id],
  );
}

/**
 * 删除主题（BEV-159 验收补充）：
 * - 主题内书籍回到未归类并解除钉住（topic_source 置 'ai'，交还 AI 下次重新聚类）
 * - 该主题派生的知识图谱数据一并清除——先删子表（kg_relations/kg_nodes，
 *   其 sources/embeddings 子表靠 ON DELETE CASCADE 跟随），再删 topics 行，避免 FK 孤儿
 * - 有活跃研究项目的主题由 UI 层拦截（须先解散项目），此处不做校验
 */
export async function deleteTopic(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute('DELETE FROM kg_relations WHERE topic_id = ?', [id]);
  await db.execute('DELETE FROM kg_nodes WHERE topic_id = ?', [id]);
  await db.execute("UPDATE books SET topic_id = NULL, topic_source = 'ai' WHERE topic_id = ?", [id]);
  await db.execute('DELETE FROM topics WHERE id = ?', [id]);
}

/**
 * 把内容移动到主题（topicId=null 表示移回未归类）。手动动作 → topic_source 置 'user'：
 * 这本书被钉住（📌），AI 重聚类永不再挪它（AC4 硬约束）。
 * source 参数仅供「撤销移动」还原现场使用（撤回到 'ai' 时书重新交还给 AI 管理）。
 */
export async function moveBookToTopic(
  bookId: string,
  topicId: string | null,
  source: TopicSource = 'user',
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'UPDATE books SET topic_id = ?, topic_source = ? WHERE id = ?',
    [topicId, source, bookId],
  );
}
