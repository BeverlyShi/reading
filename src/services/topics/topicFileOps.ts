/**
 * topicFileOps — 主题里文件和文件夹的建、挪、改名、删、替身（助手工具改版 · 批 3a，方案第七节）。
 *
 * 主题左栏（WikiPage 的 tree* 动作）和助手的 manage_files 都走这里，规则只写一份：
 *   · makeFolder：建文件夹；exact = 这个路径必须还空着，否则按「新建文件夹 2」自动起名；
 *   · moveEntries：资料走 moveBooksToFolder（摘录页跟着走、目标主题里它的替身删掉），页面 / 文件夹 / 替身走 relocate，
 *     撞名换「名字 2」；替身挪进资料本身所在的主题 = 删掉替身；页面不能进待整理。返回撤销用的信息，交给 undoMoves；
 *   · renameEntry：页面按 renameOutput 的规则（连反链一起改），文件夹同目录撞名拒绝；资料与替身暂不支持；
 *   · deleteEntries：页面直接删（返回链到它的页面），资料先从所在主题拿掉（别的主题有替身就交出去），没人用才真删；
 *     替身只删替身；文件夹空的直接删，不空要 withContents 才逐项删里面的东西；
 *   · addAlias / removeAlias：替身的增删。
 * 左栏手排顺序跟着改：挪动、改名走 relocate 时由它收尾；删掉的在 deleteEntries 最后摘掉。
 * 逐项执行，一项失败不拦其他项。纯服务：不弹 toast、不碰标签；树与索引由底层（relocate 等）刷新，调用方需要时再刷一次。
 *
 * 文件树与书库默认从 store 取，测试和工具可以经 ctx 显式传。index 用调用方给的那份；一批里前面的项动过盘之后，
 * 后面的项改用 store 里刷新过的索引（底层每一步都会刷新），免得拿旧索引去改已经挪走的文件。
 */

import i18n from '@/i18n';
import { buildTopicTree, type TopicTreeNode } from '@/components/topics/topicTreeModel';
import { freeSourceRel, moveBooksToFolder, refreshWikiViews, undoBookMoves } from '@/services/sources/bookFolders';
import { addBookRef, refsOfBook, removeBookFromTopic, removeBookRefs } from '@/services/sources/bookRefs';
import { relocate, type RelMove } from '@/services/wiki/relocate';
import { forgetTreeOrder } from './topicTreeOrder';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { INBOX_DIR } from '@/services/wiki/wikiLayout';
import { deleteFile, ensureDir, readFile, removeDir, type WikiEntry } from '@/services/wiki/wikiService';
import { useBookStore } from '@/stores/bookStore';
import { usePhotoStore } from '@/stores/photoStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';
import { isValidTopicTitle, titleRuleMessage } from './createTopic';
import { caseOnlyMessage, planOutputRename, renameOutput } from './renameOutput';

export type FileEntryKind = 'book' | 'page' | 'folder' | 'alias';

/**
 * 要操作的一项。book 的 rel 是资料文件本身，或资料在某个主题里的替身（左栏的行）——「从哪个主题拿掉」看 rel 所在的主题；
 * alias 的 rel 是替身文件。bookId 不给就按 rel 找。
 */
export interface FileEntry {
  kind: FileEntryKind;
  rel: string;
  bookId?: string;
}

export interface FileOpsContext {
  /** 文件树（listTree 全量）；不给取 wikiStore */
  tree?: readonly WikiEntry[];
  /** 书库；不给取 bookStore */
  books?: readonly Book[];
}

// ── 小工具 ───────────────────────────────────────────────────────────────────

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

function topicOf(rel: string): string {
  return rel.split('/')[0];
}

function trimSlashes(path: string): string {
  return path.replace(/^\/+|\/+$/g, '');
}

function treeOf(ctx: FileOpsContext): readonly WikiEntry[] {
  return ctx.tree ?? useWikiStore.getState().tree ?? [];
}

function booksOf(ctx: FileOpsContext): readonly Book[] {
  return ctx.books ?? useBookStore.getState().books;
}

/** 已占用的位置（小写）：文件树只列 .md 与文件夹，PDF、图片这些要按书的 rel_path 补上 */
function takenRels(ctx: FileOpsContext): Set<string> {
  return new Set([
    ...treeOf(ctx).map(entry => entry.relPath.toLowerCase()),
    ...booksOf(ctx).flatMap(book => (book.relPath ? [book.relPath.toLowerCase()] : [])),
  ]);
}

function bookOfEntry(entry: FileEntry, index: Pick<WikiIndex, 'sourceRefs'>, books: readonly Book[]): Book | undefined {
  const id = entry.bookId ?? (entry.kind === 'alias' ? index.sourceRefs?.get(entry.rel) : undefined);
  return id ? books.find(book => book.id === id) : books.find(book => book.relPath === entry.rel);
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : String(e);
}

function fail(message: string): never {
  throw new Error(message);
}

/** 主题本身（根下一级）与待整理不是「文件夹」：改名、删除走主题那一套 */
function assertInnerFolder(rel: string): void {
  if (!rel.includes('/')) fail(i18n.t('topics:fileOps.topicFolder', { name: rel }));
}

/** 一批里的第一项用调用方给的索引；之前动过盘就换 store 里刷新过的 */
function indexFor(given: WikiIndex, touched: boolean): WikiIndex {
  return touched ? useWikiIndexStore.getState().index : given;
}

// ── 建文件夹 ─────────────────────────────────────────────────────────────────

/**
 * 在 dirRel 里建一个文件夹，返回它的 rel。exact = 这个路径必须还空着（工具用：用户点名了路径）；
 * 否则撞名按「名字 2」起（左栏「新建文件夹」）。
 */
export async function makeFolder(
  root: string,
  dirRel: string,
  name: string = i18n.t('topics:tree.newFolderName'),
  opts: { exact?: boolean } = {},
  ctx: FileOpsContext = {},
): Promise<string> {
  const dir = trimSlashes(dirRel);
  const clean = name.trim();
  if (!dir) fail(i18n.t('topics:fileOps.notFound', { path: dirRel }));
  if (!isValidTopicTitle(clean)) throw new Error(titleRuleMessage());
  const taken = takenRels(ctx);
  let rel: string;
  if (opts.exact) {
    rel = `${dir}/${clean}`;
    if (taken.has(rel.toLowerCase())) fail(i18n.t('topics:fileOps.pathExists', { path: rel }));
  } else {
    rel = freeSourceRel(dir, clean, taken);
  }
  await ensureDir(root, rel, { keep: true });
  return rel;
}

// ── 挪 ───────────────────────────────────────────────────────────────────────

export interface MoveUndo {
  /** 资料的挪动（moveBooksToFolder 的结果），撤销走 undoBookMoves */
  bookMoves: RelMove[];
  /** 页面、文件夹、替身的挪动 */
  moves: RelMove[];
  /** 挪回资料本身所在主题时删掉的替身：撤销时在原处重建 */
  removedAliases: Array<{ rel: string; book: Pick<Book, 'id' | 'title'> }>;
}

export interface MoveResult {
  rel: string;
  /** moved = 挪好了；unchanged = 本来就在那儿；alias_removed = 替身挪进了资料本身所在的主题，替身删掉 */
  status: 'moved' | 'unchanged' | 'alias_removed' | 'failed';
  /** 现在的位置（moved / unchanged） */
  to?: string;
  reason?: string;
}

/** 把一批东西挪进 targetDir（主题或主题里的文件夹，也可以是待整理）。逐项执行，一项失败不拦其他项 */
export async function moveEntries(
  root: string,
  index: WikiIndex,
  entries: readonly FileEntry[],
  targetDir: string,
  ctx: FileOpsContext = {},
): Promise<{ results: MoveResult[]; undo: MoveUndo }> {
  const target = trimSlashes(targetDir);
  const books = booksOf(ctx);
  const taken = takenRels(ctx);
  const undo: MoveUndo = { bookMoves: [], moves: [], removedAliases: [] };
  // 结果和 entries 一一对应：真正的挪动攒到最后一起做，一批只提交一次 git、只刷新一次
  const results = new Array<MoveResult>(entries.length);
  const bookPlans: Array<{ i: number; entry: FileEntry; book: Book }> = [];
  const plainPlans: Array<{ i: number; entry: FileEntry; to: string }> = [];
  let touched = false;

  const seen = new Set<string>();
  for (const [i, entry] of entries.entries()) {
    if (seen.has(entry.rel)) {
      results[i] = { rel: entry.rel, status: 'unchanged', to: entry.rel }; // 同一项传了两次：只挪一次
      continue;
    }
    seen.add(entry.rel);
    const current = indexFor(index, touched);
    try {
      if (!target) fail(i18n.t('topics:fileOps.notFound', { path: targetDir }));
      if (entry.kind === 'page' && topicOf(target) === INBOX_DIR) fail(i18n.t('topics:fileOps.pageToInbox'));
      if (entry.kind === 'folder') {
        assertInnerFolder(entry.rel);
        if (target === entry.rel || target.startsWith(`${entry.rel}/`)) fail(i18n.t('topics:fileOps.intoItself'));
      }

      if (entry.kind === 'book') {
        const book = bookOfEntry(entry, current, books);
        if (!book) fail(i18n.t('topics:fileOps.notFound', { path: entry.rel }));
        bookPlans.push({ i, entry, book });
        continue;
      }

      if (entry.kind === 'alias') {
        const book = bookOfEntry(entry, current, books);
        if (book?.relPath && topicOf(book.relPath) === topicOf(target)) {
          touched = true;
          await removeBookRefs(root, [entry.rel]);
          undo.removedAliases.push({ rel: entry.rel, book: { id: book.id, title: book.title } });
          results[i] = { rel: entry.rel, status: 'alias_removed' };
          continue;
        }
      }

      if (dirOf(entry.rel) === target) {
        results[i] = { rel: entry.rel, status: 'unchanged', to: entry.rel };
        continue;
      }
      plainPlans.push({ i, entry, to: freeSourceRel(target, baseName(entry.rel), taken) });
    } catch (e) {
      results[i] = { rel: entry.rel, status: 'failed', reason: messageOf(e) };
    }
  }

  if (bookPlans.length > 0 || plainPlans.length > 0) {
    const alsoMove = plainPlans.map(({ entry, to }) => ({ from: entry.rel, to }));
    const current = indexFor(index, touched);
    let done = new Map<string, string>();
    let reason: string | undefined;
    const onDone = (moves: readonly RelMove[]) => { done = new Map(moves.map(move => [move.from, move.to])); };
    try {
      if (bookPlans.length > 0) {
        await moveBooksToFolder(root, bookPlans.map(plan => plan.book.id), target, { index: current, alsoMove, onDone });
      } else {
        await relocate(root, alsoMove, { index: current, onDone });
      }
    } catch (e) {
      reason = messageOf(e);
    }
    for (const { i, entry, book } of bookPlans) {
      const from = book.relPath ?? entry.rel;
      const to = done.get(from);
      if (to) {
        undo.bookMoves.push({ from, to });
        results[i] = { rel: entry.rel, status: 'moved', to };
      } else {
        results[i] = reason ? { rel: entry.rel, status: 'failed', reason } : { rel: entry.rel, status: 'unchanged', to: entry.rel };
      }
    }
    for (const { i, entry } of plainPlans) {
      const to = done.get(entry.rel);
      if (to) {
        undo.moves.push({ from: entry.rel, to });
        results[i] = { rel: entry.rel, status: 'moved', to };
      } else {
        results[i] = { rel: entry.rel, status: 'failed', reason };
      }
    }
  }
  return { results, undo };
}

/** 撤销 moveEntries：倒着挪回去，删掉的替身在原处重建 */
export async function undoMoves(root: string, undo: MoveUndo): Promise<void> {
  if (undo.moves.length > 0) {
    // i18n-exception: git 提交信息是数据
    await relocate(root, undo.moves.map(move => ({ from: move.to, to: move.from })).reverse(), { message: 'wiki: 撤销移动' });
  }
  await undoBookMoves(root, undo.bookMoves);
  for (const { rel, book } of undo.removedAliases) await addBookRef(root, book, dirOf(rel));
  if (undo.removedAliases.length > 0) await refreshWikiViews();
}

// ── 改名 ─────────────────────────────────────────────────────────────────────

export interface RenameResult {
  /** 改名后的位置（没变就是原来的） */
  rel: string;
  /** 页面：有链接指向它、跟着改了链接的页面数；文件夹为 0 */
  linkedPages: number;
}

/**
 * 改名。页面按 renameOutput 的规则（同主题重名、只改大小写、保留名都拒绝），反链跟着改；
 * 文件夹在同一层改名，撞名拒绝。beforeWrite 在动盘之前调（界面用它存掉并作废这一页欠着的保存）。
 */
export async function renameEntry(
  root: string,
  index: WikiIndex,
  entry: FileEntry,
  newName: string,
  opts: { beforeWrite?: (rel: string) => Promise<void> } = {},
  ctx: FileOpsContext = {},
): Promise<RenameResult> {
  if (entry.kind === 'book' || entry.kind === 'alias') fail(i18n.t('topics:fileOps.sourceRename'));
  const name = newName.trim();
  if (!isValidTopicTitle(name)) throw new Error(titleRuleMessage());

  if (entry.kind === 'page') {
    if (index.byRel.get(entry.rel)?.type === 'question') fail(i18n.t('topics:fileOps.topicFolder', { name: topicOf(entry.rel) }));
    const plan = planOutputRename({ index, tree: treeOf(ctx), rel: entry.rel, input: name });
    if (plan.kind === 'same') return { rel: entry.rel, linkedPages: 0 };
    if (plan.kind === 'case') throw new Error(caseOnlyMessage());
    if (plan.kind === 'invalid') throw new Error(plan.message);
    if (plan.kind === 'taken') fail(i18n.t('topics:errors.pageNameTaken', { title: plan.title }));
    const linked = new Set(index.backlinks.get(entry.rel) ?? []);
    linked.delete(entry.rel);
    await opts.beforeWrite?.(entry.rel);
    const rel = await renameOutput(root, index, entry.rel, plan.title);
    return { rel, linkedPages: linked.size };
  }

  assertInnerFolder(entry.rel);
  const to = `${dirOf(entry.rel)}/${name}`;
  if (to === entry.rel) return { rel: entry.rel, linkedPages: 0 };
  if (takenRels(ctx).has(to.toLowerCase())) fail(i18n.t('topics:tree.nameTaken', { name }));
  await opts.beforeWrite?.(entry.rel);
  await relocate(root, [{ from: entry.rel, to }], { index });
  return { rel: to, linkedPages: 0 };
}

// ── 删 ───────────────────────────────────────────────────────────────────────

export interface DeleteResult {
  rel: string;
  kind: FileEntryKind;
  /**
   * deleted = 删掉了（资料从主题里拿掉了替身也算）；handed_over = 资料别的主题还在用，挪到了第一个替身的位置；
   * not_empty = 文件夹不空、没传 withContents，没删；needs_confirm = 资料没人用了、调用方要自己确认（deleteUnusedBooks: false）；
   * failed = 出错，原因在 reason
   */
  status: 'deleted' | 'handed_over' | 'not_empty' | 'needs_confirm' | 'failed';
  reason?: string;
  /** handed_over：资料现在所在的文件夹 */
  movedTo?: string;
  /** 页面：正文链到它的页面（删掉之后它们的链接悬空） */
  danglingFrom?: string[];
  /** 页面：删掉前的全文（界面撤销用） */
  content?: string;
  /** not_empty：文件夹里直接的子项 */
  contents?: Array<{ name: string; kind: FileEntryKind }>;
}

export interface DeleteOptions {
  /** 文件夹不空也删：先逐项删里面的东西（规则同单删），全删掉了再删文件夹 */
  withContents?: boolean;
  /** 资料没有别的主题在用时真删（默认）；false = 不删，返回 needs_confirm，由调用方走确认框 */
  deleteUnusedBooks?: boolean;
}

function entryOfNode(node: TopicTreeNode): FileEntry {
  if (node.kind === 'book') return { kind: node.reference ? 'alias' : 'book', rel: node.rel, bookId: node.bookId };
  return { kind: node.kind, rel: node.rel };
}

/** 文件夹里直接的子项，口径同左栏文件树（摘录页跟着资料走、不单列；不认识的文件随文件夹一起删） */
function childrenOf(folderRel: string, index: WikiIndex, ctx: FileOpsContext): FileEntry[] {
  return buildTopicTree(folderRel, treeOf(ctx), index, booksOf(ctx)).map(entryOfNode);
}

/** 删一批东西。逐项执行，一项失败不拦其他项；文件夹连里面一起删时，里面每一项的结果排在文件夹自己那一行前面 */
export async function deleteEntries(
  root: string,
  index: WikiIndex,
  entries: readonly FileEntry[],
  opts: DeleteOptions = {},
  ctx: FileOpsContext = {},
): Promise<DeleteResult[]> {
  const results: DeleteResult[] = [];
  let touched = false;

  const deleteOne = async (entry: FileEntry): Promise<DeleteResult> => {
    const current = indexFor(index, touched);
    const base = { rel: entry.rel, kind: entry.kind };
    try {
      if (entry.kind === 'page') {
        const content = await readFile(root, entry.rel);
        touched = true;
        await deleteFile(root, entry.rel);
        const danglingFrom = [...new Set(current.backlinks.get(entry.rel) ?? [])].filter(from => from !== entry.rel);
        return { ...base, status: 'deleted', content, danglingFrom };
      }

      if (entry.kind === 'alias') {
        touched = true;
        await removeBookRefs(root, [entry.rel]);
        return { ...base, status: 'deleted' };
      }

      if (entry.kind === 'book') {
        const book = bookOfEntry(entry, current, booksOf(ctx));
        if (!book) fail(i18n.t('topics:fileOps.notFound', { path: entry.rel }));
        const topicDir = topicOf(entry.rel);
        const storedHere = !!book.relPath && topicOf(book.relPath) === topicDir;
        const heir = refsOfBook(current, book.id).find(rel => topicOf(rel) !== topicDir);
        touched = true;
        if (await removeBookFromTopic(root, current, book, topicDir) === 'removed') {
          if (!storedHere) return { ...base, status: 'deleted' };
          return { ...base, status: 'handed_over', ...(heir ? { movedTo: dirOf(heir) } : {}) };
        }
        if (opts.deleteUnusedBooks === false) return { ...base, status: 'needs_confirm' };
        await useBookStore.getState().removeBook(book.id);
        if (book.format === 'photos') usePhotoStore.getState().forgetAlbums([book.id]);
        return { ...base, status: 'deleted' };
      }

      assertInnerFolder(entry.rel);
      const children = childrenOf(entry.rel, current, ctx);
      if (children.length > 0 && !opts.withContents) {
        return { ...base, status: 'not_empty', contents: children.map(child => ({ name: baseName(child.rel), kind: child.kind })) };
      }
      let blocked = false;
      for (const child of children) {
        const result = await deleteOne(child);
        results.push(result);
        if (result.status === 'failed' || result.status === 'needs_confirm' || result.status === 'not_empty') blocked = true;
      }
      if (blocked) return { ...base, status: 'failed', reason: i18n.t('topics:fileOps.childFailed') };
      touched = true;
      await removeDir(root, entry.rel, { recursive: true });
      return { ...base, status: 'deleted' };
    } catch (e) {
      return { ...base, status: 'failed', reason: messageOf(e) };
    }
  };

  for (const entry of entries) results.push(await deleteOne(entry));
  const gone = results.filter(result => result.status === 'deleted').map(result => result.rel);
  if (gone.length > 0) await forgetTreeOrder(root, gone).catch(e => console.warn('[topicFileOps] tree order cleanup skipped:', e));
  return results;
}

// ── 替身 ─────────────────────────────────────────────────────────────────────

/**
 * 在 destDir 放一个资料的替身，返回替身的 rel。资料本来就存放在这个主题里拒绝；
 * 同一个文件夹里已经有它的替身就返回那一个（created = false），不重复建。
 */
export async function addAlias(
  root: string,
  book: Pick<Book, 'id' | 'title' | 'relPath'>,
  destDir: string,
  index: Pick<WikiIndex, 'sourceRefs'> = useWikiIndexStore.getState().index,
): Promise<{ rel: string; created: boolean }> {
  const dir = trimSlashes(destDir);
  if (book.relPath && topicOf(book.relPath) === topicOf(dir)) fail(i18n.t('topics:fileOps.aliasHomeTopic'));
  const existing = refsOfBook(index, book.id).find(rel => dirOf(rel) === dir);
  if (existing) return { rel: existing, created: false };
  return { rel: await addBookRef(root, book, dir), created: true };
}

/** 删一个替身，资料本身不动 */
export async function removeAlias(root: string, rel: string): Promise<void> {
  await removeBookRefs(root, [rel]);
}
