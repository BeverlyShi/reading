/**
 * node/deps.ts — 无头侧的取数实现（McpToolDeps 的 Node 接线）。
 *
 * SQL 与前端逐条对照：listBooks ↔ bookService.getAllBooks、listTopics ↔
 * bookService.getAllTopics、listIndexStatus ↔ bookAnalysisService.getBookIndexStates、
 * findBookBySourceUrl ↔ bookService.findBookBySourceUrl。占位符换成 `?`（node:sqlite
 * 只认位置参数），列与排序一字不改。
 *
 * 只取工具真正用得上的列：前端 getAllBooks 还要拉 cover_data（base64 封面）、toc、
 * 阅读进度与转写就绪状态，那些是书架 UI 的需求，MCP 出参一个都不含——无头侧不为
 * 用不上的字段多扫两张表。
 */

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { createNodeHttp, resolveApiKey } from './http.js';
import { createNodeRetrievalPortsWithProbe } from './retrievalPorts.js';
import { createNodeSearchBooks } from './searchBooks.js';
import { bookPagesFailedStatements, bookPagesStatements, listBookPages, type BookPage, type BookPageInput } from '../bookPages.js';
import type { SqlExecutor } from '../db/types.js';
import { bookChaptersFromDb } from '../tools/bookChapters.js';
import { DIGEST_DIR, digestRel, isDigestDate, isFolderSummaryPage, parentTopicsOf, parseDigestFile } from '../tools/digest.js';
import { parseTerms } from '../tools/browseTopics.js';
import { normalizeUiLanguage } from '../tools/lang.js';
import { SOURCE_REF_FILE_SUFFIX, SOURCE_REF_TYPE } from '../tools/resolveEntry.js';
import { bookRawTextFromDb, transcriptSegmentsFromDb } from '../tools/transcript.js';
import {
  McpToolError,
  type McpBook,
  type McpBookIndexStatus,
  type McpChunk,
  type McpDigestEntry,
  type McpFeed,
  type McpFeedFolder,
  type McpFeedItem,
  type McpFeedItemQuery,
  type McpFeedItemStatus,
  type McpFeedUpdateCount,
  type McpToolDeps,
  type McpTopic,
  type McpTopicSummary,
  type McpAlias,
  type McpUiLanguage,
} from '../tools/types.js';
import { wikiListDir } from '../wiki/index.js';

interface BookRow {
  id: string;
  title: string;
  author: string | null;
  format: string;
  source_url: string | null;
  created_at: number;
  topic_id: string | null;
  rel_path: string | null;
  transcript_ready: number;
}

/**
 * transcript_ready ↔ 前端 getAllBooks 那句 `SELECT DISTINCT book_id FROM transcript_segments`：
 * 转写句落库了才算转写完成，browse_library 的「转写中」状态读它。
 */
const BOOK_COLUMNS =
  'id, title, author, format, source_url, created_at, topic_id, rel_path,'
  + ' EXISTS(SELECT 1 FROM transcript_segments t WHERE t.book_id = books.id) AS transcript_ready';

function toMcpBook(row: BookRow): McpBook {
  return {
    id: row.id,
    title: row.title,
    ...(row.author ? { author: row.author } : {}),
    format: row.format,
    ...(row.source_url ? { sourceUrl: row.source_url } : {}),
    createdAt: row.created_at,
    topicId: row.topic_id,
    ...(row.rel_path ? { relPath: row.rel_path } : {}),
    transcriptReady: Boolean(row.transcript_ready),
  };
}

export async function listBooksFromDb(db: SqlExecutor): Promise<McpBook[]> {
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books ORDER BY created_at DESC`,
  );
  return rows.map(toMcpBook);
}

export async function findBookBySourceUrlFromDb(db: SqlExecutor, url: string): Promise<McpBook | null> {
  const rows = await db.select<BookRow[]>(
    `SELECT ${BOOK_COLUMNS} FROM books WHERE source_url = ? ORDER BY created_at DESC LIMIT 1`,
    [url],
  );
  return rows.length > 0 ? toMcpBook(rows[0]) : null;
}

/**
 * 一本书的纯文本正文：content_raw 是文章 / PDF 的落库处；音视频从逐句转写组文字稿（带时间与说话人，
 * content_raw 里的播客简介放在最前面），拼法见 tools/transcript。都没有就返回空串。
 */
export async function getBookRawTextFromDb(db: SqlExecutor, bookId: string, lang: McpUiLanguage = 'zh'): Promise<string> {
  return bookRawTextFromDb(db, bookId, lang);
}

/** PDF 的逐页文字（book_pages），按页码升序；查法与前端 contentRawService.getBookPages 同一份，见 core 的 bookPages */
export async function listBookPagesFromDb(db: SqlExecutor, bookId: string): Promise<BookPage[]> {
  return listBookPages(db, bookId);
}

/** 整本重写逐页文字：一个事务里先删后插（与 app 侧 executeBatchAtomic 同一套语句） */
export async function saveBookPagesToDb(
  db: SqlExecutor,
  bookId: string,
  pages: readonly BookPageInput[],
  opts: { failed?: boolean } = {},
): Promise<void> {
  await db.execute('BEGIN IMMEDIATE');
  try {
    // failed：补抽失败，整本换成失败哨兵（以后不再补抽）
    const statements = opts.failed ? bookPagesFailedStatements(bookId) : bookPagesStatements(bookId, pages);
    for (const st of statements) await db.execute(st.sql, st.params);
    await db.execute('COMMIT');
  } catch (e) {
    await db.execute('ROLLBACK').catch(() => {});
    throw e;
  }
}

/** 全部主题（同前端 bookService.getAllTopics 的排序，多带一列 summary 给 browse_library 用）。 */
export async function listTopicsFromDb(db: SqlExecutor): Promise<McpTopic[]> {
  const rows = await db.select<Array<{ id: string; name: string; summary: string | null; source: string | null }>>(
    'SELECT id, name, summary, source FROM topics ORDER BY created_at DESC',
  );
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    ...(row.summary ? { summary: row.summary } : {}),
    source: row.source === 'user' ? 'user' : 'ai',
  }));
}

/**
 * 全部书的索引进度。前端逐本查（bookAnalysisService.getBookIndexStates 用 IN 批量），
 * 这里一次拉整张表——书架几百本，状态行也就几百行，比按 id 拼 IN 更省事。
 */
export async function listIndexStatusFromDb(db: SqlExecutor): Promise<McpBookIndexStatus[]> {
  const rows = await db.select<Array<{ book_id: string; embedding_status: string | null; phase1_done: number }>>(
    'SELECT book_id, embedding_status, phase1_done FROM mm_book_status',
  );
  return rows.map(row => ({
    bookId: row.book_id,
    embeddingStatus: row.embedding_status ?? 'pending',
    chunked: Boolean(row.phase1_done),
  }));
}

const CHUNK_COLUMNS = 'p.id, p.book_id, p.chapter_chunk_id, p.seq, p.text, c.chapter_title';

interface ChunkRow {
  id: string;
  book_id: string;
  chapter_chunk_id: string;
  seq: number;
  text: string;
  chapter_title: string | null;
}

function toMcpChunk(row: ChunkRow): McpChunk {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterChunkId: row.chapter_chunk_id,
    seq: row.seq,
    text: row.text,
    ...(row.chapter_title ? { chapterTitle: row.chapter_title } : {}),
  };
}

/** 按 id 取一个段落块（章节标题 JOIN 自 chapter_chunks，同检索侧的取数口径）。 */
export async function findChunkFromDb(db: SqlExecutor, chunkId: string): Promise<McpChunk | null> {
  const rows = await db.select<ChunkRow[]>(
    `SELECT ${CHUNK_COLUMNS} FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
      WHERE p.id = ?`,
    [chunkId],
  );
  return rows.length > 0 ? toMcpChunk(rows[0]) : null;
}

/** 同一章的全部段落块，按 seq 升序 = 原文顺序（idx_paragraph_chunks_chapter 正好覆盖）。 */
export async function listChapterChunksFromDb(db: SqlExecutor, chapterChunkId: string): Promise<McpChunk[]> {
  const rows = await db.select<ChunkRow[]>(
    `SELECT ${CHUNK_COLUMNS} FROM paragraph_chunks p
       LEFT JOIN chapter_chunks c ON c.id = p.chapter_chunk_id
      WHERE p.chapter_chunk_id = ? ORDER BY p.seq`,
    [chapterChunkId],
  );
  return rows.map(toMcpChunk);
}

// ── 订阅（check_feeds）────────────────────────────────────────────────────
//
// SQL 与前端逐条对照：listFeeds ↔ feedRepo.listFeeds、listFeedItems ↔ feedRepo 的
// buildListItemsQuery（多了时间窗上界与关键词两个条件）、setFeedItemStatus ↔
// feedRepo.setItemStatus、updateFeedItemContent ↔ feedRepo.updateItemContent。
// 排序同样是 COALESCE(published_at, fetched_at) DESC——两侧列出来的顺序必须一样。

interface FeedRow {
  id: string;
  title: string;
  url: string;
  site_url: string | null;
  interval_min: number;
  enabled: number;
  last_fetched_at: number | null;
  last_error: string | null;
  fail_count: number;
  folder_id: string | null;
}

const FEED_COLUMNS =
  'id, title, url, site_url, interval_min, enabled, last_fetched_at, last_error, fail_count, folder_id';

function toMcpFeed(row: FeedRow): McpFeed {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    siteUrl: row.site_url,
    intervalMin: row.interval_min,
    enabled: row.enabled === 1,
    lastFetchedAt: row.last_fetched_at,
    lastError: row.last_error,
    failCount: row.fail_count,
    folderId: row.folder_id,
  };
}

interface FeedItemRow {
  id: string;
  feed_id: string;
  title: string;
  link: string | null;
  summary: string | null;
  content_html: string | null;
  published_at: number | null;
  fetched_at: number;
  status: string;
  saved_book_id: string | null;
}

const FEED_ITEM_COLUMNS =
  'id, feed_id, title, link, summary, content_html, published_at, fetched_at, status, saved_book_id';

const FEED_ITEM_STATUSES = ['unseen', 'seen', 'saved', 'ignored', 'archived'];

function toMcpFeedItem(row: FeedItemRow): McpFeedItem {
  return {
    id: row.id,
    feedId: row.feed_id,
    title: row.title,
    link: row.link,
    summary: row.summary,
    contentHtml: row.content_html,
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
    // 读不懂的状态回落 unseen，同前端 toFeedItem 的口径
    status: (FEED_ITEM_STATUSES.includes(row.status) ? row.status : 'unseen') as McpFeedItemStatus,
    savedBookId: row.saved_book_id,
  };
}

export async function listFeedsFromDb(db: SqlExecutor): Promise<McpFeed[]> {
  const rows = await db.select<FeedRow[]>(`SELECT ${FEED_COLUMNS} FROM feeds ORDER BY created_at`);
  return rows.map(toMcpFeed);
}

/** 全部分类（feed_folders），按侧栏顺序（同 feedRepo.listFolders） */
export async function listFeedFoldersFromDb(db: SqlExecutor): Promise<McpFeedFolder[]> {
  const rows = await db.select<Array<{ id: string; name: string; sort_order: number }>>(
    'SELECT id, name, sort_order FROM feed_folders ORDER BY sort_order, created_at',
  );
  return rows.map(row => ({ id: row.id, name: row.name, position: row.sort_order }));
}

/** LIKE 的通配符来自模型给的关键词，先转义再拼，否则一个 % 就把过滤条件整个废掉。 */
function likeParam(keyword: string): string {
  return `%${keyword.toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
}

export async function listFeedItemsFromDb(
  db: SqlExecutor,
  query: McpFeedItemQuery,
): Promise<McpFeedItem[]> {
  const where: string[] = [];
  const params: unknown[] = [];

  if (query.feedId) {
    where.push('feed_id = ?');
    params.push(query.feedId);
  }
  if (query.feedIds) {
    // 空数组 = 这个分类下一个源都没有：IN () 不合法，写成恒假
    where.push(query.feedIds.length ? `feed_id IN (${query.feedIds.map(() => '?').join(', ')})` : '0');
    params.push(...query.feedIds);
  }
  if (query.statuses?.length) {
    where.push(`status IN (${query.statuses.map(() => '?').join(', ')})`);
    params.push(...query.statuses);
  }
  if (query.since != null) {
    where.push('fetched_at >= ?');
    params.push(query.since);
  }
  if (query.until != null) {
    where.push('fetched_at <= ?');
    params.push(query.until);
  }
  // 按词匹配，口径同 src/services/feed/feedRepo.ts 的 buildSearchItemsQuery
  for (const term of query.query ? parseTerms(query.query) : []) {
    where.push("(lower(title) LIKE ? ESCAPE '\\' OR lower(COALESCE(summary, '')) LIKE ? ESCAPE '\\')");
    params.push(likeParam(term), likeParam(term));
  }

  let sql = `SELECT ${FEED_ITEM_COLUMNS} FROM feed_items`;
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ' ORDER BY fetched_at DESC';
  if (query.limit != null) {
    sql += ' LIMIT ?';
    params.push(query.limit);
  }
  const rows = await db.select<FeedItemRow[]>(sql, params);
  return rows.map(toMcpFeedItem);
}

/** 第 1 档的概览计数：一条聚合扫完，不把条目流拖回进程里数。 */
export async function countFeedUpdatesFromDb(
  db: SqlExecutor,
  todayStart: number,
  todayEnd: number,
): Promise<McpFeedUpdateCount[]> {
  // 「今天」的口径与 listFeedItemsFromDb 的 since / until 一致：拉到本机的时间
  const rows = await db.select<Array<{ feed_id: string; unseen: number; today: number }>>(
    `SELECT feed_id,
            SUM(CASE WHEN status = 'unseen' THEN 1 ELSE 0 END) AS unseen,
            SUM(CASE WHEN fetched_at BETWEEN ? AND ? THEN 1 ELSE 0 END) AS today
       FROM feed_items GROUP BY feed_id`,
    [todayStart, todayEnd],
  );
  return rows.map(row => ({ feedId: row.feed_id, unseen: row.unseen, today: row.today }));
}

/** 短 ID 解析：substr 比 LIKE 省一层转义（前缀里可能有下划线）。 */
export async function findFeedItemsByIdPrefixFromDb(
  db: SqlExecutor,
  prefix: string,
): Promise<McpFeedItem[]> {
  if (!prefix) return [];
  const rows = await db.select<FeedItemRow[]>(
    `SELECT ${FEED_ITEM_COLUMNS} FROM feed_items WHERE substr(id, 1, ?) = ?`,
    [prefix.length, prefix],
  );
  return rows.map(toMcpFeedItem);
}

/** 按到达时间取条目（速递窗口）：start < fetched_at ≤ end，不限状态，到达时间升序 */
export async function listFeedItemsFetchedBetweenFromDb(
  db: SqlExecutor,
  start: number,
  end: number,
): Promise<McpFeedItem[]> {
  const rows = await db.select<FeedItemRow[]>(
    `SELECT ${FEED_ITEM_COLUMNS} FROM feed_items WHERE fetched_at >= ? AND fetched_at <= ? ORDER BY fetched_at`,
    [start, end],
  );
  return rows.map(toMcpFeedItem);
}

/** 未删除条目里最晚的到达时间（速递的「数据截至」）；一条都没有返回 null */
export async function latestFeedItemFetchedAtFromDb(db: SqlExecutor): Promise<number | null> {
  const rows = await db.select<Array<{ latest: number | null }>>(
    "SELECT MAX(fetched_at) AS latest FROM feed_items WHERE status != 'ignored'",
  );
  return rows[0]?.latest ?? null;
}

export async function countFeedItemsFromDb(
  db: SqlExecutor,
  feedId: string,
): Promise<{ total: number; saved: number }> {
  const rows = await db.select<Array<{ total: number; saved: number }>>(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN saved_book_id IS NOT NULL THEN 1 ELSE 0 END) AS saved
       FROM feed_items WHERE feed_id = ?`,
    [feedId],
  );
  return { total: rows[0]?.total ?? 0, saved: rows[0]?.saved ?? 0 };
}

// ── wiki 文件（信息速递）────────────────────────────────────────────────────
//
// 速递与主题介绍都是 wiki 根下的普通文件，不进索引，无头侧直接读写文件系统（开发方案 §0、§2.2）。
// wiki 根与 app 同一行设置：settings 表 key = 'wiki_root'（见 src/services/wiki/wikiService.getWikiRoot）。
// 写盘不提交 git：app 下次写 wiki 时 `git add -A` 会一并收进去。

const WIKI_ROOT_KEY = 'wiki_root';
const TOPIC_INTRO_REL = '主题介绍.md';
const TOPICS_DIR = 'questions';
const OUTPUT_DIR = '输出';
/** 主题即文件夹：根下一级文件夹里有这个文件就是一个主题（文件夹名 = 主题名） */
// i18n-exception: wiki 里的文件名（落盘数据）
const TOPIC_NATIVE_FILE = '主题.tiptap.json';
// i18n-exception: wiki 里的文件名（落盘数据）
const TOPIC_PAGE_FILE = '主题.md';
/** 根下永远不是主题文件夹的：老目录、待整理（隐藏目录另判） */
// i18n-exception: wiki 里的文件夹名（落盘数据）
const NON_TOPIC_DIRS = new Set(['questions', 'sources', 'excerpts', 'concepts', 'entities', '输出', '待整理']);
/** 主题文件夹往下最多扫几层（同 core 列树的上限） */
const MAX_TOPIC_DEPTH = 8;

/** 读不到 wiki 根时说的那句话：速递要落在 wiki 目录里，没选过就无处可写 */
export const NO_WIKI_ROOT =
  '还没在 Reading 里选过 wiki 目录，速递没有地方存。请让用户先打开 Reading、在知识库里选一个 wiki 目录，再重试。';

export async function readWikiRootFromDb(db: SqlExecutor): Promise<string | null> {
  const rows = await db.select<Array<{ value: string | null }>>(
    'SELECT value FROM settings WHERE key = ?',
    [WIKI_ROOT_KEY],
  );
  return rows[0]?.value || null;
}

const UI_LANGUAGE_KEY = 'ui_language';

/** app 的界面语言（同 src/services/bookService.getUiLanguage 读的那一行）；没记录、值不认识按中文 */
export async function readUiLanguageFromDb(db: SqlExecutor): Promise<McpUiLanguage> {
  const rows = await db.select<Array<{ value: string | null }>>(
    'SELECT value FROM settings WHERE key = ?',
    [UI_LANGUAGE_KEY],
  );
  return normalizeUiLanguage(rows[0]?.value);
}

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/** 读一个文件，不存在返回 null（其余错误照常抛） */
async function readOptional(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/** 列一个目录下的文件名，目录不存在返回空；隐藏文件不算 */
async function listNames(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(name => !name.startsWith('.'));
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
}

function digestFile(root: string, date: string): string {
  // 日期进路径之前再挡一次形状，绝不让 `../` 这类东西拼进文件名
  if (!isDigestDate(date)) throw new McpToolError(`速递日期「${date}」不是 YYYY-MM-DD。`);
  return path.join(root, digestRel(date));
}

export async function listDigestsFromDir(root: string): Promise<McpDigestEntry[]> {
  const dates = (await listNames(path.join(root, DIGEST_DIR)))
    .map(name => /^(\d{4}-\d{2}-\d{2})\.md$/.exec(name)?.[1])
    .filter((date): date is string => !!date && isDigestDate(date))
    .sort();
  const entries: McpDigestEntry[] = [];
  for (const date of dates) {
    const text = await readOptional(digestFile(root, date));
    if (text !== null) entries.push({ date, meta: parseDigestFile(text, date).meta });
  }
  return entries;
}

export async function readDigestFromDir(root: string, date: string): Promise<string | null> {
  return readOptional(digestFile(root, date));
}

/** 先写隐藏的临时文件再改名：app 恰好在读时看到的要么是旧稿、要么是新稿，不会是半截 */
export async function writeDigestToDir(root: string, date: string, text: string): Promise<void> {
  const file = digestFile(root, date);
  await mkdir(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${date}.md.tmp`);
  await writeFile(temp, text, 'utf8');
  await rename(temp, file);
}

export async function readTopicIntroFromDir(root: string): Promise<string | null> {
  return readOptional(path.join(root, TOPIC_INTRO_REL));
}

/** 主题即文件夹：根下直接含 `主题.tiptap.json` 的文件夹（老目录、待整理、隐藏目录不算） */
export async function listTopicFoldersFromDir(root: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || NON_TOPIC_DIRS.has(entry.name)) continue;
    if ((await listNames(path.join(root, entry.name))).includes(TOPIC_NATIVE_FILE)) out.push(entry.name);
  }
  return out;
}

/**
 * 研究主题名：老布局 questions/ 下的 `*.md` 与 `*.tiptap.json`（原生主题文件）去后缀，
 * 加上新布局的主题文件夹名，去重。两种布局并存（迁移前、迁移中途）都认。
 */
export async function listResearchTopicsFromDir(root: string): Promise<string[]> {
  const names = (await listNames(path.join(root, TOPICS_DIR)))
    .map(name => /^(.+?)(\.tiptap\.json|\.md)$/i.exec(name)?.[1])
    .filter((name): name is string => !!name);
  return [...new Set([...names, ...(await listTopicFoldersFromDir(root))])];
}

/** 一个主题文件夹里的总结（任意深度，跳过概念、实体、主题文件本身、原文快照与摘录），文件名 = 标题 */
async function folderSummaries(dir: string, depth: number, out: string[]): Promise<void> {
  if (depth >= MAX_TOPIC_DEPTH) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (isMissing(e)) return;
    throw e;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await folderSummaries(full, depth + 1, out);
    } else if (/\.md$/i.test(entry.name) && !(depth === 0 && entry.name === TOPIC_PAGE_FILE)) {
      const text = await readOptional(full);
      if (text !== null && isFolderSummaryPage(entry.name, text)) out.push(entry.name.replace(/\.md$/i, ''));
    }
  }
}

/**
 * 总结：老布局 `输出/*.md`，属于哪个研究主题读页头 topic（老页读 relations.parent）；
 * 新布局主题文件夹里的总结，归属就是所在的主题文件夹。
 */
export async function listTopicSummariesFromDir(root: string): Promise<McpTopicSummary[]> {
  const files = (await listNames(path.join(root, OUTPUT_DIR))).filter(name => /\.md$/i.test(name));
  const summaries: McpTopicSummary[] = [];
  for (const name of files) {
    const text = await readOptional(path.join(root, OUTPUT_DIR, name));
    if (text !== null) summaries.push({ title: name.replace(/\.md$/i, ''), topics: parentTopicsOf(text) });
  }
  for (const topic of await listTopicFoldersFromDir(root)) {
    const titles: string[] = [];
    await folderSummaries(path.join(root, topic), 0, titles);
    for (const title of titles) summaries.push({ title, topics: [topic] });
  }
  return summaries;
}

/** 页头顶格的 `键: 值`（只认标量，去引号）；没有页头返回空表 */
function headFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  const matched = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  for (const line of matched ? matched[1].split(/\r?\n/) : []) {
    const kv = /^([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*?)[ \t]*$/.exec(line);
    if (kv) fields.set(kv[1], kv[2].replace(/^(['"])(.*)\1$/, '$2'));
  }
  return fields;
}

/**
 * 全库的替身：文件名以「 引用.md」结尾、页头 `type: source-ref` 且写了 book_id 的文件（同 app 索引的 sourceRefs）。
 * 读不了的文件跳过，不打断整张清单。
 */
export async function listAliasesFromDir(root: string): Promise<McpAlias[]> {
  const suffix = `${SOURCE_REF_FILE_SUFFIX}.md`;
  const files = (await wikiListDir(root, '', { recursive: true }))
    .filter(entry => !entry.isDir && entry.rel.endsWith(suffix));
  const aliases: McpAlias[] = [];
  for (const file of files) {
    const text = await readOptional(path.join(root, file.rel)).catch(() => null);
    if (text === null) continue;
    const fields = headFields(text);
    const bookId = fields.get('book_id');
    if (fields.get('type') === SOURCE_REF_TYPE && bookId) aliases.push({ rel: file.rel, bookId });
  }
  return aliases;
}

/** 无头侧的一整套工具依赖：只读工具全部本地执行，不需要 app 在跑。 */
export function createNodeToolDeps(db: SqlExecutor): McpToolDeps {
  const http = createNodeHttp(db);
  const { ports, takeEmbedFailure } = createNodeRetrievalPortsWithProbe(db, http);
  const searchBooks = createNodeSearchBooks(
    ports,
    async () => Boolean(await resolveApiKey(db)),
    takeEmbedFailure,
  );

  // 每次现读：用户可能在 app 里刚换过 wiki 目录，无头进程是常驻的
  const wikiRoot = async () => {
    const root = await readWikiRootFromDb(db);
    if (!root) throw new McpToolError(NO_WIKI_ROOT);
    return root;
  };

  return {
    // 每次现读：用户在 app 里切了语言，常驻的无头进程下一次调用就跟上
    uiLanguage: () => readUiLanguageFromDb(db),
    listBooks: () => listBooksFromDb(db),
    listTopics: () => listTopicsFromDb(db),
    listIndexStatus: () => listIndexStatusFromDb(db),
    getBookRawText: (bookId, lang) => getBookRawTextFromDb(db, bookId, lang),
    listTranscriptSegments: bookId => transcriptSegmentsFromDb(db, bookId),
    listBookChapters: bookId => bookChaptersFromDb(db, bookId),
    // PDF 按页读：逐页文字直接查库；无字页转图片（renderPdfPage）与看图（readImagePreview）要 app 的渲染，这一侧不给
    listBookPages: bookId => listBookPagesFromDb(db, bookId),
    saveBookPages: (bookId, pages) => saveBookPagesToDb(db, bookId, pages),
    findChunk: chunkId => findChunkFromDb(db, chunkId),
    listChapterChunks: chapterChunkId => listChapterChunksFromDb(db, chapterChunkId),
    findBookBySourceUrl: url => findBookBySourceUrlFromDb(db, url),
    searchBooks,
    listFeeds: () => listFeedsFromDb(db),
    listFeedItems: query => listFeedItemsFromDb(db, query),
    countFeedUpdates: (todayStart, todayEnd) => countFeedUpdatesFromDb(db, todayStart, todayEnd),
    findFeedItemsByIdPrefix: prefix => findFeedItemsByIdPrefixFromDb(db, prefix),
    countFeedItems: feedId => countFeedItemsFromDb(db, feedId),
    setFeedItemStatus: async (itemId, status) => {
      await db.execute('UPDATE feed_items SET status = ? WHERE id = ?', [status, itemId]);
    },
    updateFeedItemContent: async (itemId, contentHtml) => {
      await db.execute('UPDATE feed_items SET content_html = ? WHERE id = ?', [contentHtml, itemId]);
    },
    listFeedFolders: () => listFeedFoldersFromDb(db),
    listFeedItemsFetchedBetween: (start, end) => listFeedItemsFetchedBetweenFromDb(db, start, end),
    latestFeedItemFetchedAt: () => latestFeedItemFetchedAtFromDb(db),
    listDigests: async () => listDigestsFromDir(await wikiRoot()),
    readDigest: async date => readDigestFromDir(await wikiRoot(), date),
    writeDigest: async (date, text) => writeDigestToDir(await wikiRoot(), date, text),
    readTopicIntro: async () => readTopicIntroFromDir(await wikiRoot()),
    listResearchTopics: async () => listResearchTopicsFromDir(await wikiRoot()),
    listTopicSummaries: async () => listTopicSummariesFromDir(await wikiRoot()),
    // 按路径列文件夹、认替身：app 没开也能做，直接读 wiki 目录
    listWikiEntries: async (dirRel, recursive) => wikiListDir(await wikiRoot(), dirRel, { recursive }),
    listAliases: async () => listAliasesFromDir(await wikiRoot()),
  };
}
