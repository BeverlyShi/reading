import { invoke } from '@/platform';
import { isTauri } from './env';
import { getDb } from './db';
import { saveBookPages } from './contentRawService';
import { refreshBookText, removeBookText } from './bookTextService';
import { getParser, hasParserFor } from './parsers';
import { getFileName, plainFileFormat } from './fileService';
import { clampTitle } from '@/utils/titleUtils';
import type { LightweightAiResult } from './lightweightAiService';
import { isPodcastUrl, isUnsupportedPodcastUrl, probeMediaEpisode, resolvePodcastEpisode, type ResolvedEpisode } from './podcast';
import { RemotePdfError, arxivIdOf, fetchArxivMeta, looksLikePdfUrl, normalizeArxivUrl, type ArxivMeta } from './remotePdf';
import { htmlToPlainText } from './podcast/util';
import { canonicalYouTubeUrl, getYouTubeVideoId } from './youtube';
import { fetchYouTubeCover, fetchYouTubeMeta } from './youtubeMeta';
import type { BookParser, ParseSource, QuickParseResult } from './parsers/base';
import type { Book, BookProgress, ReaderSettings, Topic, TopicSource } from '@/types/book';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';
import i18n, { type UiLanguage } from '@/i18n';
import { notifyBookLocationsChanged, setBookLocation } from './bookLocationService';
import { isWikiLayoutV2 } from './wiki/wikiLayoutFlag';
import { useWikiStore } from '@/stores/wikiStore';

/** 原文位置（rel_path / file_hash）的读写在 bookLocationService，这里转出去给按书操作的调用方 */
export { getBookLocations, setBookLocation } from './bookLocationService';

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
  first_opened_at: number | null;
  /** v110；老测试桩里可能没有这两列 */
  rel_path?: string | null;
  file_hash?: string | null;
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
    firstOpenedAt: row.first_opened_at ?? null,
    // 还没落盘的书不带这两个键（不写成 null），老数据映射出来的对象与以前逐字段一致
    ...(row.rel_path ? { relPath: row.rel_path } : {}),
    ...(row.file_hash ? { fileHash: row.file_hash } : {}),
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
// i18n-exception: 匹配用户内容（书名里的中文通用词）
const LOW_INFO_PREFIXES = ['扫描件', '文档', '未命名', 'scan', 'untitled', 'document', 'img', 'doc'];

export function isLowInfoTitle(title: string): boolean {
  const t = title.trim();
  if (t.length < 4) return true;
  // 纯数字/日期/序号（允许分隔符：- _ . 空格）
  if (/^[\d\-_.\s年月日]+$/.test(t)) return true; // i18n-exception: 匹配用户内容（中文日期书名）
  const lower = t.toLowerCase();
  return LOW_INFO_PREFIXES.some(p => lower.startsWith(p));
}

// ── Public API ─────────────────────────────────────────────────────────────

export async function getAllBooks(): Promise<Book[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const [books, progresses, transcriptReady] = await Promise.all([
    db.select<BookRow[]>(
      'SELECT id, file_path, title, author, language, cover_data, format, media_path, source_url, total_chars, toc, created_at, ai_summary, tags, topic_id, topic_source, first_opened_at, rel_path, file_hash FROM books ORDER BY created_at DESC',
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

/** 每本书的文件位置（file_path / rel_path / 指纹）：原文被挪了之后内存里的书库据此就地更新，不整份重读 */
export async function getBookPaths(): Promise<Array<Pick<Book, 'id' | 'filePath' | 'relPath' | 'fileHash'>>> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; file_path: string; rel_path: string | null; file_hash: string | null }>>(
    'SELECT id, file_path, rel_path, file_hash FROM books',
  );
  return rows.map(row => ({ id: row.id, filePath: row.file_path, relPath: row.rel_path, fileHash: row.file_hash }));
}

/** 只含书目标识的轻量投影，见 getBookDigests */
export interface BookDigest {
  id: string;
  title: string;
  topicId: string | null;
  format: Book['format'];
}

function toDigest(row: { id: string; title: string; topic_id: string | null; format: Book['format'] }): BookDigest {
  return { id: row.id, title: row.title, topicId: row.topic_id, format: row.format };
}

/**
 * 按 id 精确查书目，只回 id / title / topic_id / format（BEV-363）。
 *
 * 与 getAllBooks 的分工：那个是给资料列表用的，会把 cover_data（base64 封面）和 toc 一并
 * 拉回内存。只想把几个 ref 翻成书名的调用方不该付整个书库的代价。
 */
export async function getBookDigests(ids: string[]): Promise<BookDigest[]> {
  if (!isTauri() || ids.length === 0) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; title: string; topic_id: string | null; format: Book['format'] }>>(
    `SELECT id, title, topic_id, format FROM books WHERE id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  return rows.map(toDigest);
}

/** 主题成员书的轻量投影。走 books.topic_id（已有列），不必新建关系表 */
export async function getTopicBookDigests(topicId: string): Promise<BookDigest[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; title: string; topic_id: string | null; format: Book['format'] }>>(
    'SELECT id, title, topic_id, format FROM books WHERE topic_id = ? ORDER BY created_at DESC',
    [topicId],
  );
  return rows.map(toDigest);
}

const BOOK_COLUMNS =
  'id, file_path, title, author, language, cover_data, format, media_path, source_url, total_chars, toc, created_at, ai_summary, tags, topic_id, topic_source, first_opened_at, rel_path, file_hash';

/**
 * 按来源 URL 查书（插件导入查重）：命中则走「更新已有条目」，不新建重复文章。
 * 同一 URL 理论上只该有一条，防御性取最近一条。
 */
export async function findBookBySourceUrl(url: string): Promise<Book | null> {
  if (!isTauri()) return null;
  // YouTube 按视频认：库里存的是规范链接，传进来的可能带 &list=、&t= 或是 youtu.be 短链
  const videoId = getYouTubeVideoId(url);
  if (videoId) return findYouTubeBook(videoId);
  const db = await getDb();
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE source_url = ? ORDER BY created_at DESC LIMIT 1`,
    [url],
  );
  return rows.length > 0 ? toBook(rows[0]) : null;
}

/**
 * 库里这个 YouTube 视频的那本（同一视频只认一本）：source_url / file_path 里认得出同一个视频 ID 的都算，
 * 兼容早先带 &list= 等参数存进来的老链接。先按 ID 子串粗筛，再逐条解析网址精确比对。
 */
export async function findYouTubeBook(videoId: string): Promise<Book | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE instr(source_url, ?) > 0 OR instr(file_path, ?) > 0 ORDER BY created_at DESC`,
    [videoId, videoId],
  );
  const hit = rows.find(row => getYouTubeVideoId(row.source_url) === videoId || getYouTubeVideoId(row.file_path) === videoId);
  return hit ? toBook(hit) : null;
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

/**
 * 网址导入的 PDF：主进程下到 <数据目录>/pdfs/ 后按本地 PDF 解析。
 * allowNotPdf：按网址形态猜是 PDF 的那条路，下下来不是 PDF 就返回 null，让调用方退回网页解析。
 */
async function downloadRemotePdf(url: string, allowNotPdf: boolean): Promise<string | null> {
  try {
    return await invoke<string>('download_remote_pdf', { url });
  } catch (err) {
    // 主进程抛的 message 过 IPC 会被包一层前缀，按包含判断
    if (allowNotPdf && String((err as Error)?.message ?? err).includes('NOT_PDF')) return null;
    throw err;
  }
}

/** 远程 PDF 的兜底书名：arxiv 用编号，其他用网址里的文件名，再不行用域名 */
function remotePdfFallbackTitle(url: string): string {
  const arxivId = arxivIdOf(url);
  if (arxivId) return `arXiv ${arxivId}`;
  try {
    const u = new URL(url);
    const name = decodeURIComponent(u.pathname.split('/').pop() ?? '').replace(/\.pdf$/i, '').trim();
    return name || u.hostname;
  } catch {
    return '';
  }
}

interface ParsePlan {
  /** 实际交给解析器的来源：远程 PDF 是下载后的本地路径，其余就是调用方传进来的 */
  parseSource: ParseSource;
  parser: BookParser;
  parsed: QuickParseResult;
  /** 远程 PDF 才有：标题作者的覆盖与兜底 */
  remote: { arxivMeta: ArxivMeta | null; fallbackTitle: string } | null;
}

/** 这份资料库里已经有了：existingBookId 是已有的那本，调用方据此决定跳过还是在本主题加引用 */
export class DuplicateBookError extends Error {
  readonly existingBookId: string;

  constructor(existingBookId: string) {
    super('DUPLICATE');
    this.name = 'DuplicateBookError';
    this.existingBookId = existingBookId;
  }
}

/** 导入的落盘选项（主题即文件夹） */
export interface ImportBookOptions {
  /**
   * 新布局下这本书落进哪个文件夹（相对 wiki 根，见 bookFolders.importDestDir）；不给 = `待整理/`。
   * 老布局不落盘，这一项不起作用。
   */
  destDir?: string | null;
  /**
   * 原件已经在 wiki 里（文件监听认出用户往主题 / 待整理里放了一份，见 wikiExternalChanges）：epub / pdf 不再复制，
   * 直接以这个 rel 为 rel_path、按内容算指纹（file_path 本来就指着它）。音视频照旧在 destDir 写转写稿。
   */
  inPlaceRel?: string | null;
  /** 一批导入：不每个文件刷一次树和索引，调用方导完统一刷 */
  quiet?: boolean;
}

/**
 * 新布局才有的根（不在 Electron / 没迁移时 null）。同步判断：老布局的导入不能因为它多等一拍
 * （正文解析在后台跑，导入返回的时机不该变）。
 */
function folderRoot(): string | null {
  if (!isTauri()) return null;
  const root = useWikiStore.getState().root;
  return isWikiLayoutV2(root) ? root : null;
}

/** 本地 epub / pdf 的内容指纹：新布局复制进 wiki 后 file_path 指向副本，查重要按内容（books.file_hash） */
async function localFileHash(path: string): Promise<string | null> {
  try {
    return await invoke<string>('file_sha1', { path });
  } catch (e) {
    console.warn('[importBook] file_sha1 failed, skipped:', path, e);
    return null;
  }
}

/** 新导入的书落进文件夹（新布局才落），落定的位置并进返回的那本书 */
async function placeImported(book: Book, destDir: string | null | undefined, quiet?: boolean): Promise<Book> {
  const { placeNewBook } = await import('./sources/bookFolders');
  const placed = await (quiet ? placeNewBook(book, destDir, { quiet }) : placeNewBook(book, destDir));
  return placed ? { ...book, ...placed } : book;
}

export async function importBook(
  source: ParseSource,
  onStatsReady?: (bookId: string, totalChars: number) => void,
  onDeepParseError?: (bookId: string, error: string) => void,
  /** 保留形参占位：导入不再自动分类，回调无人触发（归类改为用户手动放进主题） */
  _onLightweightAiDone?: LightweightAiCallback,
  /** 收件箱收录时带上来源订阅源（迁移 v103）；本期只写不读，供日后「这篇从哪来的」溯源 */
  feedId?: string | null,
  opts: ImportBookOptions = {},
): Promise<Book> {
  const inputPath = source.path;
  // YouTube 视频：粘贴链接、助手、插件都从这里分流成音视频资料（订阅收录直接调 importYouTubeVideo）
  const youTubeId = source.type === 'file' ? null : getYouTubeVideoId(inputPath);
  if (youTubeId) {
    const payload = source.type === 'extension' ? source.extensionPayload : null;
    // 插件送来的站点名固定是「YouTube」，不是频道名，当没有
    const channel = payload?.siteName?.trim() && payload.siteName.trim().toLowerCase() !== 'youtube' ? payload.siteName.trim() : undefined;
    return importYouTubeVideo(
      { videoId: youTubeId, title: payload?.title, channel, description: payload?.html, fetchMissing: true },
      feedId,
      opts,
    );
  }
  const isUrlSource = inputPath.startsWith('http://') || inputPath.startsWith('https://');
  const normalizedUrl = isUrlSource ? normalizeArxivUrl(inputPath) : inputPath;

  const assertNotDuplicate = async (filePath: string) => {
    if (!isTauri()) return;
    const db = await getDb();
    // 网址来源另按 source_url 查：远程 PDF 的 file_path 是本地下载路径，用户贴的网址只记在 source_url
    const existing = isUrlSource
      ? await db.select<BookRow[]>(
          'SELECT id FROM books WHERE file_path = ? OR source_url = ? OR source_url = ? LIMIT 1',
          [filePath, inputPath, normalizedUrl],
        )
      : await db.select<BookRow[]>('SELECT id FROM books WHERE file_path = ? LIMIT 1', [filePath]);
    if (existing.length > 0) throw new DuplicateBookError(existing[0].id);
  };
  await assertNotDuplicate(inputPath);
  // 新布局：本地文件另按内容查重（同一份文件从别处再导一次也认得出），任何格式都查
  let localHash: string | null = null;
  if (folderRoot() && source.type === 'path' && !isUrlSource) {
    const hash = localHash = await localFileHash(inputPath);
    if (hash) {
      const db = await getDb();
      const same = await db.select<Array<{ id: string }>>('SELECT id FROM books WHERE file_hash = ? OR source_hash = ? LIMIT 1', [hash, hash]);
      if (same.length > 0) throw new DuplicateBookError(same[0].id);
    }
  }
  // 没有解析器的格式（图片、Office、压缩包……）：只存放，不解析
  if (folderRoot() && source.type === 'path' && !isUrlSource && !hasParserFor(inputPath)) {
    return importPlainFile(inputPath, localHash, opts);
  }

  // BEV-250 链接类型识别分流：播客单集 → 转写链路；暂不支持的播客平台 → 明确报错；
  // 其余链接照旧走下方文章/文件解析。
  if (source.type === 'path' && (isPodcastUrl(inputPath) || isUnsupportedPodcastUrl(inputPath))) {
    return importPodcastEpisode(inputPath, undefined, opts, feedId);
  }
  // 不认识的站点：联网探测页面里的 <audio>/<video> 与 RSS enclosure，恰好一个媒体才当音视频，否则照旧当网页
  if (source.type === 'path' && isUrlSource && !looksLikePdfUrl(normalizedUrl)) {
    const probed = await probeMediaEpisode(inputPath);
    if (probed) return importPodcastEpisode(inputPath, probed, opts, feedId);
  }

  // 网址指向 PDF（形态上就是，或抓下来才发现是）→ 下到本地，按本地 PDF 解析落库；
  // 其余照旧：网址走文章解析，本地文件按扩展名选解析器。
  const parseRemotePdf = async (localPath: string): Promise<ParsePlan> => {
    // 同一篇的不同写法（abs/pdf）落同一个本地文件，再查一次防止两本书共用一个文件
    await assertNotDuplicate(localPath);
    const arxivId = arxivIdOf(normalizedUrl);
    const metaTask = arxivId ? fetchArxivMeta(arxivId) : Promise.resolve(null);
    const parseSource: ParseSource = { type: 'path', path: localPath };
    const parser = getParser(parseSource);
    const parsed = await parser.quickParse(parseSource);
    return {
      parseSource, parser, parsed,
      remote: { arxivMeta: await metaTask, fallbackTitle: remotePdfFallbackTitle(normalizedUrl) },
    };
  };

  const guessedPdfPath = source.type === 'path' && isUrlSource && looksLikePdfUrl(normalizedUrl)
    ? await downloadRemotePdf(normalizedUrl, true)
    : null;
  let plan: ParsePlan;
  if (guessedPdfPath) {
    plan = await parseRemotePdf(guessedPdfPath);
  } else {
    const parser = getParser(source);
    try {
      plan = { parseSource: source, parser, parsed: await parser.quickParse(source), remote: null };
    } catch (err) {
      if (!(err instanceof RemotePdfError) || source.type !== 'path') throw err;
      plan = await parseRemotePdf((await downloadRemotePdf(normalizedUrl, false))!);
    }
  }
  const { parseSource, parser, parsed, remote } = plan;

  console.log(`[importBook] quickParse done format=${parsed.format} title="${parsed.title}" rawText=${parsed.rawText?.length ?? 0} chars seedText=${parsed.seedText?.length ?? 0} chars`);

  const id = crypto.randomUUID();
  const now = Date.now();
  const filePath = parseSource.path;

  // format='article' 有两个来源：网页链接，以及本地 txt（复用 article 落库，见 parsers/txt.ts）。
  // 判据用「路径是不是 http(s)」而不是 format——否则本地 txt 会把磁盘路径写进 source_url，
  // 阅读器把它当「原文链接」展示/点开。
  const fallback = remote
    ? remote.fallbackTitle
    : parsed.format === 'article' && isUrlSource
      ? (() => { try { return new URL(filePath).hostname; } catch { return ''; } })()
      : getFileName(filePath).replace(/\.(epub|pdf|txt)$/i, '');
  // arxiv 的 PDF 元数据常常没有标题或只是编号，官方接口查到的优先
  const title = clampTitle(remote?.arxivMeta?.title || parsed.title || fallback || '未知书名'); // i18n-exception: 落库的书名兜底值，不随界面语言变
  const author = remote?.arxivMeta?.author || parsed.author;

  // 远程 PDF 记用户贴的原始网址：MCP 按用户传的网址 findBookBySourceUrl 查重
  const sourceUrl = remote ? inputPath : parsed.format === 'article' && isUrlSource ? filePath : null;

  let deepParsing: Promise<void> = Promise.resolve();
  // EPUB 解析出的章节：生成文字版用，免得再解析一遍
  let epubChapters: Array<{ title: string; text: string }> | undefined;
  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books
         (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url, feed_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, filePath, title, author, parsed.language,
       parsed.coverData, parsed.format, parsed.mediaPath ?? null, JSON.stringify(parsed.toc), now, sourceUrl,
       feedId ?? null]
    );
    if (localHash) {
      await db.execute('UPDATE books SET source_hash = ? WHERE id = ?', [localHash, id])
        .catch(err => console.warn('[importBook] source_hash', err));
    }

    // 导入不再自动分类：书一律落 topic_id=NULL（落在「未归类」），放进主题由用户手动进行。
    // deepParse 照常跑——它服务的是阅读与正文落库，与归类无关。
    if (parsed.rawText) {
      await db.execute(
        'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
        [id, parsed.rawText],
      ).catch(err => console.warn('[content_raw article]', err));
    }

    deepParsing = parser.deepParse(parseSource).then(async result => {
      epubChapters = result.chapters;
      // PDF 逐页文字（扫描版也有，每页无字）：写不进去只告警，不影响导入
      if (result.pages?.length) {
        await saveBookPages(id, result.pages).catch(err => console.warn('[book_pages]', err));
      }
      if (result.scanError === 'SCANNED_PDF') {
        // 扫描版两分支的错误码保留：SCANNED_PDF 上层弹「无文字层」提示，低信息量书名不弹
        onDeepParseError?.(id, isLowInfoTitle(title) ? 'SCANNED_PDF_LOW_INFO' : 'SCANNED_PDF');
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
      }
      onStatsReady?.(id, result.totalChars);
    }).catch(err => {
      console.warn('[deepParse]', err);
    });
  } else {
    parser.deepParse(parseSource).then(result => {
      if (!result.scanError) onStatsReady?.(id, result.totalChars);
    }).catch(err => console.warn('[deepParse]', err));
  }

  const book = toBook({
    id, file_path: filePath, title,
    author, language: parsed.language,
    cover_data: parsed.coverData, format: parsed.format,
    media_path: parsed.mediaPath ?? null, source_url: sourceUrl,
    total_chars: null, toc: JSON.stringify(parsed.toc), created_at: now,
    ai_summary: null, tags: null, topic_id: null, topic_source: null,
    first_opened_at: null, // 新导入 = 未读，见迁移 v100
  });
  if (!folderRoot()) return book;
  // 文字版（给助手读）：正文解析完、位置也落定之后生成；扫描版、生成失败都只记日志
  const scheduleBookText = (target: Book) => {
    if (target.format !== 'pdf' && target.format !== 'epub') return;
    void deepParsing.then(() => refreshBookText(target, { chapters: epubChapters, ocr: target.format === 'pdf' }));
  };
  if (opts.inPlaceRel && (book.format === 'epub' || book.format === 'pdf')) {
    await setBookLocation(id, opts.inPlaceRel, localHash);
    const inPlace = { ...book, relPath: opts.inPlaceRel, fileHash: localHash };
    scheduleBookText(inPlace);
    return inPlace;
  }
  const placed = await placeImported(book, opts.destDir, opts.quiet);
  scheduleBookText(placed);
  // 新布局：网址 PDF 已经复制进 wiki，数据目录 pdfs/ 里下载的那份等正文解析完就删掉（解析读的是它）
  if (remote && placed.relPath && placed.filePath !== filePath) {
    void deepParsing.finally(() => invoke('remove_downloaded_pdf', { path: filePath })
      .catch(err => console.warn('[importBook] remove_downloaded_pdf', err)));
  }
  return placed;
}

/**
 * 图片和其余没有解析器的格式：一个文件一行 books，复制进目标文件夹（文件监听认出的就地登记）。
 * 文件名连扩展名当标题，和 Finder 里看到的一样。不写 content_raw、不跑解析。
 */
async function importPlainFile(path: string, hash: string | null, opts: ImportBookOptions): Promise<Book> {
  const id = crypto.randomUUID();
  const now = Date.now();
  const title = clampTitle(getFileName(path));
  const format = plainFileFormat(path);
  const db = await getDb();
  await db.execute(
    `INSERT INTO books
       (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url, source_hash)
     VALUES (?, ?, ?, '', '', NULL, ?, NULL, '[]', ?, NULL, ?)`,
    [id, path, title, format, now, hash],
  );
  const book = toBook({
    id, file_path: path, title,
    author: '', language: '',
    cover_data: null, format,
    media_path: null, source_url: null,
    total_chars: null, toc: '[]', created_at: now,
    ai_summary: null, tags: null, topic_id: null, topic_source: null,
    first_opened_at: null,
  });
  if (opts.inPlaceRel) {
    await setBookLocation(id, opts.inPlaceRel, hash);
    return { ...book, relPath: opts.inPlaceRel, ...(hash ? { fileHash: hash } : {}) };
  }
  return placeImported(book, opts.destDir, opts.quiet);
}

/**
 * 播客单集导入（BEV-250）：解析适配器 → 落一本 format='transcript' 的书。
 *
 * 与本地文件转写（BEV-209）的区别：**media_path 此刻为空**（音频在远端，待下载）——
 * 转写触发侧（bookStore.runTranscription）据「transcript + 无 media_path + 有 source_url」
 * 判定为播客远端链路，先下载再走 paraformer-v2 异步 ASR（带说话人分离）。source_url 既是
 * provenance，也是转写重试时的「重新解析音频直链」锚点（音频直链不入库）。
 */
/**
 * 订阅里的播客单集收进主题：音频地址、标题、简介都已经在条目里（见 feed/saveToLibrary.ts），
 * 不必再解析单集页。episode.episodeUrl 落 source_url，是转写前重新解析音频的锚点——调用方要保证
 * 它能被 resolvePodcastEpisode 认出来（音频直链由 directAudio 适配器认）。按 file_path / source_url 查重。
 */
export async function importResolvedPodcastEpisode(
  episode: ResolvedEpisode,
  feedId?: string | null,
  opts: ImportBookOptions = {},
): Promise<Book> {
  if (isTauri()) {
    const db = await getDb();
    const existing = await db.select<BookRow[]>(
      'SELECT id FROM books WHERE file_path = ? OR source_url = ? LIMIT 1',
      [episode.episodeUrl, episode.episodeUrl],
    );
    if (existing.length > 0) throw new DuplicateBookError(existing[0].id);
  }
  return importPodcastEpisode(episode.episodeUrl, episode, opts, feedId);
}

/** 一条 YouTube 视频的已知信息：订阅条目 / 插件送来的；缺的按 fetchMissing 联网补 */
export interface YouTubeVideoInput {
  videoId: string;
  title?: string;
  /** 频道名（订阅收录时是订阅源名），落 author */
  channel?: string;
  /** 视频简介：HTML 或纯文本，入库前一律转纯文本（音视频页的「简介」按纯文本显示，时间点可点） */
  description?: string;
  /** 缺标题 / 频道 / 简介时联网补（粘贴链接、插件导入）；订阅条目自带，不补 */
  fetchMissing?: boolean;
}

/**
 * YouTube 视频导入：落一本 format='transcript' 的音视频资料（同播客单集，media_path 为空），音视频页用在线流播放，
 * 「提取文字」先拿字幕、没有再下纯音频识别（见 transcriptionService.startYouTubeTranscription）。
 * source_url 与 file_path 都存规范链接 `https://www.youtube.com/watch?v=<id>`；查重按视频 ID（findYouTubeBook）。
 */
export async function importYouTubeVideo(
  input: YouTubeVideoInput,
  feedId?: string | null,
  opts: ImportBookOptions = {},
): Promise<Book> {
  const { videoId } = input;
  const url = canonicalYouTubeUrl(videoId);
  if (isTauri()) {
    const existing = await findYouTubeBook(videoId);
    if (existing) throw new DuplicateBookError(existing.id);
  }
  let description = input.description ? htmlToPlainText(input.description) : '';
  let title = input.title?.trim() ?? '';
  let channel = input.channel?.trim() ?? '';
  const [meta, coverData] = await Promise.all([
    input.fetchMissing && (!title || !channel || !description)
      ? fetchYouTubeMeta(videoId, { title: !title, channel: !channel, description: !description })
      : Promise.resolve({} as Awaited<ReturnType<typeof fetchYouTubeMeta>>),
    fetchYouTubeCover(videoId),
  ]);
  title = title || meta.title || '';
  channel = channel || meta.channel || '';
  description = description || meta.description || '';

  const id = crypto.randomUUID();
  const now = Date.now();
  const finalTitle = clampTitle(title || `YouTube ${videoId}`);
  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books
         (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url, feed_id)
       VALUES (?, ?, ?, ?, ?, ?, 'transcript', NULL, '[]', ?, ?, ?)`,
      [id, url, finalTitle, channel, '', coverData, now, url, feedId ?? null],
    );
    // 简介只当阅读页的「简介」；文字稿另在 transcript_segments
    if (description) {
      await db.execute('INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)', [id, description])
        .catch(err => console.warn('[content_raw youtube]', err));
    }
  }
  const book = toBook({
    id, file_path: url, title: finalTitle,
    author: channel, language: '',
    cover_data: coverData, format: 'transcript',
    media_path: null, source_url: url,
    total_chars: null, toc: '[]', created_at: now,
    ai_summary: null, tags: null, topic_id: null, topic_source: null,
    first_opened_at: null,
  });
  // 新布局：先落一份只有页头与来源的转写稿，提取文字后原地重写（refreshTranscriptFile）
  return folderRoot() ? placeImported(book, opts.destDir, opts.quiet) : book;
}

async function importPodcastEpisode(
  url: string,
  resolved?: ResolvedEpisode,
  opts: ImportBookOptions = {},
  /** 从订阅收进来的记上来源订阅源（同文章导入的 feed_id） */
  feedId?: string | null,
): Promise<Book> {
  const episode = resolved ?? await resolvePodcastEpisode(url); // 抛 UNSUPPORTED_PODCAST_SOURCE / NOT_A_PODCAST
  const id = crypto.randomUUID();
  const now = Date.now();
  const title = episode.title || '未命名单集'; // i18n-exception: 落库的书名兜底值，不随界面语言变

  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      `INSERT INTO books
         (id, file_path, title, author, language, cover_data, format, media_path, toc, created_at, source_url, feed_id)
       VALUES (?, ?, ?, ?, ?, ?, 'transcript', NULL, '[]', ?, ?, ?)`,
      [id, url, title, episode.podcastName, '', episode.coverData ?? null, now, episode.episodeUrl, feedId ?? null],
    );
    // 单集简介（show notes）只当阅读页的「简介」；转写类 AI 读取一律从 transcript_segments 组文本
    if (episode.description) {
      await db.execute(
        'INSERT INTO content_raw (book_id, raw_text) VALUES (?, ?)',
        [id, episode.description],
      ).catch(err => console.warn('[content_raw podcast]', err));
    }
  }

  const book = toBook({
    id, file_path: url, title,
    author: episode.podcastName, language: '',
    cover_data: episode.coverData ?? null, format: 'transcript',
    media_path: null, source_url: episode.episodeUrl,
    total_chars: null, toc: '[]', created_at: now,
    ai_summary: null, tags: null, topic_id: null, topic_source: null,
    first_opened_at: null, // 新导入 = 未读，见迁移 v100
  });
  // 新布局：先落一份只有页头与来源的转写稿，转写完成后原地重写（refreshTranscriptFile）
  return folderRoot() ? placeImported(book, opts.destDir) : book;
}

/**
 * 删一本书（BEV-173 / A-5）：走 Rust 原子命令 `delete_book_with_degrade`——软删该书的 canvas
 * 书锚行 + 清悬空 project_books + DELETE books(CASCADE 清子表)。project 锚的研究产出不被触及。
 * 注：A-2 已摘掉 canvas_*→books 的 CASCADE，故必须由应用层显式降级，不能再裸 DELETE（否则 canvas 行变孤儿）。
 */
export async function removeBook(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const rows = await db.select<Array<{ file_path: string; format: string; source_url: string | null; media_path: string | null; rel_path: string | null }>>(
    'SELECT file_path, format, source_url, media_path, rel_path FROM books WHERE id = ?',
    [id],
  );
  await invoke('delete_book_with_degrade', { input: { bookId: id } });
  // 书没了，它的位置也就不在了：wiki 索引里主题的原文跟着少一本
  notifyBookLocationsChanged();
  // 给助手读的文字版跟着删（删不掉只记日志）
  await removeBookText(id);
  const row = rows[0];
  // 级联删不到的几样：全文检索行（fts5 虚表没有外键）、订阅条目的「已收录」指向（不建外键，置空让条目退回没收录）
  await db.execute('DELETE FROM chunk_fts WHERE book_id = ?', [id])
    .catch(err => console.warn('[removeBook] chunk_fts', err));
  await db.execute('UPDATE feed_items SET saved_book_id = NULL WHERE saved_book_id = ?', [id])
    .catch(err => console.warn('[removeBook] feed_items', err));
  // 数据目录里本地化的文章图片、播客下载的音频与转写缓存
  await invoke('remove_article_images', { bookId: id })
    .catch(err => console.warn('[removeBook] remove_article_images', err));
  if (row?.format === 'transcript' && row.media_path) {
    await invoke('remove_transcribe_cache', { mediaPath: row.media_path })
      .catch(err => console.warn('[removeBook] remove_transcribe_cache', err));
  }
  // 主题即文件夹：文件夹里的原文文件（照片集是相册文件夹）与旁边的摘录页一起删
  const root = folderRoot();
  if (root) {
    const folders = await import('./sources/bookFolders');
    if (row?.rel_path) await folders.removeBookFiles(root, { id, format: row.format, relPath: row.rel_path });
    // 书从库里删了，其他主题里的替身也不留
    await (await import('./sources/bookRefs')).removeAllBookRefs(root, id);
  }
  // 网址导入的 PDF 是下到 <数据目录>/pdfs/ 的副本，随书删掉；本地选择导入的 PDF 没有
  // source_url，指向用户自己的原文件，不碰（主进程也只肯删 pdfs/ 里的文件，双保险）。
  // 新布局下 file_path 已指向 wiki 里的副本（上面已删），pdfs/ 里迁移前留下的那份按网址找
  if (row?.format === 'pdf' && row.source_url) {
    const inWiki = !!root && row.file_path.startsWith(`${root.replace(/[\\/]+$/, '')}/`);
    const targets = inWiki
      ? [...new Set([row.source_url, normalizeArxivUrl(row.source_url)])].map(url => ({ url }))
      : [{ path: row.file_path }];
    for (const target of targets) {
      await invoke('remove_downloaded_pdf', target)
        .catch(err => console.warn('[removeBook] remove_downloaded_pdf', err));
    }
  }
  // 照片集的缩略图（老布局连正片）在 <数据目录>/photos/<id>/，photos 行已随 books 级联删掉，这里清目录
  if (row?.format === 'photos') {
    await invoke('remove_photo_album_files', { albumId: id })
      .catch(err => console.warn('[removeBook] remove_photo_album_files', err));
  }
}

export async function updateBookMeta(
  id: string,
  data: Partial<Pick<Book, 'title' | 'author' | 'sourceUrl'>>
): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const fields: string[] = [];
  const values: unknown[] = [];
  if (data.title !== undefined) { fields.push('title = ?'); values.push(data.title); }
  if (data.author !== undefined) { fields.push('author = ?'); values.push(data.author); }
  if (data.sourceUrl !== undefined) { fields.push('source_url = ?'); values.push(data.sourceUrl); }
  if (!fields.length) return;
  values.push(id);
  await db.execute(`UPDATE books SET ${fields.join(', ')} WHERE id = ?`, values);
}

/**
 * 记「这本书被点开过」（见迁移 v100）：进资料空间或进阅读器都算。
 * `AND first_opened_at IS NULL` 保证只写第一次，之后重复点开不覆盖时间戳。
 */
export async function markBookOpened(id: string, now = Date.now()): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'UPDATE books SET first_opened_at = ? WHERE id = ? AND first_opened_at IS NULL',
    [now, id],
  );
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
    "SELECT key, value FROM settings WHERE key IN ('reader_font_family', 'reader_font_size')"
  );
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return {
    fontFamily: map['reader_font_family'] ?? READER_SETTINGS_DEFAULTS.fontFamily,
    fontSize:   map['reader_font_size'] ? Number(map['reader_font_size']) : READER_SETTINGS_DEFAULTS.fontSize,
  };
}

export async function saveReaderSettings(patch: Partial<ReaderSettings>): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  const pairs: [string, string][] = [];
  if (patch.fontFamily !== undefined) pairs.push(['reader_font_family', patch.fontFamily]);
  if (patch.fontSize   !== undefined) pairs.push(['reader_font_size',   String(patch.fontSize)]);
  for (const [k, v] of pairs) {
    await db.execute(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [k, v]
    );
  }
}

// 界面语言：只存用户手动切过的显式选择，没有记录 = 跟随系统（见 src/i18n）
export async function getUiLanguage(): Promise<UiLanguage | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    "SELECT value FROM settings WHERE key = 'ui_language'"
  );
  const value = rows[0]?.value;
  return value === 'zh' || value === 'en' ? value : null;
}

export async function saveUiLanguage(lang: UiLanguage): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    "INSERT INTO settings (key, value) VALUES ('ui_language', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [lang]
  );
}

/**
 * 是不是界面语言上线前就在用的老安装：库里已有书或主题。
 * 老用户第一次碰到语言设置时默认中文（他们一直用的就是中文，系统语言是英文也不该突然变英文），新安装才跟随系统。
 */
export async function hasExistingLibrary(): Promise<boolean> {
  if (!isTauri()) return false;
  const db = await getDb();
  const rows = await db.select<Array<{ n: number }>>(
    'SELECT (SELECT COUNT(*) FROM books) + (SELECT COUNT(*) FROM topics) AS n'
  );
  return Number(rows[0]?.n ?? 0) > 0;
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
  if (!normalized) throw new Error(i18n.t('import:topic.nameEmpty'));
  if (!isTauri()) return { id: crypto.randomUUID(), name: normalized, source: 'user' };
  const db = await getDb();
  const dup = await db.select<Array<{ id: string }>>(
    'SELECT id FROM topics WHERE name = ? COLLATE NOCASE LIMIT 1',
    [normalized],
  );
  if (dup.length > 0) throw new Error(i18n.t('import:topic.nameExists', { name: normalized }));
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
  if (!normalized) throw new Error(i18n.t('import:topic.nameEmpty'));
  if (!isTauri()) return;
  const db = await getDb();
  const dup = await db.select<Array<{ id: string }>>(
    'SELECT id FROM topics WHERE name = ? COLLATE NOCASE AND id != ? LIMIT 1',
    [normalized, id],
  );
  if (dup.length > 0) throw new Error(i18n.t('import:topic.nameExists', { name: normalized }));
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
 * 多表破坏性写需原子性，故不再在前端裸跑多条 execute（详见 packages/core/src/commands 的 delete_topic_with_degrade）。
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
  // 整体搬入主进程单事务命令，语义与原前端实现逐句对应（详见 packages/core/src/commands 的 move_book_to_topic）。
  await invoke('move_book_to_topic', { input: { bookId, topicId, source } });
}
