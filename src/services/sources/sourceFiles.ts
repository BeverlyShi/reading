/**
 * sourceFiles — 把一本书（原文）落进 wiki 文件夹（主题即文件夹 · 批 2）
 *
 * 一次性迁移与之后的导入共用这一个入口 placeBookFile：按格式决定落什么，落完写 `books.rel_path` / `file_hash`。
 *   · image / file（图片和其余任何格式）：同 epub / pdf，复制原件。文件名就是标题，扩展名原样保留。
 *   · epub / pdf（含网址导入、下在数据目录 `pdfs/` 里的那份）：wiki_copy_in 复制原件，原件不动。
 *     `books.file_path` 改成副本的绝对路径——现有阅读器按 file_path 读文件，不用改就读到副本。
 *     原件不存在（用户已删掉）→ 返回 missing，不抛，书留在库里、rel_path 为空。
 *   · article（网页 / 推文 / txt，正文在 content_raw）：HTML 转 Markdown，写成 `<标题>.md` 快照，
 *     页头 `type: source`、`book_id`、`source_url`（有则写）、`created_at`。快照只读，不进 wiki 索引（见 wikiIndex.folderTypeOf）。
 *   · transcript：有转写就写转写稿 `.md`（页头同上，正文按段、带时间戳），没有只写页头与来源。
 *   · photos：本批不搬照片文件，只建一个同名文件夹占位，rel_path 指向这个文件夹（sha1 为空）。
 * article / transcript / photos 的 file_path 不动：它记的是网址、本地 txt 路径或订阅条目的查重键（「源地址 # guid」），
 * 阅读器读的是 content_raw / transcript_segments，改了反而会让重复收录查不出来。
 *
 * 同名：目标已有同名文件就依次试「名字 2」「名字 3」……（二进制由 core 的 wiki_copy_in 负责，快照与照片文件夹这里试）。
 * 文件名里的非法字符统一由 safeFileName 换掉。
 * IO 全走 ports，测试喂内存实现；产品侧见 productionSourceFilePorts。
 */

import { DOMParser as PMDOMParser } from '@tiptap/pm/model';
import { getDb } from '@/services/db';
import { isDesktop } from '@/services/env';
import { setBookFilePath, setBookLocation, wikiAbsPath } from '@/services/bookLocationService';
import { formatDay, untitledBookPageName } from '@/services/topics/pageFiles';
import { parsePage } from '@/services/wiki/frontmatter';
import { docToMarkdown, wikiMarkdownSchema } from '@/services/wiki/markdownRoundtrip';
import { copyIntoWiki, createFile, ensureDir, readFile, writeFile } from '@/services/wiki/wikiService';
import type { Book } from '@/types/book';

/** 一本书落盘要看的那几样（Book 的子集，迁移时直接从 books 表读） */
export type PlaceableBook = Pick<Book, 'id' | 'title' | 'format' | 'filePath' | 'createdAt'> & {
  sourceUrl?: string | null;
};

export type PlaceResult =
  | { status: 'placed'; rel: string; sha1: string | null }
  /** 原件不存在（epub / pdf 的源文件被删了）：书留在库里、不写位置 */
  | { status: 'missing' };

/** 转写稿的一段：开始时间（毫秒）与这一段的文字 */
export interface TranscriptParagraphText {
  startMs: number;
  text: string;
}

export interface SourceFilePorts {
  /** wiki 外的文件复制进来（同名自动加序号）；源文件不存在时抛 code = 'ENOENT' 或消息里带「不存在 / ENOENT」 */
  copyIn: (root: string, srcAbsPath: string, destRel: string) => Promise<{ rel: string; sha1: string }>;
  /** 新建 .md：目标已存在必须抛错（不覆盖） */
  createFile: (root: string, rel: string, content: string) => Promise<void>;
  readFile: (root: string, rel: string) => Promise<string>;
  ensureDir: (root: string, dirRel: string) => Promise<void>;
  /** content_raw 里的正文（HTML 或纯文本）；没有返回空串 */
  readRawText: (bookId: string) => Promise<string>;
  /** 转写稿按段（没有转写返回空） */
  readTranscript: (bookId: string) => Promise<TranscriptParagraphText[]>;
  setLocation: (bookId: string, rel: string | null, sha1: string | null) => Promise<void>;
  setFilePath: (bookId: string, absPath: string) => Promise<void>;
  /** 覆盖写一份已有的快照（转写完成后重写转写稿）；只有 rewriteTranscriptSnapshot 用 */
  writeFile?: (root: string, rel: string, content: string) => Promise<void>;
}

// ── 纯函数 ───────────────────────────────────────────────────────────────────

/** 文件名里不能出现的字符：路径分隔符、各平台保留符号、控制字符 */
// eslint-disable-next-line no-control-regex
const ILLEGAL_FILE_CHARS = /[/\\:*?"<>|\u0000-\u001f]/g;

/** 文件名最长多少字（按字符计）：再长 macOS 也能存，但 Finder 与标签条都显示不下 */
const FILE_NAME_MAX = 80;

/**
 * 随便一个标题 → 能当文件名的名字：非法字符换成空格，连续空白合一，去掉首尾的空白与点，最长 80 字。
 * 清完是空的用 fallback（缺省是「未命名资料」）。原文、快照、照片文件夹、迁移搬家的文件名都走这一个。
 */
export function safeFileName(raw: string, fallback: string = untitledBookPageName()): string {
  const cleaned = raw.replace(ILLEGAL_FILE_CHARS, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '');
  const clipped = Array.from(cleaned).slice(0, FILE_NAME_MAX).join('').replace(/[\s.]+$/g, '');
  return clipped || fallback;
}

/** `dir` + `name` 拼 rel（dir 为空 = 根下） */
export function joinRel(dir: string, name: string): string {
  const d = dir.replace(/\/+$/, '');
  return d ? `${d}/${name}` : name;
}

/** 第 n 个候选名：n = 1 原名，之后「名字 2.扩展名」（同 core 的 wiki_copy_in） */
export function numberedName(base: string, ext: string, n: number): string {
  return n === 1 ? `${base}${ext}` : `${base} ${n}${ext}`;
}

/** 毫秒 → `mm:ss` / `h:mm:ss` */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** YAML 标量：普通的原样写，带冒号、引号、井号等的加双引号 */
function yamlScalar(value: string): string {
  return /^[\w\-./ ]+$/.test(value) && !/^\s|\s$/.test(value) ? value : JSON.stringify(value);
}

/** 原文快照的页头：`type: source` + book_id + source_url（有则写）+ created_at */
export function sourceSnapshotHead(book: PlaceableBook): string {
  const lines = ['---', 'type: source', `book_id: ${book.id}`];
  if (book.sourceUrl) lines.push(`source_url: ${yamlScalar(book.sourceUrl)}`);
  lines.push(`created_at: ${formatDay(new Date(book.createdAt))}`, '---', '');
  return `${lines.join('\n')}\n`;
}

/** 纯文本按空行分段，段内换行压成空格 */
function plainTextToMarkdown(text: string): string {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map(part => part.replace(/\s*\r?\n\s*/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * 网页正文 HTML → Markdown：浏览器解析成 DOM，按编辑器同款 schema 读成文档，再走编辑器的序列化。
 * schema 不认识的元素（脚本、表单之类）自然丢掉，只留正文能表达的结构。纯文本（不含 `<`）按段落原样写。
 */
export function htmlToMarkdown(raw: string): string {
  if (!raw.trim()) return '';
  if (!raw.includes('<')) return plainTextToMarkdown(raw);
  const dom = new DOMParser().parseFromString(raw, 'text/html');
  const doc = PMDOMParser.fromSchema(wikiMarkdownSchema()).parse(dom.body).toJSON();
  return docToMarkdown(doc).trim();
}

/** 转写稿正文：每段一行 `[mm:ss] 文字`，段与段之间空一行 */
export function transcriptMarkdown(paragraphs: TranscriptParagraphText[]): string {
  return paragraphs
    .map(p => ({ ...p, text: p.text.replace(/\s+/g, ' ').trim() }))
    .filter(p => p.text)
    .map(p => `[${formatTimestamp(p.startMs)}] ${p.text}`)
    .join('\n\n');
}

/** 快照全文 */
export function sourceSnapshotContent(book: PlaceableBook, body: string): string {
  const text = body.trim();
  return sourceSnapshotHead(book) + (text ? `${text}\n` : '');
}

/** 一份已在盘上的快照是不是这本书的（页头 book_id 对得上）：迁移重跑时认出上一轮写好的，不再落一份「名字 2」 */
function isSnapshotOf(text: string, bookId: string): boolean {
  const meta = parsePage(text).meta;
  return meta.bookId === bookId && meta.type?.trim().toLowerCase() === 'source';
}

function isMissingSource(e: unknown): boolean {
  const code = (e as { code?: string })?.code;
  const message = e instanceof Error ? e.message : String(e);
  // i18n-exception: 匹配主进程中文报错（core 的 tr 中文版）
  return code === 'ENOENT' || /ENOENT|no such file|不存在|not found/i.test(message);
}

async function sha1Hex(text: string): Promise<string | null> {
  try {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-1', bytes);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

/** 这些格式落盘 = 复制原件进 wiki，file_path 指向副本 */
export function isCopiedFormat(format: Book['format']): boolean {
  return format === 'epub' || format === 'pdf' || format === 'image' || format === 'file';
}

/** 副本的文件名。image / file 的标题带扩展名，清理名字时不能把扩展名截掉 */
function copiedFileName(book: PlaceableBook): string {
  if (book.format === 'epub' || book.format === 'pdf') return `${safeFileName(book.title)}.${book.format}`;
  const dot = book.title.lastIndexOf('.');
  if (dot <= 0) return safeFileName(book.title);
  return `${safeFileName(book.title.slice(0, dot))}${book.title.slice(dot).replace(ILLEGAL_FILE_CHARS, '')}`;
}

/** 名字尝试上限：再多就是盘上出了怪事 */
const NAME_TRIES = 200;

// ── 落盘 ─────────────────────────────────────────────────────────────────────

/**
 * 写一份 .md 快照：「名字.md」被别的文件占着就试「名字 2.md」……；已经是这本书的快照（上一轮写的）直接认领。
 * taken = 调用方已知占用的 rel（文件树），先跳过它们省几次失败的 createFile。
 */
async function writeSnapshot(
  root: string,
  dir: string,
  base: string,
  book: PlaceableBook,
  content: string,
  ports: SourceFilePorts,
  taken: { has: (rel: string) => boolean },
): Promise<string> {
  let lastError: unknown = null;
  for (let n = 1; n <= NAME_TRIES; n++) {
    const rel = joinRel(dir, numberedName(base, '.md', n));
    if (taken.has(rel)) {
      const existing = await ports.readFile(root, rel).catch(() => null);
      if (existing !== null && isSnapshotOf(existing, book.id)) return rel;
      continue;
    }
    try {
      await ports.createFile(root, rel, content);
      return rel;
    } catch (e) {
      lastError = e;
      const existing = await ports.readFile(root, rel).catch(() => null);
      if (existing !== null && isSnapshotOf(existing, book.id)) return rel;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`failed to write ${base}.md`);
}

/**
 * 把一本书落进 wiki 的 destDirRel（相对 wiki 根；空串 = 根下），返回落定的 rel 与内容指纹，并写进书库
 * （rel_path / file_hash；epub / pdf 另把 file_path 指向副本）。口径见文件头。
 * opts.taken：调用方已知占用的 rel（文件树里的文件与文件夹），快照与照片文件夹起名时避开。
 */
export async function placeBookFile(
  root: string,
  book: PlaceableBook,
  destDirRel: string,
  opts: { ports?: SourceFilePorts; taken?: { has: (rel: string) => boolean } } = {},
): Promise<PlaceResult> {
  const ports = opts.ports ?? productionSourceFilePorts();
  const taken = opts.taken ?? { has: () => false };
  const base = safeFileName(book.title);
  const dir = destDirRel.replace(/\/+$/, '');

  if (isCopiedFormat(book.format)) {
    if (dir) await ports.ensureDir(root, dir);
    let placed: { rel: string; sha1: string };
    try {
      placed = await ports.copyIn(root, book.filePath, joinRel(dir, copiedFileName(book)));
    } catch (e) {
      if (isMissingSource(e)) return { status: 'missing' };
      throw e;
    }
    await ports.setLocation(book.id, placed.rel, placed.sha1);
    await ports.setFilePath(book.id, wikiAbsPath(root, placed.rel));
    return { status: 'placed', rel: placed.rel, sha1: placed.sha1 };
  }

  if (book.format === 'photos') {
    let rel = joinRel(dir, base);
    for (let n = 2; taken.has(rel) && n <= NAME_TRIES; n++) rel = joinRel(dir, numberedName(base, '', n));
    await ports.ensureDir(root, rel);
    await ports.setLocation(book.id, rel, null);
    return { status: 'placed', rel, sha1: null };
  }

  // article / transcript：生成 .md 快照
  const body = book.format === 'transcript'
    ? await transcriptBody(book, ports)
    : htmlToMarkdown(await ports.readRawText(book.id));
  const content = sourceSnapshotContent(book, body);
  if (dir) await ports.ensureDir(root, dir);
  const rel = await writeSnapshot(root, dir, base, book, content, ports, taken);
  const sha1 = await sha1Hex(content);
  await ports.setLocation(book.id, rel, sha1);
  return { status: 'placed', rel, sha1 };
}

/** 转写稿正文：有转写按段写，没有退回来源链接 */
async function transcriptBody(book: PlaceableBook, ports: SourceFilePorts): Promise<string> {
  return transcriptMarkdown(await ports.readTranscript(book.id)) || (book.sourceUrl ?? '');
}

/**
 * 转写完成后原地重写这本书的转写稿（同一个文件，不另起「名字 2」）：页头照旧，正文换成最新的转写，指纹跟着更新。
 * rel 是它现在的位置（books.rel_path）。
 */
export async function rewriteTranscriptSnapshot(
  root: string,
  book: PlaceableBook,
  rel: string,
  opts: { ports?: SourceFilePorts } = {},
): Promise<void> {
  const ports = opts.ports ?? productionSourceFilePorts();
  if (!ports.writeFile) throw new Error('writeFile port missing');
  const content = sourceSnapshotContent(book, await transcriptBody(book, ports));
  await ports.writeFile(root, rel, content);
  await ports.setLocation(book.id, rel, await sha1Hex(content));
}

// ── 产品侧 ports ─────────────────────────────────────────────────────────────

async function readTranscriptParagraphs(bookId: string): Promise<TranscriptParagraphText[]> {
  const { loadTranscriptParagraphs } = await import('@/services/transcriptReadService');
  const paragraphs = await loadTranscriptParagraphs(bookId);
  // 中文句子直接接；英文句子之间补一个空格
  const join = (parts: string[]) => parts.reduce((acc, part) => (acc && /[\w.,!?;:]$/.test(acc) && /^\w/.test(part) ? `${acc} ${part}` : acc + part), '');
  return paragraphs.map(p => ({ startMs: p.startMs, text: join(p.sentences.map(s => s.text.trim())) }));
}

async function readRawText(bookId: string): Promise<string> {
  if (!isDesktop()) return '';
  const db = await getDb();
  const rows = await db.select<Array<{ raw_text: string }>>('SELECT raw_text FROM content_raw WHERE book_id = ? LIMIT 1', [bookId]);
  return rows[0]?.raw_text ?? '';
}

export function productionSourceFilePorts(): SourceFilePorts {
  return {
    copyIn: copyIntoWiki,
    createFile,
    readFile,
    ensureDir: (root, dirRel) => ensureDir(root, dirRel),
    readRawText,
    readTranscript: readTranscriptParagraphs,
    setLocation: setBookLocation,
    setFilePath: setBookFilePath,
    writeFile: async (root, rel, content) => { await writeFile(root, rel, content); },
  };
}
