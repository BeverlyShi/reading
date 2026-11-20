/**
 * bookTexts — PDF、EPUB、转写稿「文字版」的磁盘端（生成见 tools/bookText）。
 *
 * - 位置：wiki 根下的隐藏目录 `.reading/texts/<book_id>.md`，按资料 ID 存：资料挪动、改名都不用跟着动。
 *   点开头的目录不进页面树，文件监听也不报（见 watch.ts）。
 * - 派生数据，不进版本历史：`.gitignore` 里由 app 维护一条 `.reading/texts/`（见 index.ts 的 ensureGitignoreAt）。
 * - 写入先写临时文件再改名，读的一方不会读到半份。删除找不到文件不算错。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { bookTextOutcome, type BookTextOptions, type BookTextSkip, type BookTextSource } from '../tools/bookText.js';

export const BOOK_TEXTS_DIR = '.reading/texts';

/** 资料 ID 只认这种形状（UUID、短 ID 都在内），挡住拼出 `..` 之类的路径 */
const BOOK_ID_RE = /^[A-Za-z0-9_-]+$/;

function checkBookId(bookId: string): void {
  if (!BOOK_ID_RE.test(bookId)) throw new Error(`invalid book id: ${bookId}`);
}

/** 文字版在 wiki 里的 rel（`.reading/texts/<id>.md`） */
export function bookTextRel(bookId: string): string {
  checkBookId(bookId);
  return `${BOOK_TEXTS_DIR}/${bookId}.md`;
}

/** 文字版的绝对路径 */
export function bookTextPath(root: string, bookId: string): string {
  return path.join(root, ...bookTextRel(bookId).split('/'));
}

export async function hasBookText(root: string, bookId: string): Promise<boolean> {
  try {
    return (await fs.stat(bookTextPath(root, bookId))).isFile();
  } catch {
    return false;
  }
}

/** 已经有文字版的资料 ID；目录还没建是空数组 */
export async function listBookTextIds(root: string): Promise<string[]> {
  let names: string[];
  try {
    names = await fs.readdir(path.join(root, ...BOOK_TEXTS_DIR.split('/')));
  } catch {
    return [];
  }
  return names.filter(name => name.endsWith('.md')).map(name => name.slice(0, -3)).filter(id => BOOK_ID_RE.test(id));
}

/** 整份写入（覆盖旧的），目录不在就建 */
export async function writeBookText(root: string, bookId: string, text: string): Promise<void> {
  const file = bookTextPath(root, bookId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** 删掉一份文字版；本来就没有不算错 */
export async function removeBookText(root: string, bookId: string): Promise<void> {
  await fs.rm(bookTextPath(root, bookId), { force: true });
}

export type BookTextRefreshResult = { status: 'written' } | { status: 'skipped'; reason: BookTextSkip };

/**
 * 重新生成一份文字版并写盘（覆盖旧的）。生成不了（扫描版、还没转写……）时不动盘上已有的那份，
 * 只有书已经不在了才顺手删掉。
 */
export async function refreshBookText(
  root: string,
  source: BookTextSource,
  bookId: string,
  opts: BookTextOptions,
): Promise<BookTextRefreshResult> {
  checkBookId(bookId);
  const outcome = await bookTextOutcome(source, bookId, opts);
  if ('skip' in outcome) {
    if (outcome.skip === 'not_found') await removeBookText(root, bookId).catch(() => {});
    return { status: 'skipped', reason: outcome.skip };
  }
  await writeBookText(root, bookId, outcome.text);
  return { status: 'written' };
}
