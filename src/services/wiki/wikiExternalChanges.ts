/**
 * wikiExternalChanges — 文件监听报上来的一批外部改动怎么处理（主题即文件夹 · 批 3，方案第九节）
 *
 * 知识库服务的文件监听推来原始路径，界面经主进程的自写登记去掉 app 自己写盘的事件（hooks/useWikiWatcher），这里收到的都是外部改的：
 * 用户在访达里挪 / 删 / 放进来文件，或者外部 agent 直接改了页面。只在新布局（有迁移完成标记）下处理。
 *
 * 一批路径分两步：
 *   1. planExternalChanges（纯逻辑，IO 走 ports）：看每个路径现在在不在，分出新增 / 删除 / 修改，再认挪动——
 *      · 文件夹整体挪动：删掉的文件夹与新增的文件夹同名（挪到别处）或同目录（就地改名），里面已知的文件在新位置找得到；
 *        事件只报了里面的文件时，挪动的文件两头去掉共同的尾巴就是文件夹，旧的不在了、新的在就按文件夹认；
 *      · 原文：删掉的是某本书的 rel_path，新增文件的内容指纹（sha1）与 books.file_hash 相同（对不上时同名且唯一也认）；
 *      · 页面：删掉的 .md 与新增的 .md 文件名相同，或新文件内容的指纹与 wiki_page_state 里旧页的指纹相同。
 *      剩下的：新增的 pdf / epub / 音视频落在主题文件夹或 `待整理/` 里（照片集的相册文件夹里的不算）→ 自动导入；
 *      原文文件被删 → 书不删、rel_path 置空；其余 .md 变化 → 索引刷新。
 *   2. applyExternalChanges：按计划改状态（rekeyRelState / 置空位置 / 更新指纹）、刷新树与索引、通知开着的页重读、
 *      导入新原文、提示「文件不见了」。
 *
 * 主题与链接的收尾（内置助手用文件工具 / bash 管主题，做完数据要对）：
 *   · 根下新冒出一个普通文件夹（不是挪来的，不是隐藏目录、`待整理`、老布局目录、digests / assets）→ 当成新主题：
 *     没有主题页就建一个（状态取「主题介绍.md」那一行写的，没有就待研究），「主题介绍.md」缺行补一行，补 DB topics 行；
 *   · 主题文件夹整个没了（不是被挪走）→ 删「主题介绍.md」那一行、DB 行删掉（资料回未归类）、固定顺序里去掉；
 *   · 认出的挪动里**名字变了**的页（文件改名，或主题文件夹整个改名 = 主题改名）→ 别的页里指着它的 `[[旧名]]` 改成新名
 *     （renameTopic.rewriteRenamedReferrers，与 app 内改名同一套改写）；主题改名另做 renameTopic 的收尾（待办、主题介绍、
 *     DB 名；按 rel 记的状态上面已经改键）。只挪位置、名字没变的不改 `[[名字]]`；正文里写死路径的引用照 relocate 的
 *     规矩改（rewritePathRefs）。配对不确定（找不到同内容的对应文件）就没有挪动，按一删一建处理，什么都不改；
 *   · 「主题介绍.md」被改了 → 行里写的状态同步到主题页页头（topicIntroSync）。
 *   这些改写是 app 自己写盘（自写登记，监听不会再报回来），归属只推指纹，不出审查批注；改完提交一次 wiki 的 git。
 *   任何一步失败只记日志，不影响刷新树与索引。app 自己的 manage_topics / manage_files 是自写，事件被主进程丢掉，不会走到这里。
 */

import type { RelMove } from '@/services/wiki/relocate';
import { INBOX_DIR, applyRelMoves, isFolderTopicRel, pageTitleOfRel, topicDirOf, topicRelOf } from '@/services/wiki/wikiLayout';

/** wiki 根的「主题介绍.md」（同 topicIntro.TOPIC_INTRO_REL；这里不引它，计划这一步不碰写盘模块） */
// i18n-exception: 落盘的文件名
const TOPIC_INTRO_REL = '主题介绍.md';

/** 根下 app 自己用、不会是主题的文件夹（另有隐藏目录、待整理、老布局目录，见 wikiLayout.isFolderTopicRel） */
const NON_TOPIC_ROOT_DIRS = new Set(['digests', 'assets']);

// i18n-exception: wiki 里的文件名（落盘数据）
const TOPIC_NATIVE_FILE = '主题.tiptap.json';
// i18n-exception: wiki 里的文件名（落盘数据）
const TOPIC_LOGICAL_FILE = '主题.md';

/**
 * 放进文件夹不自动导入的：.md 是页面，.json 是主题原生文档这类 app 自己的文件。其余任何格式都认，
 * 和 Finder 里放进来的文件一样出现在左栏。隐藏文件在主进程监听那一层就滤掉了。
 */
const NOT_AUTO_IMPORTED_EXTENSIONS = new Set(['md', 'json', 'tmp', 'part', 'crdownload', 'download']);

/** 不是用户放进来的资料：Office 打开时的锁文件、依赖目录 */
function isScratchPath(rel: string): boolean {
  return rel.split('/').some(seg => seg.startsWith('.') || seg.startsWith('~$') || seg === 'node_modules' || seg === '__pycache__');
}

export interface ChangeStat {
  rel: string;
  kind: 'file' | 'dir' | null;
}

/** 认挪动、判导入要看的那几样书库字段 */
export interface KnownBook {
  id: string;
  title: string;
  format: string;
  /** 原文在 wiki 里的位置（照片集是相册文件夹） */
  relPath: string | null;
  fileHash: string | null;
  /** 音视频原件在 wiki 里的 rel（media_path 落在根下才有）：它不是 rel_path，但同样算「已知」，别再导一遍 */
  mediaRel?: string | null;
}

/** 这批改动发生之前 app 知道的盘面 */
export interface ExternalChangeContext {
  /** 已知的文件 rel：文件树里的 .md、索引页面、原文快照 */
  knownFiles: ReadonlySet<string>;
  /** 已知的文件夹 rel（文件树） */
  knownDirs: ReadonlySet<string>;
  /** 主题文件夹（根下一级） */
  topicDirs: ReadonlySet<string>;
  books: readonly KnownBook[];
}

export interface PlanPorts {
  /** 一批路径现在在不在（按盘上的真实名字问：主题页问 `主题.tiptap.json`） */
  stat: (rels: string[]) => Promise<ChangeStat[]>;
  /** 文件内容的 sha1（与 books.file_hash 同口径）；读不了返回 null */
  sha1: (rel: string) => Promise<string | null>;
  /** wiki_page_state 里这一页上次见到的内容指纹；没有返回 null */
  pageHash: (rel: string) => Promise<string | null>;
  /** 新文件内容的指纹（与 pageHash 同口径）；读不了返回 null */
  textHash: (rel: string) => Promise<string | null>;
  /** 一个文件夹底下的全部文件（整个文件夹从外面挪进来时只报文件夹本身） */
  listFiles: (dir: string) => Promise<string[]>;
}

export interface ExternalChangePlan {
  /** 认出的挪动（文件或文件夹，文件夹按前缀） */
  moves: RelMove[];
  /** 自动导入的原文 rel */
  imports: string[];
  /** 文件不见了的书（rel_path 要置空） */
  missingBooks: Array<{ id: string; title: string; rel: string }>;
  /** 不在了、也不是被挪走的已知路径（页面、文件夹、原文） */
  removed: string[];
  /** 还在的页面里内容被改了的（开着的编辑器要重读） */
  modifiedPages: string[];
  /** 新增的页面（不是挪来的） */
  addedPages: string[];
  /** 原文文件内容变了（比如在预览里加了批注）：指纹跟着更新，下次挪动才认得出 */
  rehash: Array<{ bookId: string; rel: string; sha1: string }>;
  /** 有没有结构性变化（增删挪、导入）：有就全量刷新树与索引，没有只增量刷改了的页 */
  structural: boolean;
  /** 挪动里名字变了的页（逐页展开，主题改名是 `旧/主题.md` → `新/主题.md`）：指着它的 `[[旧名]]` 要改 */
  renames: RelMove[];
  /** 根下新冒出来的主题文件夹（不是挪来的）：hasPage = 已经带着主题页 */
  newTopics: Array<{ dir: string; hasPage: boolean }>;
  /** 整个没了（不是被挪走）的主题文件夹 */
  removedTopics: string[];
  /** 「主题介绍.md」被改了（或新出现）：行里的状态要同步到主题页 */
  introChanged: boolean;
}

/** 根下这个名字的新文件夹能不能当主题 */
function canAdoptTopicDir(dir: string): boolean {
  return !dir.includes('/') && !NON_TOPIC_ROOT_DIRS.has(dir) && isFolderTopicRel(topicRelOf(dir));
}

/**
 * 一批挪动里名字变了的页：已知页面（.md 的逻辑 rel）逐个套挪动，标题（文件名；主题页是文件夹名）不同就算改名。
 * 只挪位置、名字没变的不算。
 */
export function renamedPages(moves: readonly RelMove[], knownRels: Iterable<string>): RelMove[] {
  if (moves.length === 0) return [];
  const out: RelMove[] = [];
  for (const rel of knownRels) {
    if (extOf(rel) !== 'md') continue;
    const to = applyRelMoves(rel, moves);
    if (to === null || to === rel || pageTitleOfRel(to) === pageTitleOfRel(rel)) continue;
    out.push({ from: rel, to });
  }
  return out;
}

// ── 纯函数 ───────────────────────────────────────────────────────────────────

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function baseOf(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

function extOf(rel: string): string {
  const name = baseOf(rel);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function under(rel: string, dir: string): boolean {
  return rel === dir || rel.startsWith(`${dir}/`);
}

/** 盘上的名字 → 逻辑 rel：主题文件夹里的 `主题.tiptap.json` 就是主题页 `X/主题.md`（同 core 列树） */
export function logicalRel(rel: string): string {
  if (baseOf(rel) !== TOPIC_NATIVE_FILE) return rel;
  const logical = `${dirOf(rel)}/${TOPIC_LOGICAL_FILE}`;
  return isFolderTopicRel(logical) ? logical : rel;
}

/** 逻辑 rel → 盘上的名字（stat 要问真文件） */
export function diskRel(rel: string): string {
  return isFolderTopicRel(rel) ? `${dirOf(rel)}/${TOPIC_NATIVE_FILE}` : rel;
}

/** 放进这里的原文该不该自动导入：主题文件夹或 `待整理/` 里、扩展名对、不在照片集的相册文件夹里 */
export function shouldAutoImport(rel: string, topicDirs: ReadonlySet<string>, books: readonly KnownBook[]): boolean {
  if (NOT_AUTO_IMPORTED_EXTENSIONS.has(extOf(rel)) || isScratchPath(rel)) return false;
  if (!topicDirOf(rel, topicDirs) && !rel.startsWith(`${INBOX_DIR}/`)) return false;
  return !books.some(book => book.format === 'photos' && book.relPath && rel.startsWith(`${book.relPath}/`));
}

/**
 * 一次文件挪动可能是哪个文件夹挪动带出来的：两头去掉共同的尾巴（按段，至少去掉文件名）剩下的前缀对，由深到浅。
 * `A/x/a.md` → `B/x/a.md` 给出 [`A/x`, `B/x`]、[`A`, `B`]。
 */
function prefixCandidates(from: string, to: string): Array<[string, string]> {
  const a = from.split('/');
  const b = to.split('/');
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  const out: Array<[string, string]> = [];
  for (let k = 1; k <= n && k < a.length && k < b.length; k++) {
    out.push([a.slice(0, a.length - k).join('/'), b.slice(0, b.length - k).join('/')]);
  }
  return out;
}

/** 去掉被别的文件夹挪动盖住的条目（同一个挪动在文件夹那一层已经表达了） */
function dedupeMoves(moves: RelMove[]): RelMove[] {
  const out: RelMove[] = [];
  for (const move of moves) {
    const covered = moves.some(other => other !== move && other.from !== move.from
      && under(move.from, other.from) && applyRelMoves(move.from, [other]) === move.to);
    if (!covered && !out.some(m => m.from === move.from)) out.push(move);
  }
  return out;
}

// ── 计划 ─────────────────────────────────────────────────────────────────────

/**
 * 一批外部改动 → 处理计划（口径见文件头）。paths 是监听报上来的 rel（盘上的真实名字）。
 */
export async function planExternalChanges(
  paths: readonly string[],
  ctx: ExternalChangeContext,
  ports: PlanPorts,
): Promise<ExternalChangePlan> {
  const rels = [...new Set(paths.map(logicalRel))];
  const stats = await ports.stat(rels.map(diskRel));
  const kindOf = new Map(rels.map((rel, i) => [rel, stats[i]?.kind ?? null]));

  const bookByRel = new Map<string, KnownBook>();
  const knownMedia = new Set<string>();
  for (const book of ctx.books) {
    if (book.relPath) bookByRel.set(book.relPath, book);
    if (book.mediaRel) knownMedia.add(book.mediaRel);
  }
  const photoDirs = new Set(ctx.books.filter(b => b.format === 'photos' && b.relPath).map(b => b.relPath!));
  const knownFileList = [...new Set([...ctx.knownFiles, ...bookByRel.keys(), ...knownMedia])].filter(rel => !photoDirs.has(rel));
  const knownDirs = new Set([...ctx.knownDirs, ...photoDirs]);
  const isKnownFile = (rel: string) => ctx.knownFiles.has(rel) || bookByRel.has(rel) || knownMedia.has(rel);
  const knownUnder = (dir: string) => knownFileList.filter(rel => rel.startsWith(`${dir}/`));

  const deletedFiles: string[] = [];
  const deletedDirs: string[] = [];
  const addedFiles: string[] = [];
  const addedDirs: string[] = [];
  const modifiedFiles: string[] = [];
  for (const rel of rels) {
    const kind = kindOf.get(rel) ?? null;
    if (kind === null) {
      if (knownDirs.has(rel) || (!isKnownFile(rel) && knownUnder(rel).length > 0)) deletedDirs.push(rel);
      else if (isKnownFile(rel)) deletedFiles.push(rel);
      // 不认识又不在了：一闪而过的临时文件，不管
    } else if (kind === 'dir') {
      if (!knownDirs.has(rel)) addedDirs.push(rel);
    } else if (isKnownFile(rel)) {
      modifiedFiles.push(rel);
    } else {
      addedFiles.push(rel);
    }
  }

  // ── 文件夹整体挪动（事件里有文件夹本身）──
  const moves: RelMove[] = [];
  const pairedAddedDirs = new Set<string>();
  for (const from of [...deletedDirs]) {
    const candidates = addedDirs.filter(to => !pairedAddedDirs.has(to)
      && !under(to, from) && !under(from, to)
      && (baseOf(to) === baseOf(from) || dirOf(to) === dirOf(from)));
    if (candidates.length === 0) continue;
    // 主题页 `主题.md` 每个主题文件夹里都有，拿它探谁是新位置会把两个主题配错：不拿它探，只剩它时比它的内容指纹
    const topicPage = topicRelOf(from);
    const known = knownUnder(from);
    const children = known.filter(rel => rel !== topicPage).slice(0, 3).map(rel => rel.slice(from.length + 1));
    let match: string | null = null;
    if (children.length === 0) {
      const sameName = candidates.filter(to => baseOf(to) === baseOf(from));
      if (sameName.length === 1) match = sameName[0];
      else if (known.includes(topicPage)) {
        const old = await ports.pageHash(topicPage).catch(() => null);
        if (old) {
          for (const to of candidates) {
            if ((await ports.textHash(topicRelOf(to)).catch(() => null)) === old) { match = to; break; }
          }
        }
      }
    } else {
      for (const to of candidates) {
        const found = await ports.stat(children.map(child => diskRel(`${to}/${child}`)));
        if (found.some(s => s.kind !== null)) { match = to; break; }
      }
    }
    if (!match) continue;
    moves.push({ from, to: match });
    pairedAddedDirs.add(match);
  }
  const movedBy = (rel: string) => moves.some(move => under(rel, move.from));
  const landedBy = (rel: string) => moves.some(move => under(rel, move.to));

  // ── 文件挪动 ──
  let pendingDeleted = deletedFiles.filter(rel => !movedBy(rel));
  let pendingAdded = addedFiles.filter(rel => !landedBy(rel));
  const sha1Cache = new Map<string, Promise<string | null>>();
  const sha1 = (rel: string) => {
    let hit = sha1Cache.get(rel);
    if (!hit) { hit = ports.sha1(rel).catch(() => null); sha1Cache.set(rel, hit); }
    return hit;
  };
  const textHashCache = new Map<string, Promise<string | null>>();
  const textHash = (rel: string) => {
    let hit = textHashCache.get(rel);
    if (!hit) { hit = ports.textHash(rel).catch(() => null); textHashCache.set(rel, hit); }
    return hit;
  };
  const fileMoves: RelMove[] = [];
  for (const from of pendingDeleted) {
    const pool = pendingAdded.filter(to => extOf(to) === extOf(from));
    if (pool.length === 0) continue;
    let match: string | null = null;
    const book = bookByRel.get(from);
    if (book) {
      if (book.fileHash) {
        for (const to of pool) if ((await sha1(to)) === book.fileHash) { match = to; break; }
      }
      // 指纹对不上（没记指纹、或挪的同时内容也改了）：同名且只有一个候选也认
      if (!match) {
        const sameName = pool.filter(to => baseOf(to) === baseOf(from));
        if (sameName.length === 1) match = sameName[0];
      }
    } else if (extOf(from) === 'md') {
      const sameName = pool.filter(to => baseOf(to) === baseOf(from));
      if (sameName.length === 1) match = sameName[0];
      else {
        const old = await ports.pageHash(from).catch(() => null);
        if (old) for (const to of sameName.length > 1 ? sameName : pool) if ((await textHash(to)) === old) { match = to; break; }
      }
    } else {
      match = pool.find(to => baseOf(to) === baseOf(from)) ?? null;
    }
    if (!match) continue;
    fileMoves.push({ from, to: match });
    pendingAdded = pendingAdded.filter(rel => rel !== match);
  }
  pendingDeleted = pendingDeleted.filter(rel => !fileMoves.some(move => move.from === rel));

  // ── 事件只报了里面的文件：两头去掉共同的尾巴，旧文件夹不在了、新文件夹是新冒出来的 → 按文件夹认（取最深的那一层）──
  const candidatesByMove = fileMoves.map(move => prefixCandidates(move.from, move.to));
  const probe = [...new Set(candidatesByMove.flat().flat())];
  if (probe.length > 0) {
    const found = await ports.stat(probe.map(diskRel));
    const kindAt = new Map(probe.map((rel, i) => [rel, found[i]?.kind ?? null]));
    for (const candidates of candidatesByMove) {
      const pick = candidates.find(([from, to]) => kindAt.get(from) === null && kindAt.get(to) === 'dir' && !knownDirs.has(to));
      if (pick && !moves.some(move => move.from === pick[0])) moves.push({ from: pick[0], to: pick[1] });
    }
  }
  const allMoves = dedupeMoves([...moves, ...fileMoves]);
  const anyMoved = (rel: string) => allMoves.some(move => under(rel, move.from));
  const anyLanded = (rel: string) => allMoves.some(move => under(rel, move.to));

  // ── 新增文件夹：整个从外面挪进来的只报文件夹本身，里面的文件得自己列 ──
  const extraAdded: string[] = [];
  for (const dir of addedDirs) {
    if (anyLanded(dir)) continue;
    const files = await ports.listFiles(dir).catch(() => [] as string[]);
    for (const file of files) {
      const rel = logicalRel(file);
      if (!isKnownFile(rel) && !rels.includes(rel)) extraAdded.push(rel);
    }
  }
  const remainingAdded = [...pendingAdded, ...extraAdded].filter(rel => !anyLanded(rel));

  // ── 根下新冒出来的文件夹（不是挪来的）→ 新主题：事件报了文件夹本身，或只报了里面的文件 ──
  const rootCandidates = new Set<string>();
  for (const dir of addedDirs) if (!dir.includes('/') && !anyLanded(dir)) rootCandidates.add(dir);
  for (const rel of remainingAdded) {
    const first = rel.split('/')[0];
    if (rel.includes('/') && !knownDirs.has(first) && !anyLanded(first)) rootCandidates.add(first);
  }
  const adoptable = [...rootCandidates].filter(dir => canAdoptTopicDir(dir) && !ctx.topicDirs.has(dir));
  const newTopics: ExternalChangePlan['newTopics'] = [];
  if (adoptable.length > 0) {
    const found = await ports.stat(adoptable.flatMap(dir => [dir, diskRel(topicRelOf(dir))]));
    adoptable.forEach((dir, i) => {
      if (found[i * 2]?.kind !== 'dir') return;
      newTopics.push({ dir, hasPage: found[i * 2 + 1]?.kind === 'file' });
    });
  }

  // 这批里新冒出来的主题文件夹（带 主题.tiptap.json 进来的，或马上要建主题页的）也算主题，里面的原文照样导入
  const topicDirs = new Set(ctx.topicDirs);
  for (const rel of remainingAdded) if (isFolderTopicRel(rel)) topicDirs.add(dirOf(rel));
  for (const topic of newTopics) topicDirs.add(topic.dir);

  // ── 删掉的（不是被挪走的）──
  const removed = [...deletedDirs.filter(rel => !anyMoved(rel)), ...pendingDeleted.filter(rel => !anyMoved(rel))];
  const missingBooks = ctx.books
    .filter(book => book.relPath && !anyMoved(book.relPath) && removed.some(rel => under(book.relPath!, rel)))
    .map(book => ({ id: book.id, title: book.title, rel: book.relPath! }));

  // ── 整个没了的主题文件夹：删掉的就是它本身，或删掉的是它里面的东西、它自己也不在了 ──
  const touchedTopics = [...ctx.topicDirs].filter(dir => !anyMoved(dir) && removed.some(rel => under(rel, dir)));
  const unsure = touchedTopics.filter(dir => !removed.includes(dir));
  const unsureKinds = unsure.length > 0 ? await ports.stat(unsure) : [];
  const removedTopics = touchedTopics.filter(dir => removed.includes(dir) || unsureKinds[unsure.indexOf(dir)]?.kind === null);

  // ── 新增：页面、自动导入 ──
  const addedPages = remainingAdded.filter(rel => extOf(rel) === 'md');
  const imports = remainingAdded.filter(rel => shouldAutoImport(rel, topicDirs, ctx.books));

  // ── 修改：页面重读、原文更新指纹 ──
  const modifiedPages = modifiedFiles.filter(rel => extOf(rel) === 'md' && !bookByRel.has(rel));
  const rehash: ExternalChangePlan['rehash'] = [];
  for (const rel of modifiedFiles) {
    const book = bookByRel.get(rel);
    if (!book || book.format === 'photos') continue;
    const next = await sha1(rel);
    if (next && next !== book.fileHash) rehash.push({ bookId: book.id, rel, sha1: next });
  }

  const structural = allMoves.length > 0 || removed.length > 0 || addedPages.length > 0
    || addedDirs.length > 0 || imports.length > 0 || newTopics.length > 0;
  const renames = renamedPages(allMoves, ctx.knownFiles);
  const introChanged = kindOf.get(TOPIC_INTRO_REL) === 'file';
  return {
    moves: allMoves, imports, missingBooks, removed, modifiedPages, addedPages, rehash, structural,
    renames, newTopics, removedTopics, introChanged,
  };
}

// ── 执行 ─────────────────────────────────────────────────────────────────────

export interface ApplyPorts {
  /** 只改状态、不动盘（relocate.rekeyRelState：原文的 rel_path / file_path 也在里面跟着换） */
  rekey: (moves: RelMove[]) => Promise<void>;
  /** 这些路径不在了：落在里面的原文 rel_path 置空（书不删） */
  clearBookLocations: (rels: string[]) => Promise<void>;
  setBookLocation: (bookId: string, rel: string, sha1: string) => Promise<void>;
  refreshTree: () => Promise<void>;
  /** 全量重建索引 */
  refreshIndex: () => Promise<void>;
  /** 只重读这一页 */
  refreshPage: (rel: string) => Promise<void>;
  /** 开着这一页的编辑器重读磁盘（手上有没落盘的改动时由编辑器挂出提示，不静默覆盖） */
  noteExternalWrite: (rel: string) => void;
  /** 原件已在 wiki 里的原文导入（不再复制） */
  importInPlace: (rel: string) => Promise<void>;
  /** 提示一次：这几本书的文件不见了 */
  notifyMissing: (titles: string[]) => void;
  /**
   * 挪动之后改正文里的引用：写死路径的（照 relocate）与名字变了的页的 `[[旧名]]`。名字按挪动之前的索引解析，
   * 所以要在刷新索引之前。返回改写了的页（落盘的 rel）
   */
  rewriteRefs: (moves: RelMove[], renames: RelMove[]) => Promise<string[]>;
  /** 主题文件夹被改了名（文件已经挪好）：待办、主题介绍那一行、DB 名跟着改 */
  finishTopicRename: (rename: RelMove) => Promise<void>;
  /** 主题文件夹整个没了：主题介绍那一行、DB 行、固定顺序里去掉 */
  finishTopicRemoval: (dir: string) => Promise<void>;
  /** 根下新冒出来的文件夹当成主题：没有主题页就建、主题介绍补一行、补 DB 行 */
  adoptTopic: (dir: string, hasPage: boolean) => Promise<void>;
  /** 「主题介绍.md」里写的状态同步到主题页页头，返回改了的主题 rel */
  syncIntroStatuses: () => Promise<string[]>;
  /** 收尾提交一次 wiki 的 git（上面几步写过盘才调） */
  commit: (message: string) => Promise<void>;
}

async function guarded(what: string, run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.warn(`[wikiExternalChanges] ${what} failed, skipped:`, e);
  }
}

/** 按计划执行。每一步失败只记警告，不拦后面的 */
export async function applyExternalChanges(plan: ExternalChangePlan, ports: ApplyPorts): Promise<void> {
  // 改键要在索引刷新之前：展开文件夹挪动、通知开着的标签靠的是挪动前的索引
  if (plan.moves.length > 0) await guarded('rekey', () => ports.rekey(plan.moves));
  if (plan.missingBooks.length > 0) {
    await guarded('clear locations', () => ports.clearBookLocations(plan.missingBooks.map(book => book.rel)));
  }
  for (const item of plan.rehash) await guarded('rehash', () => ports.setBookLocation(item.bookId, item.rel, item.sha1));

  // 主题与链接的收尾（同样在刷新索引之前：改链接要按挪动前的名字解析）
  const rewritten = new Set<string>();
  let wrote = false;
  if (plan.moves.length > 0) {
    await guarded('rewrite refs', async () => {
      for (const rel of await ports.rewriteRefs(plan.moves, plan.renames)) rewritten.add(rel);
    });
    if (rewritten.size > 0) wrote = true;
  }
  for (const rename of plan.renames) {
    if (!isFolderTopicRel(rename.from) || !isFolderTopicRel(rename.to)) continue;
    wrote = true;
    await guarded(`finish topic rename ${rename.from}`, () => ports.finishTopicRename(rename));
  }
  for (const dir of plan.removedTopics) {
    wrote = true;
    await guarded(`finish topic removal ${dir}`, () => ports.finishTopicRemoval(dir));
  }
  for (const topic of plan.newTopics) {
    wrote = true;
    await guarded(`adopt topic ${topic.dir}`, () => ports.adoptTopic(topic.dir, topic.hasPage));
  }
  if (plan.introChanged) {
    await guarded('sync intro statuses', async () => {
      const changed = await ports.syncIntroStatuses();
      for (const rel of changed) rewritten.add(rel);
      if (changed.length > 0) wrote = true;
    });
  }
  // i18n-exception: git 提交信息是数据
  if (wrote) await guarded('commit', () => ports.commit('wiki: 跟上外部改动（主题与链接）'));

  if (plan.structural) {
    await guarded('refresh tree', () => ports.refreshTree());
    await guarded('refresh index', () => ports.refreshIndex());
  } else {
    for (const rel of new Set([...plan.modifiedPages, ...rewritten])) await guarded('refresh page', () => ports.refreshPage(rel));
  }
  for (const rel of new Set([...plan.modifiedPages, ...rewritten])) ports.noteExternalWrite(rel);

  for (const rel of plan.imports) await guarded(`import ${rel}`, () => ports.importInPlace(rel));
  if (plan.missingBooks.length > 0) ports.notifyMissing(plan.missingBooks.map(book => book.title));
}
