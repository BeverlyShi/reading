/**
 * migrateWikiLayout — 老布局一次性整理成「主题即文件夹」（主题即文件夹 · 批 2，方案第八节）
 *
 * 用户点了「开始整理」才跑（见 useWikiLayoutMigration）。逐步：
 *   1. 备份：主库复制一份到数据目录 `backups/`；wiki 先提交一次「迁移前快照」。
 *   2. 写 / 补 `.gitignore`。
 *   3. 主题：`questions/<题>.md`（磁盘上的 .tiptap.json）→ `<题>/主题.md`；原生信封里 `materials.folders` 建成真子目录（两层），
 *      每个主题补一个 `概念与实体/`。文件夹名撞上保留名或已有的非主题文件夹 → 「<题> 2」（记警告）。
 *   4. 总结（`输出/`）、概念 / 实体（`concepts/` `entities/`）按页头 topic 搬进对应主题：概念实体进 `概念与实体/` 并写页头 type；
 *      没有主题（或主题不存在）的进 `待整理/`（概念实体进 `待整理/概念与实体/`）。搬完删掉页头的 topic 行。
 *   5. 原文：主题页头 book_ids 定主题、`materials.placements` 定子文件夹，placeBookFile 复制原件 / 生成快照、写 rel_path 与指纹；
 *      没有主题的进 `待整理/`。原件不在了的跳过并记警告（书留在库里、rel_path 为空）。已经有 rel_path 的不再落。
 *      照片集落成相册文件夹后，数据目录里的照片搬进去（movePhotos，幂等，已落盘的照片集重跑时也补搬）。
 *   6. 摘录页 `excerpts/<资料>.md` 搬到对应原文旁边，改名 `<原文名> 摘录.md`，页头写 `type: excerpt`。原文没落盘的退回
 *      它所在主题的根（没有主题就 `待整理/`）。
 *   7. 所有挪动批量改按 rel 记的状态（rekeyRelState），正文里写死路径的引用（`:::excerpt{src=…}`、`[文字](路径.md)`）跟着改。
 *   8. 清掉主题信封里的 materials、删掉空了的老目录、换新版 CLAUDE.md（或在开头插一段说明），提交一次「整理成主题文件夹」，写完成标记。
 *
 * 幂等：每一步都按盘面核对——已经挪过去的（源不在、目标在）跳过，书已有 rel_path 的跳过，快照重跑认领自己那份。
 * 任何一步抛错就停下、不写完成标记（调用方 toast 报错），已做的部分留着，下次从头核对再继续。
 * 已挪动的清单记在 journal 里（产品侧是 localStorage），中途失败后重跑时一并改状态，免得上一轮挪过去的页丢了标签、固定与地图坐标。
 *
 * IO 全走 ports（测试喂内存实现，产品侧见 useWikiLayoutMigration）；这里只放口径。
 */

import { SEED_CLAUDE, SEED_CLAUDE_EN, SEED_CLAUDE_LEGACY, SEED_CLAUDE_LEGACY_EN } from '@reading/core/wiki/seed';
import { safeFileName, type PlaceableBook, type PlaceResult } from '@/services/sources/sourceFiles';
import { dropFrontmatterKey, parsePage, setFrontmatterScalar } from './frontmatter';
import { parseNativeTopic, serializeNativeTopic } from './nativeTopic';
import type { TopicMaterials } from './topicMaterials';
import type { WikiIndex, WikiPage } from './wikiIndex';
import {
  EXCERPT_FILE_SUFFIX, excerptRelForSource, fileBaseOfRel, INBOX_DIR, KNOWLEDGE_SUBDIR, LEGACY_DIRS, LEGACY_TOPICS_DIR,
  TOPIC_FILE, isFolderTopicRel, topicRelOf,
} from './wikiLayout';
import type { WikiEntry } from './wikiService';

export interface RelMove {
  from: string;
  to: string;
}

/** 迁移要看的书：落盘所需 + 已有的位置 */
export type MigratableBook = PlaceableBook & { relPath?: string | null };

export interface WikiLayoutMigrationPorts {
  /** 主库备份，返回备份文件路径（非桌面环境 null） */
  backupDatabase: () => Promise<string | null>;
  commit: (message: string) => Promise<void>;
  ensureGitignore: () => Promise<void>;
  listTree: () => Promise<WikiEntry[]>;
  readFile: (rel: string) => Promise<string>;
  /** 落盘不提交（收尾统一提交） */
  writeFile: (rel: string, content: string) => Promise<void>;
  /** wiki_move：目标已存在必须抛错 */
  move: (from: string, to: string) => Promise<void>;
  ensureDir: (dir: string, keep?: boolean) => Promise<void>;
  /** 只删空文件夹，返回删没删 */
  removeEmptyDir: (dir: string) => Promise<boolean>;
  listBooks: () => Promise<MigratableBook[]>;
  placeBook: (book: MigratableBook, destDir: string, taken: { has: (rel: string) => boolean }) => Promise<PlaceResult>;
  /** 照片集落盘后把数据目录里的照片搬进相册文件夹（主进程 move_photo_album_into_wiki，幂等）；不给 = 不搬 */
  movePhotos?: (albumId: string) => Promise<void>;
  /** 按 rel 记的状态批量改键（rekeyRelState） */
  rekey: (moves: RelMove[]) => Promise<void>;
  /** 正文里写死路径的引用跟着改（relocate.rewritePathRefs，按迁移前的索引找引用方） */
  rewritePathRefs: (index: WikiIndex, moves: RelMove[]) => Promise<void>;
  loadJournal: () => RelMove[];
  saveJournal: (moves: RelMove[]) => void;
  markDone: () => Promise<void>;
}

export type MigrationStep = 'backup' | 'topics' | 'pages' | 'sources' | 'excerpts' | 'state' | 'finish';

export interface MigrationResult {
  moves: RelMove[];
  /** 迁移诊断（不进界面，console 里看）：改了名的文件夹 / 页面、原件缺失的书 */
  warnings: string[];
  /** 原件不在了、没落盘的书 */
  missingBooks: string[];
}

// i18n-exception: git 提交信息是数据
const SNAPSHOT_MESSAGE = 'wiki: 迁移前快照';
// i18n-exception: git 提交信息是数据
const DONE_MESSAGE = 'wiki: 整理成主题文件夹';

/** 根下不能拿来当主题文件夹名的：老目录、待整理，以及 app 自己用的根目录 */
const RESERVED_ROOT_DIRS = new Set([...LEGACY_DIRS, INBOX_DIR, 'digests', 'assets']);

/** 老布局里要搬走的页面目录 */
const LEGACY_PAGE_DIRS = ['输出', 'concepts', 'entities']; // i18n-exception: wiki 里的文件夹名（落盘数据）

/** 收尾时试着删掉（空了才删）的老目录 */
const LEGACY_CLEANUP_DIRS = [...LEGACY_DIRS];

const fold = (rel: string) => rel.toLowerCase();

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

/** 拼路径：空段跳过（`join('A', '')` 就是 `A`） */
function join(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}

/** 已占用的路径（不分大小写：macOS 默认的盘不分） */
class Taken {
  private set = new Set<string>();
  constructor(rels: Iterable<string>) {
    for (const rel of rels) this.add(rel);
  }
  has(rel: string): boolean {
    return this.set.has(fold(rel));
  }
  add(rel: string): void {
    this.set.add(fold(rel));
  }
  delete(rel: string): void {
    this.set.delete(fold(rel));
  }
  /** 给 placeBookFile 的只读视图（同样不分大小写） */
  view(): { has: (rel: string) => boolean } {
    return { has: rel => this.has(rel) };
  }
}

/** 一个不撞名的文件路径：`dir/base.ext`，撞了试 `base 2.ext` …；reserved 里的名字（不分大小写）也跳过 */
function freeFileRel(taken: Taken, dir: string, base: string, ext: string, reserved: string[] = []): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (reserved.some(r => fold(r) === fold(name))) continue;
    const rel = join(dir, `${name}${ext}`);
    if (!taken.has(rel)) return rel;
  }
}

/** materials.folders → 每个文件夹 id 对应主题文件夹里的相对路径（两层；同一层重名的第二个加「 2」） */
export function materialFolderPaths(materials: TopicMaterials | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!materials) return out;
  const byParent = new Map<string | null, typeof materials.folders>();
  for (const folder of materials.folders) {
    const list = byParent.get(folder.parentId) ?? [];
    list.push(folder);
    byParent.set(folder.parentId, list);
  }
  const visit = (parentId: string | null, prefix: string, depth: number) => {
    if (depth > 2) return;
    const used = new Set<string>([KNOWLEDGE_SUBDIR, fileBaseOfRel(TOPIC_FILE)].map(fold));
    for (const folder of byParent.get(parentId) ?? []) {
      const base = safeFileName(folder.name, folder.id);
      let name = base;
      for (let n = 2; used.has(fold(name)); n++) name = `${base} ${n}`;
      used.add(fold(name));
      const rel = join(prefix, name);
      out.set(folder.id, rel);
      visit(folder.id, rel, depth + 1);
    }
  };
  visit(null, '', 1);
  return out;
}

/** CLAUDE.md 开头插的那段说明的标题（同时是「插过了」的记号） */
// i18n-exception: 写进用户 wiki 的规范文件（给 agent 读的数据），下同
const CLAUDE_NOTICE_ZH = [
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "## 目录约定已更新（主题即文件夹）",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "本 wiki 已整理成新布局，下面正文里关于 `questions/`、`sources/`、`excerpts/`、`concepts/`、`entities/`、`输出/` 的目录约定已失效，以这里为准：",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- 每个主题是根下的一个文件夹，主题本身是文件夹里的 `主题.tiptap.json`；文件夹里的 `.md` 是这个主题的总结（归属由所在文件夹决定，页头不写 `topic`）。",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- 概念与实体放在 `<主题>/概念与实体/`，页头写 `type: concept` 或 `type: entity`。",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- 摘录页是原文旁边的 `<原文名> 摘录.md`，页头 `type: excerpt` 与 `book_id`。",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- 原文文件（PDF、EPUB、页头 `type: source` 的网页正文 / 转写稿 `.md`）是只读快照，不要修改或挪动。",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- 还没归类的放 `待整理/`。`[[名字]]` 先在本主题里找，找不到再全库找。",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
].join('\n');

// i18n-exception: 写进用户 wiki 的规范文件（给 agent 读的数据），下同
const CLAUDE_NOTICE_EN = [
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "## Folder conventions updated (each topic is a folder)",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "This wiki has been reorganized. The folder conventions below about `questions/`, `sources/`, `excerpts/`, `concepts/`, `entities/` and `输出/` no longer apply; follow these instead:",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- Each topic is a folder directly under the root; the topic itself is `主题.tiptap.json` in that folder. Every `.md` in the folder is a summary of that topic (the folder decides the topic; no `topic` in the header).",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- Concepts and entities live in `<topic>/概念与实体/` with `type: concept` or `type: entity` in the header.",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- Excerpt pages are `<source name> 摘录.md` next to the source file, with `type: excerpt` and `book_id`.",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- Source files (PDF, EPUB, and web-article / transcript `.md` files with `type: source`) are read-only snapshots — don't edit or move them.",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "- Unsorted material goes into `待整理/`. `[[name]]` is looked up in the same topic first, then across the whole wiki.",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
  // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
  "",
].join('\n');

/**
 * 迁移后的 CLAUDE.md：一字未改的老版规范整份换成新版；改过的不覆盖，在开头插一段说明（已插过不重复）。返回 null = 不用改。
 */
export function migratedClaudeMd(text: string, lang: 'zh' | 'en'): string | null {
  if (text === SEED_CLAUDE_LEGACY) return SEED_CLAUDE;
  if (text === SEED_CLAUDE_LEGACY_EN) return SEED_CLAUDE_EN;
  if (text === SEED_CLAUDE || text === SEED_CLAUDE_EN) return null;
  const heading = (notice: string) => notice.split('\n')[0];
  if (text.includes(heading(CLAUDE_NOTICE_ZH)) || text.includes(heading(CLAUDE_NOTICE_EN))) return null;
  return `${lang === 'en' ? CLAUDE_NOTICE_EN : CLAUDE_NOTICE_ZH}${text}`;
}

/** 搬家后的页头：去掉 topic；概念 / 实体写 type；摘录写 type: excerpt */
export function migratedPageText(text: string, type: WikiPage['type']): string {
  let next = dropFrontmatterKey(text, 'topic');
  if (type === 'concept' || type === 'entity' || type === 'excerpt') next = setFrontmatterScalar(next, 'type', type);
  return next;
}

/** 这个老布局还有没有东西要迁：盘上有老目录（含空的骨架目录） */
export function hasLegacyLayout(tree: ReadonlyArray<{ relPath: string; isDir: boolean }>): boolean {
  return tree.some(entry => {
    const top = entry.relPath.split('/')[0];
    return LEGACY_DIRS.includes(top);
  });
}

/**
 * 跑一趟迁移。index = 迁移前的界面索引（老布局，名字解析、反链、主题的 book_ids 都按它）；
 * onStep 报进度（界面 toast 用）。抛错 = 失败，不写完成标记。
 */
export async function migrateWikiLayout(
  ports: WikiLayoutMigrationPorts,
  input: { index: WikiIndex; uiLanguage: 'zh' | 'en'; onStep?: (step: MigrationStep) => void },
): Promise<MigrationResult> {
  const { index } = input;
  const step = (s: MigrationStep) => input.onStep?.(s);
  const warnings: string[] = [];
  const missingBooks: string[] = [];
  const moves: RelMove[] = [];
  const journal = ports.loadJournal();
  const record = (move: RelMove) => {
    moves.push(move);
    ports.saveJournal([...journal, ...moves]);
  };

  // 1–2. 备份、.gitignore
  step('backup');
  await ports.backupDatabase();
  await ports.commit(SNAPSHOT_MESSAGE);
  await ports.ensureGitignore();

  const tree = await ports.listTree();
  const taken = new Taken(tree.map(entry => entry.relPath));
  const rootDirs = new Set(tree.filter(e => e.isDir && !e.relPath.includes('/')).map(e => e.relPath));
  const exists = (rel: string) => taken.has(rel);
  /** 挪一个文件：源不在、目标在 = 上一轮挪过了，跳过 */
  const moveOnce = async (from: string, to: string) => {
    if (!exists(from) && exists(to)) return;
    await ports.move(from, to);
    taken.delete(from);
    taken.add(to);
    record({ from, to });
  };

  // 3. 主题
  step('topics');
  /** 主题标题 → 主题文件夹（含此前已迁好的） */
  const topicDirs = new Map<string, string>();
  for (const page of index.byType.question) {
    if (isFolderTopicRel(page.rel)) topicDirs.set(page.title, page.rel.split('/')[0]);
  }
  const materialsOf = new Map<string, TopicMaterials>();
  const legacyTopics = index.byType.question.filter(page => page.rel.startsWith(`${LEGACY_TOPICS_DIR}/`) && !page.rel.slice(LEGACY_TOPICS_DIR.length + 1).includes('/'));
  for (const page of legacyTopics) {
    let dir = safeFileName(page.title, page.title);
    if (dir !== page.title) warnings.push(`topic folder renamed: ${page.title} → ${dir}`);
    const clash = (name: string) => RESERVED_ROOT_DIRS.has(name) || name.startsWith('.')
      || (rootDirs.has(name) && !exists(topicRelOf(name))) || [...topicDirs.values()].some(d => fold(d) === fold(name));
    if (clash(dir)) {
      const base = dir;
      for (let n = 2; clash(dir); n++) dir = `${base} ${n}`;
      warnings.push(`topic folder renamed: ${page.title} → ${dir}`);
    }
    await moveOnce(page.rel, topicRelOf(dir));
    rootDirs.add(dir);
    topicDirs.set(page.title, dir);
  }
  // 每个主题（含此前迁好的）补齐 概念与实体/ 与资料文件夹；原文归属读主题文件页头的 book_ids——
  // 中途失败重跑时主题已经是文件夹了，索引里它的 bookIds 改由原文位置推出（还没落盘就是空的），不能指望索引
  /** 书 id → 它所在的主题文件夹（多个主题列着同一本书时取标题按 zh 排第一的，同 buildBookTopicIndex 的口径） */
  const bookTopicDirs = new Map<string, string>();
  const titles = [...topicDirs.entries()].sort(([a], [b]) => a.localeCompare(b, 'zh'));
  for (const [, dir] of titles) {
    await ports.ensureDir(join(dir, KNOWLEDGE_SUBDIR), true);
    const text = await ports.readFile(topicRelOf(dir));
    for (const bookId of parsePage(text).meta.bookIds) {
      if (!bookTopicDirs.has(bookId)) bookTopicDirs.set(bookId, dir);
    }
    const native = parseNativeTopic(text);
    if (!native?.materials) continue;
    materialsOf.set(dir, native.materials);
    for (const sub of materialFolderPaths(native.materials).values()) {
      await ports.ensureDir(join(dir, sub));
      taken.add(join(dir, sub));
    }
  }

  // 4. 总结、概念、实体
  step('pages');
  const legacyPages = [...index.byType.output, ...index.byType.concept, ...index.byType.entity]
    .filter(page => LEGACY_PAGE_DIRS.includes(page.rel.split('/')[0]));
  for (const page of legacyPages) {
    const topicDir = page.topic ? topicDirs.get(page.topic) ?? null : null;
    if (page.topic && !topicDir) warnings.push(`no such topic for ${page.rel}: ${page.topic}`);
    const knowledge = page.type === 'concept' || page.type === 'entity';
    const dir = join(topicDir ?? INBOX_DIR, knowledge ? KNOWLEDGE_SUBDIR : '');
    const base = fileBaseOfRel(page.rel);
    // 主题文件夹根下的「主题.md」是主题本身，总结不能叫这个名字
    const reserved = knowledge ? [] : [fileBaseOfRel(TOPIC_FILE)];
    const to = freeFileRel(taken, dir, base, '.md', reserved);
    if (fileBaseOfRel(to) !== base) warnings.push(`page renamed: ${page.rel} → ${to}`);
    await ports.ensureDir(dir, knowledge);
    await moveOnce(page.rel, to);
    const text = await ports.readFile(to);
    const next = migratedPageText(text, page.type);
    if (next !== text) await ports.writeFile(to, next);
  }
  // 上一轮已经挪进来、页头还没改完的（中途失败）：按 journal 补一遍
  for (const move of journal) {
    if (!exists(move.to) || !move.to.endsWith('.md') || isFolderTopicRel(move.to)) continue;
    const type = move.from.startsWith('concepts/') ? 'concept' : move.from.startsWith('entities/') ? 'entity'
      : move.from.startsWith('excerpts/') ? 'excerpt' : move.from.startsWith('输出/') ? 'output' : null; // i18n-exception: 老目录名（落盘数据）
    if (!type) continue;
    const text = await ports.readFile(move.to);
    const next = migratedPageText(text, type);
    if (next !== text) await ports.writeFile(move.to, next);
  }

  // 5. 原文
  step('sources');
  const books = await ports.listBooks();
  const placed = new Map<string, string>();
  const bookTopicDir = (bookId: string): string | null => bookTopicDirs.get(bookId) ?? null;
  for (const book of books) {
    if (book.relPath) {
      placed.set(book.id, book.relPath);
      // 上一轮落了相册文件夹、照片还没搬完（中途失败）：再搬一次
      if (book.format === 'photos') await ports.movePhotos?.(book.id);
      continue;
    }
    const topicDir = bookTopicDir(book.id);
    let dir = INBOX_DIR;
    if (topicDir) {
      const materials = materialsOf.get(topicDir);
      const folderId = materials?.placements[`book:${book.id}`] ?? null;
      const sub = folderId ? materialFolderPaths(materials).get(folderId) : undefined;
      dir = join(topicDir, sub ?? '');
    }
    const result = await ports.placeBook(book, dir, taken.view());
    if (result.status === 'missing') {
      missingBooks.push(book.id);
      warnings.push(`source file missing, skipped: ${book.id} ${book.filePath}`);
      continue;
    }
    taken.add(result.rel);
    placed.set(book.id, result.rel);
    if (book.format === 'photos') await ports.movePhotos?.(book.id);
  }

  // 6. 摘录页
  step('excerpts');
  const legacyExcerpts = index.byType.excerpt.filter(page => page.rel.startsWith('excerpts/'));
  for (const page of legacyExcerpts) {
    const location = page.bookId ? placed.get(page.bookId) : undefined;
    let to: string;
    if (location) {
      const target = excerptRelForSource(location);
      to = freeFileRel(taken, dirOf(target), fileBaseOfRel(target), '.md');
    } else {
      const base = fileBaseOfRel(page.rel);
      const name = base.endsWith(EXCERPT_FILE_SUFFIX) ? base : `${base}${EXCERPT_FILE_SUFFIX}`;
      to = freeFileRel(taken, (page.bookId ? bookTopicDir(page.bookId) : null) ?? INBOX_DIR, name, '.md');
    }
    await ports.ensureDir(dirOf(to));
    await moveOnce(page.rel, to);
    const text = await ports.readFile(to);
    const next = migratedPageText(text, 'excerpt');
    if (next !== text) await ports.writeFile(to, next);
  }

  // 7. 按 rel 记的状态、正文里的路径引用
  step('state');
  await ports.rekey([...journal, ...moves]);
  if (moves.length > 0) await ports.rewritePathRefs(index, moves);

  // 8. 收尾
  step('finish');
  for (const dir of new Set(topicDirs.values())) {
    const rel = topicRelOf(dir);
    const text = await ports.readFile(rel);
    const native = parseNativeTopic(text);
    if (native && native.materials !== undefined) {
      const { materials: _dropped, ...rest } = native;
      await ports.writeFile(rel, serializeNativeTopic(rest));
    }
  }
  for (const dir of LEGACY_CLEANUP_DIRS) {
    if (rootDirs.has(dir)) await ports.removeEmptyDir(dir);
  }
  const claude = await ports.readFile('CLAUDE.md').catch(() => null);
  if (claude !== null) {
    const next = migratedClaudeMd(claude, input.uiLanguage);
    if (next !== null) await ports.writeFile('CLAUDE.md', next);
  }
  await ports.commit(DONE_MESSAGE);
  await ports.markDone();
  ports.saveJournal([]);
  return { moves: [...journal, ...moves], warnings, missingBooks };
}
