import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getDb } from './db';
import { getParser } from './parsers';
import { getFileName } from './fileService';
import { clampTitle } from '@/utils/titleUtils';
import { enqueueLightweightAi, stripHtml, type LightweightAiResult } from './lightweightAiService';
import { isPodcastUrl, isUnsupportedPodcastUrl, resolvePodcastEpisode } from './podcast';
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
  media_path: string | null;
  source_url: string | null;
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
    mediaPath: row.media_path ?? undefined,
    sourceUrl: row.source_url ?? undefined,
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

// ── BEV-189：扫描版 PDF 书名信息量判断 ─────────────────────────────────────
// 低信息量书名不值得让 AI 猜主题（猜出来大概率是错的，比留在未归类更糟）。
// 满足任一条件即视为低信息量：纯数字/日期格式、长度 < 4 个字符、通用词开头。
const LOW_INFO_PREFIXES = ['扫描件', '文档', '未命名', 'scan', 'untitled', 'document', 'img', 'doc'];

export function isLowInfoTitle(title: string): boolean {
  const t = title.trim();
  if (t.length < 4) return true;
  // 纯数字/日期/序号（允许分隔符：- _ . 空格）
  if (/^[\d\-_.\s年月日]+$/.test(t)) return true;
  const lower = t.toLowerCase();
  return LOW_INFO_PREFIXES.some(p => lower.startsWith(p));
}

// ── Public API ─────────────────────────────────────────────────────────────

export async function getAllBooks(): Promise<Book[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const [books, progresses, transcriptReady] = await Promise.all([
    db.select<BookRow[]>(
      'SELECT id, file_path, title, author, language, cover_data, format, media_path, source_url, total_chars, toc, created_at, ai_summary, tags, topic_id, topic_source FROM books ORDER BY created_at DESC',
    ),
    db.select<ProgressRow[]>('SELECT * FROM reading_progress'),
    // BEV-215：已有转写句的 transcript 才算「转写完成」，用于消除卡片「待解析」占位
    db.select<Array<{ book_id: string }>>('SELECT DISTINCT book_id FROM transcript_segments'),
  ]);
  const progressMap = new Map(progresses.map(p => [p.book_id, p]));
  const readySet = new Set(transcriptReady.map(r => r.book_id));
  return books.map(row => {
    const b = toBook(row, progressMap.get(row.id));
    if (row.format === 'transcript') b.transcriptReady = readySet.has(row.id);
    return b;
  });
}

/** 只含书目标识的轻量投影，见 getBookDigests */
export interface BookDigest {
  id: string;
  title: string;
  topicId: string | null;
}

function toDigest(row: { id: string; title: string; topic_id: string | null }): BookDigest {
  return { id: row.id, title: row.title, topicId: row.topic_id };
}

/**
 * 按 id 精确查书目，只回 id / title / topic_id（BEV-363）。
 *
 * 与 getAllBooks 的分工：那个是给书架用的，会把 cover_data（base64 封面）和 toc 一并
 * 拉回内存。只想把几个 ref 翻成书名的调用方不该付整个书库的代价。
 */
export async function getBookDigests(ids: string[]): Promise<BookDigest[]> {
  if (!isTauri() || ids.length === 0) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; title: string; topic_id: string | null }>>(
    `SELECT id, title, topic_id FROM books WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  return rows.map(toDigest);
}

/** 主题成员书的轻量投影。走 books.topic_id（已有列），不必新建关系表 */
export async function getTopicBookDigests(topicId: string): Promise<BookDigest[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; title: string; topic_id: string | null }>>(
    'SELECT id, title, topic_id FROM books WHERE topic_id = ? ORDER BY created_at DESC',
    [topicId],
  );
  return rows.map(toDigest);
}

const BOOK_COLUMNS =
  'id, file_path, title, author, language, cover_data, format, media_path, source_url, total_chars, toc, created_at, ai_summary, tags, topic_id, topic_source';

/**
 * 按来源 URL 查书（插件导入查重）：命中则走「更新已有条目」，不新建重复文章。
 * 同一 URL 理论上只该有一条，防御性取最近一条。
 */
export async function findBookBySourceUrl(url: string): Promise<Book | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE source_url = ? ORDER BY created_at DESC LIMIT 1`,
    [url],
  );
  return rows.length > 0 ? toBook(rows[0]) : null;
}

/**
 * 整篇替换文章正文与标题（插件导入同 URL 重存）。content_raw 以 book_id 为主键，
 * 走 upsert；索引的清理与重跑由调用方负责（见 indexingService.resetBookIndex）。
 */
export async function updateArticleContent(
  bookId: string,
  title: string,
  rawText: string,
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute('UPDATE books SET title = ? WHERE id = ?', [title, bookId]);
  await db.execute(
    `INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)
     ON CONFLICT(book_id) DO UPDATE SET raw_text = excluded.raw_text`,
    [bookId, rawText],
  );
}

/**
 * 只替换正文（图片本地化改写 src 用）。不动标题、不触发重索引——改的只是图片地址，
 * 文本内容与旧索引一致。
 */
export async function updateArticleRawText(bookId: string, rawText: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    `INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)
     ON CONFLICT(book_id) DO UPDATE SET raw_text = excluded.raw_text`,
    [bookId, rawText],
  );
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

  // BEV-250 链接类型识别分流：播客单集 → 转写链路；暂不支持的播客平台 → 明确报错；
  // 其余链接照旧走下方文章/文件解析。
  if (source.type === 'path' && (isPodcastUrl(filePath) || isUnsupportedPodcastUrl(filePath))) {
    return importPodcastEpisode(filePath);
  }

  const parser = getParser(source);
  const parsed = await parser.quickParse(source);

  console.log(`[importBook] quickParse 完成 format=${parsed.format} title="${parsed.title}" rawText=${parsed.rawText?.length ?? 0}字 seedText=${parsed.seedText?.length ?? 0}字`);

  const id = crypto.randomUUID();
  const now = Date.now();

  // format='article' 有两个来源：网页链接，以及本地 txt（复用 article 落库，见 parsers/txt.ts）。
  // 判据用「路径是不是 http(s)」而不是 format——否则本地 txt 会把磁盘路径写进 source_url，
  // 阅读器把它当「原文链接」展示/点开。
  const isUrlSource = filePath.startsWith('http://') || filePath.startsWith('https://');
  const fallback = parsed.format === 'article' && isUrlSource
    ? (() => { try { return new URL(filePath).hostname; } catch { return ''; } })()
    : getFileName(filePath).replace(/\.(epub|pdf|txt)$/i, '');
  const title = clampTitle(parsed.title || fallback || '未知书名');

  const sourceUrl = parsed.format === 'article' && isUrlSource ? filePath : null;

  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books
         (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, filePath, title, parsed.author, parsed.language,
       parsed.coverData, parsed.format, parsed.mediaPath ?? null, JSON.stringify(parsed.toc), now, sourceUrl]
    );

    // ── 轻量 AI 触发策略（BEV-189 一段式）──────────────────────────────────
    // Article：quickParse 即有完整正文，立即触发
    // EPUB / PDF：等 deepParse 完成后用更丰富的种子文本一次性触发，用户只看到最终分类
    if (parsed.rawText) {
      await db.execute(
        'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
        [id, parsed.rawText],
      ).catch(err => console.warn('[content_raw article]', err));
      // BEV-189 验收修复：文章 rawText 是原始 HTML，喂给 AI 前剥掉标签（content_raw 仍存原始 HTML）
      const articleSeed = parsed.rawText.startsWith('<') ? stripHtml(parsed.rawText) : parsed.rawText;
      console.log(`[importBook] 触发轻量 AI（article），种子文本 ${articleSeed.length} 字（已剥 HTML）`);
      enqueueLightweightAi(id, articleSeed, onLightweightAiDone);
    }

    const author = parsed.author;
    parser.deepParse(source).then(async result => {
      if (result.scanError === 'SCANNED_PDF') {
        // BEV-189 扫描版两分支：书名有意义 → 用书名兜底触发 AI（分类中状态保持到 AI 回调）；
        // 低信息量 → 不触发 AI，用独立错误码告知上层「不会再有 AI 回调」，立刻落未归类
        if (isLowInfoTitle(title)) {
          console.log(`[importBook] 扫描版 PDF 书名信息量不足（"${title}"），不触发 AI，留在未归类`);
          onDeepParseError?.(id, 'SCANNED_PDF_LOW_INFO');
          return;
        }
        onDeepParseError?.(id, 'SCANNED_PDF');
        const seed = [
          `书名：${title}`,
          ...(author ? [`作者：${author}`] : []),
          '（注：该书为扫描版 PDF，无可提取文字）',
        ].join('\n');
        console.log('[importBook] 触发轻量 AI（扫描版 PDF 书名兜底）');
        enqueueLightweightAi(id, seed, onLightweightAiDone);
        return;
      }
      const db = await getDb();
      await db.execute('UPDATE books SET total_chars = ? WHERE id = ?', [result.totalChars, id]);
      if (result.rawText) {
        // PDF：deepParse 完成后才有正文；种子文本带书名/作者上下文（BEV-189）
        await db.execute(
          'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
          [id, result.rawText],
        ).catch(err => console.warn('[content_raw pdf]', err));
        const seed = [
          `书名：${title}`,
          ...(author ? [`作者：${author}`] : []),
          '正文节选：',
          result.rawText.slice(0, 1500),
        ].join('\n');
        console.log(`[importBook] 触发轻量 AI（pdf deepParse），种子文本 ${seed.length} 字`);
        enqueueLightweightAi(id, seed, onLightweightAiDone);
      } else if (parsed.format === 'epub') {
        // EPUB 一段式：种子文本 = 书名+作者+目录（quickParse）+ 前言/序言正文（deepParse）
        const base = parsed.seedText ?? '';
        const seed = result.introText
          ? `${base}\n\n章节内容：${result.introText}`
          : base || result.seedText || '';
        if (seed) {
          console.log(`[importBook] 触发轻量 AI（epub 一段式），种子文本 ${seed.length} 字，含前言=${!!result.introText}`);
          enqueueLightweightAi(id, seed, onLightweightAiDone);
        } else {
          console.warn('[importBook] EPUB 无可用种子文本，跳过轻量 AI');
          onDeepParseError?.(id, 'AI_SKIPPED');
        }
      } else if (parsed.format === 'article' && !parsed.rawText) {
        // 文章无正文（quickParse 未触发 AI）——告知上层解除「分类中」
        onDeepParseError?.(id, 'AI_SKIPPED');
      }
      onStatsReady?.(id, result.totalChars);
    }).catch(err => {
      console.warn('[deepParse]', err);
      // epub/pdf 的 AI 依赖 deepParse，解析失败则不会再有 AI 回调；article 的 AI 已在 quickParse 触发
      if (parsed.format !== 'article') onDeepParseError?.(id, 'AI_SKIPPED');
    });
  } else {
    parser.deepParse(source).then(result => {
      if (!result.scanError) onStatsReady?.(id, result.totalChars);
    }).catch(err => console.warn('[deepParse]', err));
  }

  return toBook({
    id, file_path: filePath, title,
    author: parsed.author, language: parsed.language,
    cover_data: parsed.coverData, format: parsed.format,
    media_path: parsed.mediaPath ?? null, source_url: sourceUrl,
    total_chars: null, toc: JSON.stringify(parsed.toc), created_at: now,
    ai_summary: null, tags: null, topic_id: null, topic_source: null,
  });
}

/**
 * 播客单集导入（BEV-250）：解析适配器 → 落一本 format='transcript' 的书。
 *
 * 与本地文件转写（BEV-209）的区别：**media_path 此刻为空**（音频在远端，待下载）——
 * 转写触发侧（bookStore.runTranscription）据「transcript + 无 media_path + 有 source_url」
 * 判定为播客远端链路，先下载再走 paraformer-v2 异步 ASR（带说话人分离）。source_url 既是
 * provenance，也是转写重试时的「重新解析音频直链」锚点（音频直链不入库）。
 */
async function importPodcastEpisode(url: string): Promise<Book> {
  const episode = await resolvePodcastEpisode(url); // 抛 UNSUPPORTED_PODCAST_SOURCE / NOT_A_PODCAST
  const id = crypto.randomUUID();
  const now = Date.now();
  const title = episode.title || '未命名单集';

  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books
         (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url)
       VALUES (?, ?, ?, ?, ?, ?, 'transcript', NULL, '[]', ?, ?)`,
      [id, url, title, episode.podcastName, '', episode.coverData ?? null, now, episode.episodeUrl],
    );
  }

  return toBook({
    id, file_path: url, title,
    author: episode.podcastName, language: '',
    cover_data: episode.coverData ?? null, format: 'transcript',
    media_path: null, source_url: episode.episodeUrl,
    total_chars: null, toc: '[]', created_at: now,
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

// 阅读栏摆放偏好（阅读栏改版）：贴边 / 浮窗 + 浮窗几何，整份存一行 JSON。
// 形态与位置跨会话记住——用户上次把阅读栏摆哪、多大，下次打开还在那儿。
// 校验/夹取一律交给 readerPlacement.normalizePlacement（那边有容器尺寸，这里只管存取原样）。
export async function getReaderPlacementRaw(): Promise<unknown> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'reader_placement'"
  );
  try {
    return rows[0]?.value ? JSON.parse(rows[0].value) : null;
  } catch {
    return null;
  }
}

export async function saveReaderPlacementRaw(placement: unknown): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('reader_placement', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [JSON.stringify(placement)]
  );
}

// ── 主题组织（BEV-159 / C）─────────────────────────────────────────────────
// 三原则：来源标识（source 列）/ 手动优先（手动动作置 'user'，AI 永不覆盖）/ 轻重分工（主题只组织不研究）。

export async function getAllTopics(): Promise<Topic[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  // 创建时间倒序：新建的主题永远出现在主题视图最上面（验收反馈）
  const rows = await db.select<Array<{ id: string; name: string; summary: string | null; source: string | null }>>(
    'SELECT id, name, summary, source FROM topics ORDER BY created_at DESC',
  );
  return rows.map(r => ({
    id: r.id,
    name: r.name,
    source: r.source === 'user' ? 'user' : 'ai',
    ...(r.summary ? { summary: r.summary } : {}),
  }));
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
 * 删除主题（BEV-194：「主题即研究」概念合并后唯一的破坏性操作，硬删、无撤销）。
 * 走 Rust 单事务命令 `delete_topic_with_degrade`，一次性原子完成：
 * - 该主题名下所有项目 + 其 project 锚画布产出（归纳/连线/领地/内容节点）及无 FK 关联裸表硬删
 * - 主题内书籍回到未归类（topic_id NULL / topic_source 'ai'，交还 AI 重聚类）；书本体与数据键在
 *   book_id，永不丢失
 * - 删 topics 行
 * 多表破坏性写需原子性，故不再在前端裸跑多条 execute（详见 src-tauri delete_topic_in_pool）。
 */
export async function deleteTopic(id: string): Promise<void> {
  if (!isTauri()) return;
  await invoke('delete_topic_with_degrade', { topicId: id });
}

/**
 * 把内容移动到主题（topicId=null 表示移回未归类）。手动动作 → topic_source 置 'user'：
 * 这本书被钉住（📌），AI 重聚类永不再挪它（AC4 硬约束）。
 * source 参数仅供「撤销移动」还原现场使用（撤回到 'ai' 时书重新交还给 AI 管理）。
 *
 * BEV-233：跨主题移动时同步「主题对应项目」的成员关系，根治「移动书、节点不跟随 / 旧主题留残影」——
 * 概念节点已挂书（BEV-229）天然跟随，但旧主题的 project 仍把它算成员（成员同步历史上只加不减），
 * 故此处即时清旧项目、接新项目。三个调用方（移动 / 撤销 / 新建主题并移入）共用；撤销因 old↔new 对称而回滚。
 */
export async function moveBookToTopic(
  bookId: string,
  topicId: string | null,
  source: TopicSource = 'user',
): Promise<void> {
  if (!isTauri()) return;
  // BEV-298 P1：跨 4 条 SQL 的多步写在连接池下无可靠事务（见 canvasService 手动事务注记），
  // 整体搬入 Rust 单事务命令，语义与原前端实现逐句对应（详见 src-tauri move_book_in_pool）。
  await invoke('move_book_to_topic', { input: { bookId, topicId, source } });
}
