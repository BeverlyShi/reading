/**
 * bookFolders — 新布局下原文在文件夹之间的去留（主题即文件夹 · 批 2b，方案第七节）
 *
 * 老布局里原文的归属写在主题页头 `book_ids`；新布局里归属就是原文文件所在的文件夹（`books.rel_path`）。
 * 这里收拢新布局下原文的几条流程，各入口（导入、放进主题、移到、删除）都从这里走，别各自拼路径：
 *   · importDestDir：导入 / 放进主题的目标文件夹（主题文件夹或其子文件夹，缺省 `待整理/`）；
 *   · placeNewBook：导入完成后把书落进目标文件夹（sourceFiles.placeBookFile）；
 *   · moveBooksToFolder / undoBookMoves：把原文挪到另一个文件夹（经 relocate，旁边的摘录页一起挪），撤销 = 挪回去；
 *   · removeBookFiles：删除原文时删掉文件夹里的原文文件（照片集是整个相册文件夹）与旁边的摘录页；
 *   · resolveBookPath：阅读器读文件的路径（落了盘的 epub / pdf 以 `root + rel_path` 为准，根换了也读得到）。
 * 老布局（没有迁移标记）下这些入口一律不动盘，调用方照旧走页头 book_ids。
 */

import { getBookLocations, wikiAbsPath } from '@/services/bookLocationService';
import { isCopiedFormat, placeBookFile, rewriteTranscriptSnapshot, type PlaceableBook } from '@/services/sources/sourceFiles';
import { relocate, relocateRemoved, type RelMove } from '@/services/wiki/relocate';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { excerptRelForSource, INBOX_DIR, isFolderTopicRel } from '@/services/wiki/wikiLayout';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { commitWiki, deleteFile, deleteSourceFile, removeDir } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';

// ── 纯函数 ───────────────────────────────────────────────────────────────────

/** 新布局主题页 `X/主题.md` 所在的主题文件夹 `X`；不是新布局主题页返回 null */
export function topicFolderOfRel(topicRel: string | null | undefined): string | null {
  return topicRel && isFolderTopicRel(topicRel) ? topicRel.split('/')[0] : null;
}

/**
 * 导入 / 放进主题的目标文件夹：主题文件夹（可再带一层或几层子文件夹），没给主题（或给的不是新布局主题）就是 `待整理/`。
 * sub 是主题文件夹里的相对路径，首尾斜杠去掉。
 */
export function importDestDir(topicRel?: string | null, sub?: string | null): string {
  const folder = topicFolderOfRel(topicRel);
  if (!folder) return INBOX_DIR;
  const inner = (sub ?? '').replace(/^\/+|\/+$/g, '');
  return inner ? `${folder}/${inner}` : folder;
}

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

/** 文件名拆成名字与扩展名（文件夹 / 没有扩展名的扩展名为空） */
function splitExt(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/**
 * dir 里一个放得下 name 的位置：撞了试「名字 2」「名字 3」……（不分大小写，macOS 默认的盘不分）。
 * 原文旁边的摘录页会跟着挪过来，它的名字也得空着。用掉的位置记进 taken。
 */
export function freeSourceRel(dir: string, name: string, taken: Set<string>): string {
  const [base, ext] = splitExt(name);
  for (let n = 1; ; n++) {
    const file = n === 1 ? name : `${base} ${n}${ext}`;
    const rel = dir ? `${dir}/${file}` : file;
    const excerpt = excerptRelForSource(rel);
    if (taken.has(rel.toLowerCase()) || taken.has(excerpt.toLowerCase())) continue;
    taken.add(rel.toLowerCase());
    taken.add(excerpt.toLowerCase());
    return rel;
  }
}

/**
 * 一批书挪进 destDir 的挪动清单：没落盘的（rel_path 为空）跳过，已经直接在 destDir 里的跳过；
 * 给了 keepWithin（「放进主题」的主题文件夹、「移回未归类」的待整理）时，已经在它里面任意深度的也不动——
 * 放进主题不该把用户分好的子文件夹打散。
 * taken 是已占用的 rel（小写），挪出去的那几个位置先让出来（挪回原处不算撞名）。
 */
export function planBookMoves(
  bookIds: readonly string[],
  locations: ReadonlyMap<string, string>,
  destDir: string,
  taken: Set<string>,
  keepWithin?: string | null,
): Array<RelMove & { bookId: string }> {
  const dir = destDir.replace(/\/+$/, '');
  const stays = (from: string) => dirOf(from) === dir || (!!keepWithin && from.startsWith(`${keepWithin}/`));
  const moving = [...new Set(bookIds)]
    .map(bookId => ({ bookId, from: locations.get(bookId) }))
    .filter((item): item is { bookId: string; from: string } => !!item.from && !stays(item.from));
  for (const { from } of moving) {
    taken.delete(from.toLowerCase());
    taken.delete(excerptRelForSource(from).toLowerCase());
  }
  return moving.map(({ bookId, from }) => ({ bookId, from, to: freeSourceRel(dir, baseName(from), taken) }));
}

/** 阅读器读文件的路径：落了盘的 epub / pdf 读 wiki 里那份（root + rel_path），其余照旧 file_path */
export function resolveBookPath(book: Pick<Book, 'format' | 'filePath' | 'relPath'>, root: string | null | undefined): string {
  if (root && book.relPath && (book.format === 'epub' || book.format === 'pdf' || book.format === 'image' || book.format === 'file')) return wikiAbsPath(root, book.relPath);
  return book.filePath;
}

// ── 动盘 ─────────────────────────────────────────────────────────────────────

/** 当前已占用的 rel（小写）：文件树（只列 .md 与文件夹）+ 全部原文位置（PDF / EPUB 不在树里） */
function takenRels(locations: ReadonlyMap<string, string>): Set<string> {
  return new Set([
    ...useWikiStore.getState().tree.map(entry => entry.relPath.toLowerCase()),
    ...[...locations.values()].map(rel => rel.toLowerCase()),
  ]);
}

/** 这个根是不是新布局（老布局下各入口照旧走页头 book_ids） */
export function isFolderLayout(root: string | null | undefined): root is string {
  return isWikiLayoutV2(root);
}

/**
 * 把一批原文挪进 destDir（经 relocate：旁边的摘录页一起挪，按 rel 记的状态与 books.rel_path / file_path 跟着改，
 * 提交一次 git、刷新树与索引）。返回挪成的原文那几条（不含摘录页，带书 id），撤销交给 undoBookMoves。
 */
export async function moveBooksToFolder(
  root: string,
  bookIds: readonly string[],
  destDir: string,
  opts: {
    index?: WikiIndex;
    message?: string;
    keepWithin?: string | null;
    /** 顺带一起挪的页面 / 文件夹：和这批书走同一次提交、同一次刷新 */
    alsoMove?: readonly RelMove[];
    onDone?: (done: readonly RelMove[]) => void;
  } = {},
): Promise<Array<RelMove & { bookId: string }>> {
  const locations = await getBookLocations();
  const planned = planBookMoves(bookIds, locations, destDir, takenRels(locations), opts.keepWithin);
  const alsoMove = opts.alsoMove ?? [];
  if (planned.length === 0 && alsoMove.length === 0) return [];
  const moves = [...planned.map(({ from, to }) => ({ from, to })), ...alsoMove];
  const done = await relocate(root, moves, {
    index: opts.index,
    // i18n-exception: git 提交信息是数据
    message: opts.message ?? `wiki: 原文移到 ${destDir}`,
    onDone: opts.onDone,
  });
  const moved = new Set(done.map(move => move.from));
  // 挪进来的主题里本来有它的替身：文件都到这里了，替身不留，否则左栏出现两行
  const refs = [...(useWikiIndexStore.getState().index.sourceRefs ?? [])]
    .filter(([rel, bookId]) => bookIds.includes(bookId) && rel.split('/')[0] === destDir.split('/')[0])
    .map(([rel]) => rel);
  for (const rel of refs) await deleteFile(root, rel).catch(e => console.warn('[bookFolders] failed to delete reference, skipped:', rel, e));
  if (refs.length > 0) await relocateRemoved(root, refs);
  return planned.filter(move => moved.has(move.from));
}

/** 撤销 moveBooksToFolder：挪回原处（原处又被占了就报错，由调用方提示） */
export async function undoBookMoves(root: string, moves: readonly RelMove[]): Promise<void> {
  if (moves.length === 0) return;
  // i18n-exception: git 提交信息是数据
  await relocate(root, moves.map(move => ({ from: move.to, to: move.from })).reverse(), { message: 'wiki: 撤销移动原文' });
}

/** 当前 wiki 根，且已迁到新布局时才返回（导入、删除原文据此决定要不要动盘） */
export function folderLayoutRoot(): string | null {
  const root = useWikiStore.getState().root;
  return isFolderLayout(root) ? root : null;
}

/**
 * 新导入的一本书落进 destDir（缺省 `待整理/`）：新布局才落，老布局与没选 wiki 根时什么都不做、返回 null。
 * 返回要并进内存那本书的字段（rel_path、指纹；epub / pdf 另有指向副本的 file_path）。落盘失败不拦导入：
 * 书已经进库了，记一条警告、留着 rel_path 为空（界面显示「文件不见了」）。
 */
export async function placeNewBook(
  book: PlaceableBook,
  destDir?: string | null,
  /** quiet：一批导入时不每个文件刷一次树和索引，调用方导完统一刷（refreshWikiViews） */
  opts: { quiet?: boolean } = {},
): Promise<Pick<Book, 'relPath' | 'fileHash'> & Partial<Pick<Book, 'filePath'>> | null> {
  const root = folderLayoutRoot();
  if (!root) return null;
  try {
    const taken = new Set(useWikiStore.getState().tree.map(entry => entry.relPath.toLowerCase()));
    const result = await placeBookFile(root, book, destDir || INBOX_DIR, { taken: { has: rel => taken.has(rel.toLowerCase()) } });
    if (result.status === 'missing') return null;
    if (!opts.quiet) void refreshWikiViews();
    return {
      relPath: result.rel,
      fileHash: result.sha1,
      ...(isCopiedFormat(book.format) ? { filePath: wikiAbsPath(root, result.rel) } : {}),
    };
  } catch (e) {
    console.warn('[bookFolders] failed to place imported book, skipped:', book.id, e);
    return null;
  }
}

/**
 * 转写完成后重写这本书在文件夹里的转写稿（覆盖同一个文件）；还没落盘的（导入时没落成）这时补落进 `待整理/`。
 * 老布局什么都不做。失败只记警告：转写本身已经成功，转写稿下次转写再补。
 */
export async function refreshTranscriptFile(book: PlaceableBook): Promise<void> {
  const root = folderLayoutRoot();
  if (!root || book.format !== 'transcript') return;
  try {
    const rel = (await getBookLocations()).get(book.id);
    if (rel) await rewriteTranscriptSnapshot(root, book, rel);
    else await placeNewBook(book, INBOX_DIR);
    void refreshWikiViews();
  } catch (e) {
    console.warn('[bookFolders] failed to rewrite transcript file, skipped:', book.id, e);
  }
}

export async function refreshWikiViews(): Promise<void> {
  try {
    await useWikiStore.getState().refreshTree();
    await useWikiIndexStore.getState().refresh();
  } catch (e) {
    console.warn('[bookFolders] refresh failed:', e);
  }
}

/**
 * 删除原文时删掉它在文件夹里的文件：原文文件（照片集是整个相册文件夹）与旁边的摘录页，按 rel 记的状态摘掉，
 * 提交一次 git。老布局、没落盘的书什么都不做。每一样删不动只记警告（书已经从库里删了，文件留着用户还能手动清）。
 */
export async function removeBookFiles(
  root: string | null | undefined,
  book: { id: string; format: string; relPath?: string | null },
  opts: { knownRels?: Iterable<string> } = {},
): Promise<void> {
  if (!isFolderLayout(root) || !book.relPath) return;
  const rel = book.relPath;
  const removed: string[] = [];
  try {
    if (book.format === 'photos') {
      if (await removeDir(root, rel, { recursive: true })) removed.push(rel);
    } else {
      await (rel.toLowerCase().endsWith('.md') ? deleteFile : deleteSourceFile)(root, rel);
      removed.push(rel);
    }
  } catch (e) {
    console.warn('[bookFolders] failed to delete source file, skipped:', rel, e);
  }
  const excerpt = excerptRelForSource(rel);
  const known = new Set(opts.knownRels ?? [
    ...useWikiIndexStore.getState().index.byRel.keys(),
    ...useWikiStore.getState().tree.map(entry => entry.relPath),
  ]);
  if (known.has(excerpt)) {
    try {
      await deleteFile(root, excerpt);
      removed.push(excerpt);
    } catch (e) {
      console.warn('[bookFolders] failed to delete excerpt page, skipped:', excerpt, e);
    }
  }
  if (removed.length === 0) return;
  await relocateRemoved(root, removed);
  // i18n-exception: git 提交信息是数据
  await commitWiki(root, undefined, `wiki: 删除原文 ${rel}`).catch(() => { /* 提交失败不影响删除 */ });
}
