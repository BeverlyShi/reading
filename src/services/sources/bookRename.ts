/**
 * bookRename — 资料改名之后让磁盘上的名字跟上。
 *
 * 各主题里显示的资料名都取自书库里同一个标题（替身按 book_id 指过去），所以标题一改所有主题立刻都是新名字，
 * 这一步由调用方先在内存和库里做完，界面不等磁盘。这里只管文件：存放的那份原文（旁边的摘录页由 relocate 一起挪）、
 * 各主题里的替身文件换成新名字，替身里写给外部助手看的标题一起换。
 *
 * 不卡的关键：整次只提交一次 git、在后台排队；树与索引只对改到的这几个文件（settleRenamedPages），不整库重读。
 * 连着改几次名时按顺序一次次做，每次都按库里当时的标题和位置算，最后落在最新的名字上。
 */
import { getBookLocations } from '@/services/bookLocationService';
import { freeSourceRel, isFolderLayout } from '@/services/sources/bookFolders';
import { bookRefContent, freeRefRel, refsOfBook } from '@/services/sources/bookRefs';
import { safeFileName } from '@/services/sources/sourceFiles';
import { relocate, type RelMove } from '@/services/wiki/relocate';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { excerptRelForSource } from '@/services/wiki/wikiLayout';
import { commitWiki, writeFile } from '@/services/wiki/wikiService';
import { useBookStore } from '@/stores/bookStore';
import { settleRenamedPages, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function extOf(rel: string): string {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

/**
 * 改名要挪哪些文件。原文保留原来的扩展名（标题里已经带着就不重复加），照片集是文件夹、没有扩展名；
 * 撞名照导入的规则加「 2」。名字没变的不挪。taken 是小写的已占用路径，会被改动。
 */
export function planBookRename(
  book: Pick<Book, 'title' | 'relPath' | 'format'>,
  refs: readonly string[],
  taken: Set<string>,
): { source: RelMove | null; refs: RelMove[] } {
  let source: RelMove | null = null;
  const from = book.relPath;
  if (from) {
    taken.delete(from.toLowerCase());
    taken.delete(excerptRelForSource(from).toLowerCase());
    const ext = book.format === 'photos' ? '' : extOf(from);
    const stem = safeFileName(book.title);
    const name = !ext || stem.toLowerCase().endsWith(ext.toLowerCase()) ? stem : `${stem}${ext}`;
    const to = freeSourceRel(dirOf(from), name, taken);
    if (to !== from) source = { from, to };
  }
  const refMoves: RelMove[] = [];
  for (const rel of refs) {
    taken.delete(rel.toLowerCase());
    const to = freeRefRel(dirOf(rel), book.title, taken);
    taken.add(to.toLowerCase());
    if (to !== rel) refMoves.push({ from: rel, to });
  }
  return { source, refs: refMoves };
}

async function renameNow(root: string, bookId: string): Promise<void> {
  const book = useBookStore.getState().books.find(item => item.id === bookId);
  if (!book) return;
  const index: WikiIndex = useWikiIndexStore.getState().index;
  const locations = await getBookLocations();
  const taken = new Set([
    ...useWikiStore.getState().tree.map(entry => entry.relPath.toLowerCase()),
    ...[...locations.values()].map(rel => rel.toLowerCase()),
  ]);
  const plan = planBookRename({ ...book, relPath: locations.get(bookId) ?? book.relPath }, refsOfBook(index, bookId), taken);
  const moves = [...(plan.source ? [plan.source] : []), ...plan.refs];
  if (moves.length === 0) return;

  const rewritten: Array<{ rel: string; text: string }> = [];
  let done: readonly RelMove[] = [];
  try {
    // 挪完一个也算数：中途失败时已挪成的照样改替身内容、对树和索引，再把错抛出去
    await relocate(root, moves, {
      index,
      commit: false,
      refresh: false,
      onDone: moved => { done = moved; },
      onRewritten: pages => rewritten.push(...pages),
    });
  } finally {
    const movedRefs = new Set(done.map(move => move.to));
    for (const move of plan.refs) {
      if (!movedRefs.has(move.to)) continue;
      await writeFile(root, move.to, bookRefContent(book), { commit: false })
        .catch(e => console.warn('[bookRename] failed to update reference, skipped:', move.to, e));
    }
    if (done.length > 0) {
      // i18n-exception: git 提交信息是数据
      void commitWiki(root, undefined, `wiki: 资料改名 ${book.title}`).catch(e => console.warn('[bookRename] git commit skipped:', e));
      await settleRenamedPages(root, done, rewritten);
    }
  }
}

let queue: Promise<void> = Promise.resolve();

/** 排进改名队列：书名已经由调用方改好，这里把磁盘上的文件名跟上。老布局（文件不在主题文件夹里）什么都不做 */
export function renameBookFiles(root: string, bookId: string): Promise<void> {
  if (!isFolderLayout(root)) return Promise.resolve();
  const run = queue.then(() => renameNow(root, bookId));
  queue = run.catch(() => {});
  return run;
}
