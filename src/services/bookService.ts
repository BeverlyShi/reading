import { isTauri } from './env';
import { getDb } from './db';
import { getParser } from './parsers';
import { getFileName } from './fileService';
import type { ParseSource } from './parsers/base';
import type { Book, BookProgress, ReaderSettings, ReaderTheme } from '@/types/book';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';

// ── DB row shapes ──────────────────────────────────────────────────────────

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
  return {
    id: row.id,
    filePath: row.file_path,
    title: row.title,
    author: row.author,
    language: row.language,
    coverData: row.cover_data ?? undefined,
    format: row.format as 'epub',
    totalChars: row.total_chars ?? undefined,
    toc: row.toc ? JSON.parse(row.toc) : undefined,
    createdAt: row.created_at,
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
    db.select<BookRow[]>('SELECT * FROM books ORDER BY created_at DESC'),
    db.select<ProgressRow[]>('SELECT * FROM reading_progress'),
  ]);
  const progressMap = new Map(progresses.map(p => [p.book_id, p]));
  return books.map(row => toBook(row, progressMap.get(row.id)));
}

export async function importBook(
  source: ParseSource,
  onStatsReady?: (bookId: string, totalChars: number) => void,
  onDeepParseError?: (bookId: string, error: string) => void,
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

    // Article: full text already available from quickParse — write immediately
    if (parsed.rawText) {
      await db.execute(
        'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
        [id, parsed.rawText],
      ).catch(err => console.warn('[content_raw article]', err));
    }

    parser.deepParse(source).then(async result => {
      if (result.scanError === 'SCANNED_PDF') {
        onDeepParseError?.(id, 'SCANNED_PDF');
        return;
      }
      const db = await getDb();
      await db.execute('UPDATE books SET total_chars = ? WHERE id = ?', [result.totalChars, id]);
      // PDF: full text extracted during deepParse — write to content_raw
      if (result.rawText) {
        await db.execute(
          'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
          [id, result.rawText],
        ).catch(err => console.warn('[content_raw pdf]', err));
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
  });
}

export async function removeBook(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute('DELETE FROM books WHERE id = ?', [id]);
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
