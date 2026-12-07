/**
 * 写入命令的规划（任务 14）：主题与文件的建 / 挪 / 改名 / 删、替身、建页面。每条命令在一个 Planner 上攒操作，
 * 由调用方 build() 成事务交给服务执行；规则口径同界面（src/services/topics/topicFileOps.ts、createTopic.ts、renameTopic.ts、
 * deleteTopic.ts、createOutput.ts、src/services/sources/bookFolders.ts、bookRefs.ts），那边是左栏在界面进程里直接动盘的版本，
 * 搬进服务的这一份先规划、后经意图日志执行。
 *
 * 和界面版不同的地方：
 *   · 整条命令一个事务：一批里前面几项的挪动、改名对后面几项立刻可见（Planner 的当前状态），最后一起落盘、一次 git 提交；
 *   · 规划期就能判定的失败（名字不合规、撞名、找不到）逐项记进结果，不拦其他项；执行期失败整条回滚。
 */
import type { QuestionStatus } from '../wikiIndex/frontmatter.js';
import { setQuestionStatus } from '../wikiIndex/frontmatter.js';
import {
  excerptRelForSource,
  INBOX_DIR,
  isFolderTopicRel,
  LEGACY_TOPICS_DIR,
  topicDirOf,
  topicRelOf,
} from '../wikiIndex/layout.js';
import { buildNameIndex, resolveName } from '../wikiIndex/names.js';
import { appendIntro, removeIntros, setIntroStatuses, TOPIC_INTRO_REL } from '../wikiIndex/topicIntro.js';
import type { WikiIndex, WikiPage } from '../wikiIndex/build.js';
import { rewriteTopicLinksInText } from './linkRewrite.js';
import { fail, message, WriteRuleError } from './messages.js';
import {
  bookCitationRaw,
  bookPageFileName,
  bookRefContent,
  folderOutputFileContent,
  freeRefRel,
  freeSourceRel,
  isValidTopicTitle,
  nextOutputRel,
  outputFileContent,
  planOutputRename,
  safeFileName,
  excerptPageContent,
  topicFileContent,
  topicRelForLayout,
  treeFileTitles,
  UNTITLED_BOOK_PAGE_NAMES,
  UNTITLED_OUTPUT_NAMES,
} from './naming.js';
import type { PlanBook, Planner, WriteKind } from './planner.js';
import type { RelMove } from './txn.js';

/** 根目录的待办文件（主题改名时里面的 [[旧名]] 跟着改） */
export const TODO_FILE_REL = '待办.md';
/** 老布局的输出目录 */
const OUTPUT_DIR = '输出';
/** 老布局的内容总结目录（遗留：MCP 建「总结页」照旧落这里，内容迁移再转走） */
const LEGACY_SOURCE_DIR = 'sources';

export type FileEntryKind = 'book' | 'page' | 'folder' | 'alias';

export interface FileEntry {
  kind: FileEntryKind;
  rel: string;
  bookId?: string;
}

export interface MoveOutcome {
  rel: string;
  status: 'moved' | 'unchanged' | 'alias_removed' | 'failed';
  to?: string;
  reason?: string;
}

export interface DeleteOutcome {
  rel: string;
  kind: FileEntryKind;
  status: 'deleted' | 'handed_over' | 'not_empty' | 'needs_confirm' | 'failed';
  reason?: string;
  movedTo?: string;
  danglingFrom?: string[];
  contents?: Array<{ name: string; kind: FileEntryKind }>;
}

export interface AliasOutcome {
  target: string;
  status: 'created' | 'exists' | 'removed' | 'failed';
  rel?: string;
  reason?: string;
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

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : String(e);
}

/** 新写的正文记给谁：用户在 app 里 = user，助手 / MCP / 中转 = ai */
function authorKind(p: Planner): WriteKind {
  return p.ctx.who;
}

/** 这本书所有的替身（当前位置） */
function refsOfBook(p: Planner, bookId: string): string[] {
  return [...p.refs].filter(([, id]) => id === bookId).map(([rel]) => rel).sort();
}

function bookOf(p: Planner, id: string): PlanBook | undefined {
  return p.ctx.books.find(book => book.id === id);
}

function bookOfEntry(p: Planner, entry: FileEntry): PlanBook | undefined {
  const id = entry.bookId ?? (entry.kind === 'alias' ? p.refs.get(entry.rel) : undefined);
  if (id) return bookOf(p, id);
  for (const [bookId, rel] of p.bookRel) if (rel === entry.rel) return bookOf(p, bookId);
  return undefined;
}

/** 主题本身（根下一级）与待整理不是「文件夹」：改名、删除走主题那一套 */
function assertInnerFolder(p: Planner, rel: string): void {
  if (!rel.includes('/')) fail(p.ctx.lang, 'topicFolder', { name: rel });
}

/** 一页（规划开始时的 rel）现在在哪、读当前内容 */
async function readCurrent(p: Planner, originRel: string): Promise<{ rel: string; text: string } | null> {
  const rel = p.current(originRel);
  const text = await p.read(rel);
  return text === null ? null : { rel, text };
}

/**
 * 页头 topic 写的是 topicTitle 这个主题的页（不经名字解析，主题改名时找要改写的页用）。同界面 topicStats.pagesNamingTopic
 */
function pagesNamingTopic(index: WikiIndex, topicTitle: string): WikiPage[] {
  const plain = (name: string) => name.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim().toLowerCase();
  const want = plain(topicTitle);
  return [...index.byRel.values()].filter(page => page.topic && plain(page.topic) === want);
}

/** 页头归属到该主题的页面（老布局删主题时一并删） */
function topicOutputs(index: WikiIndex, topicRel: string): WikiPage[] {
  const names = buildNameIndex(index);
  return index.byType.output.filter(page => {
    if (!page.topic) return false;
    const rel = resolveName(names, page.topic, page.type, page.rel)?.rel;
    return rel === topicRel && index.byRel.get(rel)?.type === 'question';
  });
}

/**
 * 主题（或页面）换了名字之后，把指着它的 `[[旧名]]` 改成新名：反链页，是主题的另加页头 topic 写着它的。
 * 名字按规划开始时的索引解析；引用方自己也被挪了的，读写落在新位置。同界面 renameTopic.rewriteRenamedReferrers。
 * 返回改写了的页数
 */
export async function rewriteRenamedReferrers(p: Planner, oldRel: string, newRel: string, kind: WriteKind): Promise<number> {
  const index = p.ctx.index;
  const names = buildNameIndex(index);
  const old = index.byRel.get(oldRel);
  const targets = new Set([
    ...(index.backlinks.get(oldRel) ?? []),
    ...(old?.type === 'question' ? pagesNamingTopic(index, old.title).map(page => page.rel) : []),
  ]);
  let count = 0;
  for (const rel of targets) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    const current = await readCurrent(p, rel);
    if (!current) continue;
    const rewrite = (input: string) => rewriteTopicLinksInText(input, names, from.type, oldRel, newRel, rel);
    const next = rewrite(current.text);
    if (next === current.text) continue;
    await p.write(current.rel, next, kind, kind === 'app' ? { transform: rewrite, soft: true } : { soft: true });
    count += 1;
  }
  return count;
}

/** 根目录那两份不进索引的文件（待办、主题介绍）里的 [[旧名]] 跟着改（app 改写，盘上变了就跳过） */
export async function rewriteRootTopicLinks(p: Planner, oldRel: string, newRel: string): Promise<void> {
  const names = buildNameIndex(p.ctx.index);
  for (const rel of [TODO_FILE_REL, TOPIC_INTRO_REL]) {
    const text = await p.read(rel);
    if (text === null) continue;
    const rewrite = (input: string) => rewriteTopicLinksInText(input, names, 'question', oldRel, newRel);
    const next = rewrite(text);
    if (next !== text) await p.write(rel, next, 'app', { transform: rewrite, soft: true });
  }
}

// ── 资料：挪、交出去、真删 ───────────────────────────────────────────────────

/**
 * 一批书挪进 destDir 的挪动清单（同界面 bookFolders.planBookMoves）：没落盘的跳过，已经直接在 destDir 里的跳过；
 * keepWithin 给了时已经在它里面任意深度的也不动。挪出去的那几个位置先让出来（挪回原处不算撞名）。
 */
function planBookMoves(p: Planner, bookIds: readonly string[], destDir: string, keepWithin?: string | null): Array<RelMove & { bookId: string }> {
  const dir = destDir.replace(/\/+$/, '');
  const stays = (from: string) => dirOf(from) === dir || (!!keepWithin && from.startsWith(`${keepWithin}/`));
  const moving = [...new Set(bookIds)]
    .map(bookId => ({ bookId, from: p.bookRel.get(bookId) }))
    .filter((item): item is { bookId: string; from: string } => !!item.from && !stays(item.from));
  for (const { from } of moving) {
    p.taken.delete(from.toLowerCase());
    p.taken.delete(excerptRelForSource(from).toLowerCase());
  }
  return moving.map(({ bookId, from }) => ({ bookId, from, to: freeSourceRel(dir, baseName(from), p.taken) }));
}

/** 删一批替身（不存在的跳过）：删文件 + 摘掉按 rel 记的状态 */
async function removeRefs(p: Planner, rels: readonly string[]): Promise<string[]> {
  const removed: string[] = [];
  for (const rel of rels) if ((await p.delete(rel)) !== null) removed.push(rel);
  if (removed.length) p.removed(removed);
  return removed;
}

/**
 * 原文挪进 destDir（经 relocate：摘录页一起走），再把目标主题里它的替身删掉（同界面 moveBooksToFolder）。
 * alsoMove 是一起挪的页面 / 文件夹。返回实际挪成的（规划开始时的位置 → 新位置）
 */
async function moveBooksToFolder(p: Planner, bookIds: readonly string[], destDir: string, alsoMove: readonly RelMove[] = []): Promise<RelMove[]> {
  const planned = planBookMoves(p, bookIds, destDir);
  const moves = [...planned.map(({ from, to }) => ({ from, to })), ...alsoMove];
  if (moves.length === 0) return [];
  const done = await p.relocate(moves);
  const destTopic = topicOf(destDir);
  const refs = [...p.refs].filter(([rel, bookId]) => bookIds.includes(bookId) && topicOf(rel) === destTopic).map(([rel]) => rel);
  await removeRefs(p, refs);
  return done;
}

/** 把书交给还在用它的主题：删掉第一个替身，文件挪到那个位置。没有别的主题在用返回 null，否则返回新文件夹 */
async function handOver(p: Planner, bookId: string, leavingDir: string): Promise<string | null> {
  const target = refsOfBook(p, bookId).find(rel => topicOf(rel) !== leavingDir);
  if (!target) return null;
  await removeRefs(p, [target]);
  p.mkdir(dirOf(target));
  await moveBooksToFolder(p, [bookId], dirOf(target));
  return dirOf(target);
}

/**
 * 书真删：原文文件（照片集是整个相册文件夹）与旁边的摘录页、它所有的替身，库里的行在提交点之后删
 * （书的删除没法撤销，放在收尾）。同界面 bookStore.removeBook + bookFolders.removeBookFiles + bookRefs.removeAllBookRefs
 */
async function deleteBook(p: Planner, book: PlanBook): Promise<void> {
  const rel = p.bookRel.get(book.id);
  const gone: string[] = [];
  if (rel) {
    if (book.format === 'photos') p.addFinish({ op: 'rmdir', rel });
    else if (rel.toLowerCase().endsWith('.md')) await p.delete(rel);
    else p.addFinish({ op: 'deleteSource', rel });
    gone.push(rel);
    const excerpt = excerptRelForSource(rel);
    if ((await p.read(excerpt)) !== null && (await p.delete(excerpt)) !== null) gone.push(excerpt);
  }
  for (const ref of refsOfBook(p, book.id)) if ((await p.delete(ref)) !== null) gone.push(ref);
  if (gone.length) p.removed(gone);
  p.addFinish({ op: 'deleteBook', bookId: book.id });
}

// ── 文件夹 ───────────────────────────────────────────────────────────────────

/** 在 dirRel 里建一个文件夹（路径必须还空着），返回它的 rel */
export function planMakeFolder(p: Planner, dirRel: string, name: string): string {
  const lang = p.ctx.lang;
  const dir = trimSlashes(dirRel);
  const clean = name.trim();
  if (!dir) fail(lang, 'notFound', { path: dirRel });
  if (!isValidTopicTitle(clean)) fail(lang, 'titleRule');
  const rel = `${dir}/${clean}`;
  if (p.exists(rel)) fail(lang, 'pathExists', { path: rel });
  p.mkdir(rel, true);
  return rel;
}

// ── 挪 ───────────────────────────────────────────────────────────────────────

/** 把一批东西挪进 targetDir（主题或主题里的文件夹，也可以是待整理） */
export async function planMoveEntries(p: Planner, entries: readonly FileEntry[], targetDir: string): Promise<MoveOutcome[]> {
  const lang = p.ctx.lang;
  const target = trimSlashes(targetDir);
  const results = new Array<MoveOutcome>(entries.length);
  const bookPlans: Array<{ i: number; entry: FileEntry; book: PlanBook }> = [];
  const plainPlans: Array<{ i: number; entry: FileEntry; to: string }> = [];
  const seen = new Set<string>();
  for (const [i, entry] of entries.entries()) {
    if (seen.has(entry.rel)) {
      results[i] = { rel: entry.rel, status: 'unchanged', to: entry.rel };
      continue;
    }
    seen.add(entry.rel);
    try {
      if (!target || !p.exists(target)) fail(lang, 'notFound', { path: targetDir });
      if (entry.kind === 'page' && topicOf(target) === INBOX_DIR) fail(lang, 'pageToInbox');
      if (entry.kind === 'folder') {
        assertInnerFolder(p, entry.rel);
        if (target === entry.rel || target.startsWith(`${entry.rel}/`)) fail(lang, 'intoItself');
      }
      if (entry.kind === 'book') {
        const book = bookOfEntry(p, entry);
        if (!book) fail(lang, 'notFound', { path: entry.rel });
        bookPlans.push({ i, entry, book });
        continue;
      }
      if (entry.kind !== 'alias' && !p.exists(entry.rel)) fail(lang, 'notFound', { path: entry.rel });
      if (entry.kind === 'alias') {
        if (!p.refs.has(entry.rel)) fail(lang, 'notFound', { path: entry.rel });
        const book = bookOfEntry(p, entry);
        const home = book ? p.bookRel.get(book.id) : undefined;
        if (home && topicOf(home) === topicOf(target)) {
          await removeRefs(p, [entry.rel]);
          results[i] = { rel: entry.rel, status: 'alias_removed' };
          continue;
        }
      }
      if (dirOf(entry.rel) === target) {
        results[i] = { rel: entry.rel, status: 'unchanged', to: entry.rel };
        continue;
      }
      plainPlans.push({ i, entry, to: freeSourceRel(target, baseName(entry.rel), p.taken) });
    } catch (e) {
      if (!(e instanceof WriteRuleError)) throw e;
      results[i] = { rel: entry.rel, status: 'failed', reason: e.message };
    }
  }
  if (bookPlans.length > 0 || plainPlans.length > 0) {
    const alsoMove = plainPlans.map(({ entry, to }) => ({ from: entry.rel, to }));
    const done = new Map((bookPlans.length > 0
      ? await moveBooksToFolder(p, bookPlans.map(plan => plan.book.id), target, alsoMove)
      : await p.relocate(alsoMove)).map(move => [move.from, move.to]));
    for (const { i, entry, book } of bookPlans) {
      const from = book.relPath ?? entry.rel;
      const to = done.get(from);
      results[i] = to ? { rel: entry.rel, status: 'moved', to } : { rel: entry.rel, status: 'unchanged', to: entry.rel };
    }
    for (const { i, entry } of plainPlans) {
      const to = done.get(entry.rel);
      results[i] = to ? { rel: entry.rel, status: 'moved', to } : { rel: entry.rel, status: 'failed', reason: message(lang, 'notFound', { path: entry.rel }) };
    }
  }
  return results;
}

// ── 改名 ─────────────────────────────────────────────────────────────────────

/**
 * 改名。页面按 planOutputRename 的规则（同主题重名、只改大小写、保留名都拒绝），反链跟着改（记人工编辑，同界面）；
 * 文件夹在同一层改名，撞名拒绝。返回新位置与跟着改了链接的页数
 */
export async function planRenameEntry(p: Planner, entry: FileEntry, newName: string): Promise<{ rel: string; linkedPages: number }> {
  const lang = p.ctx.lang;
  const index = p.ctx.index;
  if (entry.kind === 'book' || entry.kind === 'alias') fail(lang, 'sourceRename');
  const name = newName.trim();
  if (!isValidTopicTitle(name)) fail(lang, 'titleRule');
  if (entry.kind === 'page') {
    const page = index.byRel.get(entry.rel);
    if (!page) fail(lang, 'notFound', { path: entry.rel });
    if (page.type === 'question') fail(lang, 'topicFolder', { name: topicOf(entry.rel) });
    const plan = planOutputRename({ index, tree: p.ctx.tree, rel: entry.rel, input: name, lang });
    if (plan.kind === 'same') return { rel: entry.rel, linkedPages: 0 };
    if (plan.kind === 'case') fail(lang, 'caseOnly');
    if (plan.kind === 'invalid') fail(lang, 'reservedName');
    if (plan.kind === 'taken') fail(lang, 'pageNameTaken', { title: plan.title });
    if (index.byRel.has(plan.rel)) fail(lang, 'pageNameTaken', { title: plan.title });
    const linked = new Set(index.backlinks.get(entry.rel) ?? []);
    linked.delete(entry.rel);
    // 挪文件（按 rel 记的状态、写死路径的引用跟着改），再按名字改反链
    await p.relocate([{ from: entry.rel, to: plan.rel }]);
    await rewriteRenamedReferrers(p, entry.rel, plan.rel, 'user');
    return { rel: plan.rel, linkedPages: linked.size };
  }
  assertInnerFolder(p, entry.rel);
  if (!p.exists(entry.rel)) fail(lang, 'notFound', { path: entry.rel });
  const to = `${dirOf(entry.rel)}/${name}`;
  if (to === entry.rel) return { rel: entry.rel, linkedPages: 0 };
  if (to.toLowerCase() !== entry.rel.toLowerCase() && p.exists(to)) fail(lang, 'nameTaken', { name });
  await p.relocate([{ from: entry.rel, to }]);
  return { rel: to, linkedPages: 0 };
}

// ── 删 ───────────────────────────────────────────────────────────────────────

/** 文件夹里直接的子项（口径近似左栏：摘录页跟着资料走、不单列；不认识的文件随文件夹一起删） */
function childrenOf(p: Planner, folderRel: string): FileEntry[] {
  const out: FileEntry[] = [];
  const index = p.ctx.index;
  const excerpts = new Set([...p.bookRel.values()].map(rel => excerptRelForSource(rel)));
  for (const entry of p.ctx.tree) {
    if (dirOf(entry.relPath) !== folderRel) continue;
    if (entry.isDir) {
      if (![...p.bookRel.values()].includes(entry.relPath)) out.push({ kind: 'folder', rel: entry.relPath });
      continue;
    }
    if (p.refs.has(entry.relPath)) out.push({ kind: 'alias', rel: entry.relPath, bookId: p.refs.get(entry.relPath) });
    else if (excerpts.has(entry.relPath)) continue;
    else if (index.byRel.has(entry.relPath)) out.push({ kind: 'page', rel: entry.relPath });
  }
  for (const [bookId, rel] of p.bookRel) if (dirOf(rel) === folderRel) out.push({ kind: 'book', rel, bookId });
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

/** 删一批东西。文件夹连里面一起删时，里面每一项的结果排在文件夹自己那一行前面 */
export async function planDeleteEntries(p: Planner, entries: readonly FileEntry[], withContents: boolean): Promise<DeleteOutcome[]> {
  const lang = p.ctx.lang;
  const index = p.ctx.index;
  const results: DeleteOutcome[] = [];

  const deleteOne = async (entry: FileEntry): Promise<DeleteOutcome> => {
    const base = { rel: entry.rel, kind: entry.kind };
    try {
      if (entry.kind === 'page') {
        if ((await p.delete(entry.rel)) === null) fail(lang, 'notFound', { path: entry.rel });
        p.removed([entry.rel]);
        const danglingFrom = [...new Set(index.backlinks.get(entry.rel) ?? [])].filter(from => from !== entry.rel);
        return { ...base, status: 'deleted', danglingFrom };
      }
      if (entry.kind === 'alias') {
        if ((await removeRefs(p, [entry.rel])).length === 0) fail(lang, 'notFound', { path: entry.rel });
        return { ...base, status: 'deleted' };
      }
      if (entry.kind === 'book') {
        const book = bookOfEntry(p, entry);
        if (!book) fail(lang, 'notFound', { path: entry.rel });
        const topicDir = topicOf(entry.rel);
        const home = p.bookRel.get(book.id);
        const storedHere = !!home && topicOf(home) === topicDir;
        const localRefs = refsOfBook(p, book.id).filter(rel => topicOf(rel) === topicDir);
        if (localRefs.length > 0 && !storedHere) {
          await removeRefs(p, localRefs);
          return { ...base, status: 'deleted' };
        }
        if (storedHere) {
          const movedTo = await handOver(p, book.id, topicDir);
          if (movedTo !== null) return { ...base, status: 'handed_over', movedTo };
        }
        await deleteBook(p, book);
        return { ...base, status: 'deleted' };
      }
      assertInnerFolder(p, entry.rel);
      if (!p.exists(entry.rel)) fail(lang, 'notFound', { path: entry.rel });
      const children = childrenOf(p, entry.rel);
      if (children.length > 0 && !withContents) {
        return { ...base, status: 'not_empty', contents: children.map(child => ({ name: baseName(child.rel), kind: child.kind })) };
      }
      let blocked = false;
      for (const child of children) {
        const result = await deleteOne(child);
        results.push(result);
        if (result.status === 'failed' || result.status === 'not_empty') blocked = true;
      }
      if (blocked) fail(lang, 'childFailed');
      p.addFinish({ op: 'rmdir', rel: p.current(entry.rel) });
      p.removed([entry.rel]);
      return { ...base, status: 'deleted' };
    } catch (e) {
      if (!(e instanceof WriteRuleError)) throw e;
      return { ...base, status: 'failed', reason: messageOf(e) };
    }
  };

  for (const entry of entries) results.push(await deleteOne(entry));
  return results;
}

// ── 替身 ─────────────────────────────────────────────────────────────────────

/** 在 destDir 放这几份资料的替身（资料本来就在这个主题里拒绝；同一文件夹里已有它的替身返回 exists） */
export function planAddAliases(p: Planner, bookIds: readonly string[], destDir: string): AliasOutcome[] {
  const lang = p.ctx.lang;
  const dir = trimSlashes(destDir);
  const out: AliasOutcome[] = [];
  for (const bookId of bookIds) {
    try {
      const book = bookOf(p, bookId);
      if (!book) fail(lang, 'noBook', { id: bookId });
      if (!dir || !p.exists(dir)) fail(lang, 'notFound', { path: destDir });
      const home = p.bookRel.get(book.id);
      if (home && topicOf(home) === topicOf(dir)) fail(lang, 'aliasHomeTopic');
      const existing = refsOfBook(p, book.id).find(rel => dirOf(rel) === dir);
      if (existing) {
        out.push({ target: bookId, status: 'exists', rel: existing });
        continue;
      }
      const rel = freeRefRel(dir, book.title, p.taken, lang);
      p.create(rel, bookRefContent(book), 'none');
      p.refs.set(rel, book.id);
      out.push({ target: bookId, status: 'created', rel });
    } catch (e) {
      if (!(e instanceof WriteRuleError)) throw e;
      out.push({ target: bookId, status: 'failed', reason: e.message });
    }
  }
  return out;
}

/** 删替身，资料本身不动 */
export async function planRemoveAliases(p: Planner, rels: readonly string[]): Promise<AliasOutcome[]> {
  const out: AliasOutcome[] = [];
  for (const rel of rels) {
    if (!p.refs.has(rel)) {
      out.push({ target: rel, status: 'failed', reason: message(p.ctx.lang, 'notFound', { path: rel }) });
      continue;
    }
    await removeRefs(p, [rel]);
    out.push({ target: rel, status: 'removed' });
  }
  return out;
}

// ── 主题 ─────────────────────────────────────────────────────────────────────

export interface TopicRow {
  id: string;
  name: string;
  source: string | null;
}

/**
 * 新建主题：主题文件（新布局先建文件夹）+ 主题介绍补一行（带状态）+ 旧分组表一行（已有同名行就复用）。
 * newTopicId 是新行要用的 id（调用方给，规划保持纯函数）。同界面 createTopicFile + bookService.createTopic
 */
export async function planCreateTopic(
  p: Planner,
  input: { name: string; status: QuestionStatus; intro: string; topicRows: readonly TopicRow[]; newTopicId: string; now: number },
): Promise<{ rel: string; topicId: string }> {
  const lang = p.ctx.lang;
  const title = input.name.trim();
  if (!isValidTopicTitle(title)) fail(lang, 'titleRule');
  const rel = topicRelForLayout(p.ctx.layoutV2, title);
  if (p.ctx.layoutV2 && !isFolderTopicRel(rel)) fail(lang, 'topicNameTaken', { title });
  if (p.exists(rel) || (p.ctx.layoutV2 && p.exists(title)) || p.ctx.index.byType.question.some(page => page.title.toLowerCase() === title.toLowerCase())) {
    fail(lang, 'topicNameTaken', { title });
  }
  p.mkdir(p.ctx.layoutV2 ? title : LEGACY_TOPICS_DIR);
  // 主题文件记「用户写的」（同界面：新建弹窗与 manage_topics 都是用户的意思）
  p.create(rel, topicFileContent(input.status), 'user');
  if (input.intro.trim()) {
    const text = await p.read(TOPIC_INTRO_REL);
    await p.write(TOPIC_INTRO_REL, appendIntro(text, title, input.intro, input.status), 'app', { soft: true });
  }
  const existing = input.topicRows.find(row => row.name === title);
  if (existing) return { rel, topicId: existing.id };
  p.addSql(
    [{ sql: "INSERT INTO topics (id, name, source, created_at, updated_at) VALUES (?, ?, 'user', ?, ?)", params: [input.newTopicId, title, input.now, input.now] }],
    [{ sql: 'DELETE FROM topics WHERE id = ?', params: [input.newTopicId] }],
  );
  return { rel, topicId: input.newTopicId };
}

/** 主题改名：新布局整个文件夹换名字，老布局挪主题文件；全库指向旧名的 [[…]] 跟着改，旧分组表那一行也改 */
export async function planRenameTopic(
  p: Planner,
  input: { rel: string; topicRow: TopicRow | null; newName: string; now: number },
): Promise<{ rel: string; backlinks: number }> {
  const lang = p.ctx.lang;
  const index = p.ctx.index;
  const oldRel = input.rel;
  const page = index.byRel.get(oldRel);
  if (!page || page.type !== 'question') fail(lang, 'notTopic', { rel: oldRel });
  const title = input.newName.trim();
  if (!isValidTopicTitle(title)) fail(lang, 'titleRule');
  const backlinks = (index.backlinks.get(oldRel) ?? []).filter(rel => rel !== oldRel).length;
  let newRel: string;
  if (isFolderTopicRel(oldRel)) {
    const oldDir = topicOf(oldRel);
    newRel = topicRelOf(title);
    if (newRel === oldRel) return { rel: oldRel, backlinks: 0 };
    if (!isFolderTopicRel(newRel)) fail(lang, 'topicNameTaken', { title });
    const caseOnly = oldDir.toLowerCase() === title.toLowerCase();
    if (!caseOnly && (p.exists(title) || index.byType.question.some(q => q.rel !== oldRel && q.title.toLowerCase() === title.toLowerCase()))) {
      fail(lang, 'topicNameTaken', { title });
    }
    await p.relocate([{ from: oldDir, to: title }]);
  } else {
    newRel = `${oldRel.slice(0, oldRel.lastIndexOf('/') + 1)}${title}.md`;
    if (newRel === oldRel) return { rel: oldRel, backlinks: 0 };
    if (index.byRel.has(newRel) || index.byType.question.some(q => q.rel !== oldRel && q.title === title)) fail(lang, 'topicNameTaken', { title });
    await p.relocate([{ from: oldRel, to: newRel }]);
  }
  await rewriteRenamedReferrers(p, oldRel, newRel, 'user');
  await rewriteRootTopicLinks(p, oldRel, newRel);
  const row = input.topicRow;
  if (row) {
    p.addSql(
      [{ sql: "UPDATE topics SET name = ?, source = 'user', updated_at = ? WHERE id = ?", params: [title, input.now, row.id] }],
      [{ sql: 'UPDATE topics SET name = ?, source = ? WHERE id = ?', params: [row.name, row.source, row.id] }],
    );
  }
  return { rel: newRel, backlinks };
}

/** 改主题状态：主题文件页头 status 一行 + 主题介绍里那一行的状态 */
export async function planSetTopicStatus(p: Planner, rel: string, status: QuestionStatus): Promise<void> {
  const page = p.ctx.index.byRel.get(rel);
  if (!page || page.type !== 'question') fail(p.ctx.lang, 'notTopic', { rel });
  const text = await p.read(rel);
  if (text === null) fail(p.ctx.lang, 'notFound', { path: rel });
  await p.write(rel, setQuestionStatus(text, status), authorKind(p));
  const intro = await p.read(TOPIC_INTRO_REL);
  if (intro !== null) {
    const next = setIntroStatuses(intro, [{ title: page.title, status }]);
    if (next !== intro) await p.write(TOPIC_INTRO_REL, next, 'app', { soft: true });
  }
}

/** `待整理/` 里一个不撞名的位置 */
function inboxSlot(p: Planner, name: string): string {
  return freeSourceRel(INBOX_DIR, name, p.taken);
}

/**
 * 删主题。新布局：里面存放的、别的主题还在用的资料交出去，其余资料挪到待整理（书留在库里），整个文件夹删掉；
 * 老布局：删主题文件与归属它的页面。主题介绍里那一行删掉，旧分组表那一行删掉（书退回未归类）。
 */
export async function planDeleteTopic(
  p: Planner,
  input: { rel: string; topicId: string | null },
): Promise<{ removedPages: number; booksToInbox: number; booksHandedOver: number }> {
  const lang = p.ctx.lang;
  const index = p.ctx.index;
  const topicRel = input.rel;
  const page = index.byRel.get(topicRel);
  if (!page || page.type !== 'question') fail(lang, 'notTopic', { rel: topicRel });
  let removedPages = 0;
  let booksToInbox = 0;
  let booksHandedOver = 0;
  if (isFolderTopicRel(topicRel)) {
    const dir = topicOf(topicRel);
    removedPages = [...index.byRel.values()]
      .filter(item => item.rel !== topicRel && item.rel.startsWith(`${dir}/`) && item.type !== 'question' && item.type !== 'excerpt')
      .length;
    const stored = [...p.bookRel].filter(([, rel]) => rel.startsWith(`${dir}/`)).sort((a, b) => a[1].localeCompare(b[1]));
    const toInbox: RelMove[] = [];
    for (const [bookId, rel] of stored) {
      if ((await handOver(p, bookId, dir)) !== null) booksHandedOver += 1;
      else {
        toInbox.push({ from: rel, to: inboxSlot(p, baseName(rel)) });
        booksToInbox += 1;
      }
    }
    if (toInbox.length > 0) {
      p.mkdir(INBOX_DIR);
      await p.relocate(toInbox);
    }
    p.addFinish({ op: 'rmdir', rel: dir });
    p.removed([dir]);
  } else {
    const outputs = topicOutputs(index, topicRel);
    removedPages = outputs.length;
    booksToInbox = (page.bookIds ?? []).filter(id => p.ctx.books.some(book => book.id === id)).length;
    for (const rel of [topicRel, ...outputs.map(output => output.rel)]) await p.delete(rel);
    p.removed([topicRel, ...outputs.map(output => output.rel)]);
  }
  const intro = await p.read(TOPIC_INTRO_REL);
  if (intro !== null) {
    const { text } = removeIntros(intro, [page.title]);
    if (text !== intro) await p.write(TOPIC_INTRO_REL, text, 'app', { soft: true });
  }
  if (input.topicId) p.addFinish({ op: 'deleteTopicRow', topicId: input.topicId });
  return { removedPages, booksToInbox, booksHandedOver };
}

// ── 建页面 ───────────────────────────────────────────────────────────────────

/** 建页之后把正文接在页头后面（同界面 mcpBridge fillNewPage） */
function withBody(head: string, body: string): string {
  if (!body.trim()) return head;
  return `${head.replace(/\s*$/, '\n')}\n${body.trim()}\n`;
}

/**
 * 建一张页面并写进正文（同界面 createWikiPage 那条：主题里的页面；新布局的「资料总结」落在书所在主题、开头一行书引用；
 * 老布局的资料总结照旧落 sources/ 等内容迁移转走）。最终标题按既有起名规则定（撞名带后缀）
 */
export async function planCreatePage(
  p: Planner,
  input: { kind: 'output' | 'source'; title?: string; topic?: string; dir?: string; bookId?: string; body: string; now?: Date },
): Promise<{ rel: string; title: string }> {
  const lang = p.ctx.lang;
  const index = p.ctx.index;
  const taken = [...p.knownRels(), ...p.ctx.tree.map(entry => entry.relPath)];
  const kind = authorKind(p);
  let rel: string;
  let content: string;
  if (input.kind === 'output' || p.ctx.layoutV2) {
    let topicTitle = input.topic?.trim() ?? '';
    let name = input.title?.trim() || UNTITLED_OUTPUT_NAMES[lang];
    let body = input.body;
    if (input.kind === 'source') {
      // 新布局的资料总结：落在这本书所在的主题里
      const book = input.bookId ? bookOf(p, input.bookId) : undefined;
      const home = input.bookId ? p.bookRel.get(input.bookId) : undefined;
      const topicDir = home ? topicDirOf(home, index.topicDirs) : null;
      topicTitle = topicDir ?? '';
      name = safeFileName(input.title || book?.title || '', UNTITLED_BOOK_PAGE_NAMES[lang]);
      body = `${input.bookId ? `${bookCitationRaw(input.bookId)}\n` : ''}${input.body}`;
    }
    const dir = p.ctx.layoutV2 ? (trimSlashes(input.dir ?? '') || topicTitle || INBOX_DIR) : OUTPUT_DIR;
    if (p.ctx.layoutV2 && !p.exists(dir)) {
      if (dir !== INBOX_DIR && !input.dir) fail(lang, 'notFound', { path: dir });
      p.mkdir(dir);
    }
    if (!p.ctx.layoutV2) p.mkdir(OUTPUT_DIR);
    rel = nextOutputRel(taken, name, dir);
    content = withBody(p.ctx.layoutV2 ? folderOutputFileContent(input.now) : outputFileContent(topicTitle), body);
  } else {
    const book = input.bookId ? bookOf(p, input.bookId) : undefined;
    const titles = [...index.byRel.values()].map(page => page.title).concat(treeFileTitles(p.ctx.tree));
    p.mkdir(LEGACY_SOURCE_DIR);
    rel = `${LEGACY_SOURCE_DIR}/${bookPageFileName(book?.title ?? UNTITLED_BOOK_PAGE_NAMES[lang], titles, lang)}.md`;
    content = withBody(excerptPageContent(input.bookId ?? '', input.now), input.body);
  }
  if (p.exists(rel)) fail(lang, 'createOutputFailed');
  p.create(rel, content, kind);
  return { rel, title: baseName(rel).replace(/\.md$/i, '') };
}
