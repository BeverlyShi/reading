/**
 * bookRefs — 替身：一份资料存放在一个主题里，其他主题用替身引用（全库只存一份，见 wikiLayout.SOURCE_REF_TYPE）。
 *
 * 这里收拢三件事：
 *   · 导入撞了重复怎么办（classifyDuplicate、settleDuplicates）：本主题已有 → 跳过；还在待整理 → 挪过来；
 *     在别的主题 → 不问用户，直接加替身，提示里给撤销；
 *   · 替身的增删（addBookRef / removeBookRefs / removeAllBookRefs）；
 *   · 从一个主题里拿掉资料（removeBookFromTopic）：拿掉替身只删替身；拿掉存放它的那份，
 *     其他主题还在用就把文件交给第一个替身所在的位置，书和摘录都不动；谁都不用了才真删（返回 'delete'，由调用方走删除确认）。
 */

import { getBookLocations } from '@/services/bookLocationService';
import { moveBooksToFolder, refreshWikiViews } from '@/services/sources/bookFolders';
import { safeFileName } from '@/services/sources/sourceFiles';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { INBOX_DIR, SOURCE_REF_FILE_SUFFIX, SOURCE_REF_TYPE } from '@/services/wiki/wikiLayout';
import { relocateRemoved } from '@/services/wiki/relocate';
import { createFile, deleteFile, ensureDir } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';

type RefIndex = Pick<WikiIndex, 'sourceRefs'>;

function firstSegment(rel: string): string {
  return rel.split('/')[0];
}

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

/** 这本书所有的替身 rel */
export function refsOfBook(index: RefIndex, bookId: string): string[] {
  return [...(index.sourceRefs ?? [])].filter(([, id]) => id === bookId).map(([rel]) => rel).sort();
}

/**
 * 除了 topicDir，这本书还在哪些主题文件夹里：存放它的那个，加上有替身的那些。
 * 待整理不是主题，不算。
 */
export function otherTopicDirsOfBook(
  book: Pick<Book, 'id' | 'relPath'>,
  index: RefIndex,
  topicDir: string,
): string[] {
  const dirs = new Set<string>();
  if (book.relPath) dirs.add(firstSegment(book.relPath));
  for (const rel of refsOfBook(index, book.id)) dirs.add(firstSegment(rel));
  dirs.delete(topicDir);
  dirs.delete(INBOX_DIR);
  return [...dirs].sort((a, b) => a.localeCompare(b, 'zh'));
}

/** 替身文件的内容：只记书 id。正文一句话是给直接读文件夹的外部助手看的 */
export function bookRefContent(book: Pick<Book, 'id' | 'title'>): string {
  return `---\ntype: ${SOURCE_REF_TYPE}\nbook_id: ${book.id}\n---\n\n${JSON.stringify(book.title)} is stored in another topic. Read it by book_id with browse_topics.\n`;
}

/** dir 里替身文件的位置，撞名试「名字 引用 2.md」 */
export function freeRefRel(dir: string, title: string, taken: ReadonlySet<string>): string {
  const base = `${safeFileName(title)}${SOURCE_REF_FILE_SUFFIX}`;
  for (let n = 1; ; n++) {
    const rel = `${dir}/${n === 1 ? base : `${base} ${n}`}.md`;
    if (!taken.has(rel.toLowerCase())) return rel;
  }
}

function takenRels(): Set<string> {
  return new Set(useWikiStore.getState().tree.map(entry => entry.relPath.toLowerCase()));
}

/** 在 destDir 建一个替身，返回它的 rel。调用方刷新树和索引 */
export async function addBookRef(root: string, book: Pick<Book, 'id' | 'title'>, destDir: string, taken = takenRels()): Promise<string> {
  await ensureDir(root, destDir);
  const rel = freeRefRel(destDir, book.title, taken);
  await createFile(root, rel, bookRefContent(book));
  taken.add(rel.toLowerCase());
  return rel;
}

/** 删一批替身文件（不存在的跳过）。调用方刷新树和索引 */
export async function removeBookRefs(root: string, rels: readonly string[]): Promise<void> {
  const removed: string[] = [];
  for (const rel of rels) {
    try {
      await deleteFile(root, rel);
      removed.push(rel);
    } catch (e) {
      console.warn('[bookRefs] failed to delete reference, skipped:', rel, e);
    }
  }
  if (removed.length > 0) await relocateRemoved(root, removed);
}

/** 书从库里删掉时，它所有的替身一起删 */
export async function removeAllBookRefs(root: string, bookId: string): Promise<void> {
  const rels = refsOfBook(useWikiIndexStore.getState().index, bookId);
  if (rels.length === 0) return;
  await removeBookRefs(root, rels);
  await refreshWikiViews();
}

// ── 导入撞重复 ───────────────────────────────────────────────────────────────

export type DuplicatePlace = 'same' | 'inbox' | 'other';

/**
 * 撞上的那本书和导入目标的关系：
 *   same = 本主题已有（存放或替身），或目标本身不在主题里（待整理没法引用），跳过；
 *   inbox = 还在待整理、没有归属，直接挪过来；
 *   other = 在别的主题，加替身。
 */
export function classifyDuplicate(
  book: Pick<Book, 'id' | 'relPath'>,
  destDir: string | null | undefined,
  index: RefIndex,
): DuplicatePlace {
  const destTopic = destDir ? firstSegment(destDir) : INBOX_DIR;
  if (destTopic === INBOX_DIR || !book.relPath) return 'same';
  const stored = firstSegment(book.relPath);
  if (stored === destTopic || refsOfBook(index, book.id).some(rel => firstSegment(rel) === destTopic)) return 'same';
  if (stored === INBOX_DIR) return 'inbox';
  return 'other';
}

export interface DuplicateOutcome {
  /** 已经上传、跳过的（标题） */
  same: string[];
  /** 从待整理挪过来的（标题） */
  moved: string[];
  /** 加了替身的：撤销用 rel，提示用标题和原主题 */
  refs: Array<{ rel: string; title: string; topic: string }>;
}

/** 一批撞重复的书按 classifyDuplicate 处理完，结果交给调用方合成一条提示 */
export async function settleDuplicates(
  root: string,
  duplicates: ReadonlyArray<{ book: Book; destDir: string }>,
): Promise<DuplicateOutcome> {
  const outcome: DuplicateOutcome = { same: [], moved: [], refs: [] };
  const index = useWikiIndexStore.getState().index;
  const taken = takenRels();
  const handled = new Set<string>();
  for (const { book, destDir } of duplicates) {
    // 同一批里同一份文件选了两次：第一次处理完，第二次就是本主题已有
    const place = handled.has(book.id) ? 'same' : classifyDuplicate(book, destDir, index);
    handled.add(book.id);
    if (place === 'same') {
      outcome.same.push(book.title);
    } else if (place === 'inbox') {
      await moveBooksToFolder(root, [book.id], destDir, { index });
      outcome.moved.push(book.title);
    } else {
      const rel = await addBookRef(root, book, destDir, taken);
      outcome.refs.push({ rel, title: book.title, topic: firstSegment(book.relPath!) });
    }
  }
  if (outcome.refs.length > 0 || outcome.moved.length > 0) await refreshWikiViews();
  return outcome;
}

// ── 从主题里拿掉 ─────────────────────────────────────────────────────────────

/**
 * 把书交给还在用它的主题：删掉第一个替身，文件挪到那个位置（经 relocate，摘录页一起走）。
 * 没有别的主题在用返回 false。
 */
async function handOver(root: string, index: WikiIndex, bookId: string, leavingDir: string): Promise<boolean> {
  const target = refsOfBook(index, bookId).find(rel => firstSegment(rel) !== leavingDir);
  if (!target) return false;
  await removeBookRefs(root, [target]);
  await ensureDir(root, dirOf(target));
  await moveBooksToFolder(root, [bookId], dirOf(target), { index });
  return true;
}

/** 主题要整个删掉：里面存放的、其他主题还在用的文件先交出去。返回交出去的那些原位置 */
export async function handOverStoredBooks(root: string, index: WikiIndex, topicDir: string): Promise<Set<string>> {
  const locations = await getBookLocations().catch(() => new Map<string, string>());
  const handed = new Set<string>();
  for (const [bookId, rel] of locations) {
    if (firstSegment(rel) === topicDir && await handOver(root, index, bookId, topicDir)) handed.add(rel);
  }
  return handed;
}

/**
 * 从 topicDir 里拿掉一份资料。
 *   'removed' = 只去掉了本主题这一行，书还在（可能归了别的主题）；
 *   'delete' = 没有别的主题在用，要真删，由调用方走删除确认。
 */
export async function removeBookFromTopic(
  root: string,
  index: WikiIndex,
  book: Pick<Book, 'id' | 'relPath'>,
  topicDir: string,
): Promise<'removed' | 'delete'> {
  const localRefs = refsOfBook(index, book.id).filter(rel => firstSegment(rel) === topicDir);
  const storedHere = !!book.relPath && firstSegment(book.relPath) === topicDir;
  if (localRefs.length > 0 && !storedHere) {
    await removeBookRefs(root, localRefs);
    await refreshWikiViews();
    return 'removed';
  }
  if (storedHere && await handOver(root, index, book.id, topicDir)) {
    await refreshWikiViews();
    return 'removed';
  }
  return 'delete';
}
