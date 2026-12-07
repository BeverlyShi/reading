/**
 * 知识库服务里的 wiki 页面索引（架构评审任务 9a）：服务自己扫描 wiki 根、解析页面、监听文件变化，
 * 在内存里维护索引并按页增量更新，落盘的变化按实体推变更批次（page / backlinks / topic）。
 *
 * 与界面的关系：解析与装配是同一份代码（@reading/core/wikiIndex），只有原生主题文档的正文转写不同
 * （界面用编辑器那套逐字节保真，这里用 core 的轻量转写，链接与摘要算出来一样）。界面改收增量、删掉界面里
 * 的 buildWikiIndex 是任务 9b。
 *
 * 数据从哪来：
 *   - wiki 根：settings 表 wiki_root（服务启动时读一次；之后 settings.set / system.setWikiRoot 改了它就换根重建）。
 *   - 页面：盘上的文件（core/wiki 的 wikiListTree / wikiReadFile，原生主题 JSON 映射成 `主题.md`）。
 *   - 原文位置（主题页的 bookIds、topics.ofBook）：books.rel_path，每批文件变化后重查一次（导入、挪动、删除原文都会动盘）。
 *   - 指纹、编辑者、审查状态：wiki_page_state（root 用 settings 里的原样字符串，与界面写这张表时同一口径）。
 *
 * 更新只有一条队列：冷启动建索引、文件监听的一批、换根，排队一个个来，变更批次与索引状态始终一致，
 * pages.snapshot 拿到的 seq 正好对应它给出的页面。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { ChangeBus } from '../../api/client.js';
import type { Origin } from '../../api/protocol.js';
import type { Change } from '../../api/changes.js';
import type { PageMeta, SourceFile, TopicMeta } from '../../api/schema.js';
import type { SqlExecutor } from '../../db/types.js';
import { startWikiWatch, wikiCanonicalRoot, wikiListTree, wikiReadFile, type WikiWatchHandle } from '../../wiki/index.js';
import {
  applyWikiIndexUpdates,
  buildWikiIndex,
  DEFAULT_INDEX_PARSER,
  EN_MODULE_LABELS,
  emptyWikiIndex,
  indexedRels,
  isFolderTopicRel,
  isIndexableRel,
  topicDirOf,
  topicDirsOfTree,
  TOPIC_INTRO_REL,
  introEntries,
  type IndexParser,
  type WikiIndex,
  type WikiIndexUpdate,
  type WikiPage,
} from '../../wikiIndex/index.js';
import { isReviewable, pageReviewState } from '../../review/engine.js';
import { settingsRepo } from '../settings.js';
import type { DiagRecord } from './diagLog.js';

/** 冷启动 / 全量重建每解析这么多页让出一次事件循环（任务 B1：服务主线程一次同步计算不超过 50ms） */
const YIELD_EVERY = 25;
const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 页面在 wiki_page_state 里的那几列 */
interface StateRow {
  /** 上次见到的内容指纹：编辑者对账用（指纹变了又不是 app 存的那一版 = 外部 agent 改的） */
  lastSeenHash: string;
  editedByUser: boolean;
  editedByAi: boolean;
  reviewSnapshot: string | null;
}

/** 一条待写库的语句 */
type Write = [sql: string, params: unknown[]];

/** 一个文件当前的内容指纹与版本号（版本号是本实例内的观察计数，见 PageMeta.version） */
interface FileState {
  hash: string;
  version: number;
  mtimeMs: number | null;
}

export interface WikiIndexServiceOptions {
  db: SqlExecutor;
  bus: ChangeBus;
  note?: (r: DiagRecord) => void;
  /** 默认 true；测试可以关掉自己喂 applyPaths */
  watch?: boolean;
  /** 监听的防抖（毫秒），测试改短 */
  watchDebounceMs?: number;
  /**
   * 没人认领的盘上改动（监听、启动时对账认出的）记给谁（W3 · 待定 ①）：服务里给的是「助手一轮在跑算 AI，否则算用户」。
   * 不给按老口径一律算 AI
   */
  externalAuthor?: () => 'user' | 'ai';
}

/** 监听处理之前的索引留多久（对账在这段时间里来要） */
const RECENT_BEFORE_MS = 30_000;

export function contentHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sameMap(a: ReadonlyMap<string, string> | undefined, b: ReadonlyMap<string, string> | undefined): boolean {
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  for (const [k, v] of a ?? []) if (b?.get(k) !== v) return false;
  return true;
}

/** 原生主题文件 → 逻辑 rel（`x/主题.tiptap.json` → `x/主题.md`）；别的原样 */
function logicalRel(rel: string): string {
  return rel.endsWith('.tiptap.json') ? `${rel.slice(0, -'.tiptap.json'.length)}.md` : rel;
}

/** 逻辑 rel 在盘上可能的真身：主题页先看原生 JSON 再看 .md */
function diskCandidates(rel: string): string[] {
  const segs = rel.split('/');
  const native = (segs.length === 2 && segs[0] === 'questions') || isFolderTopicRel(rel);
  return native ? [`${rel.slice(0, -3)}.tiptap.json`, rel] : [rel];
}

async function statMtime(abs: string): Promise<number | null | undefined> {
  try {
    const st = await fs.stat(abs);
    return st.isFile() ? Math.floor(st.mtimeMs) : undefined;
  } catch {
    return undefined;
  }
}

/** 根下现有的一级文件夹（隐藏的不算）：监听断过又接上时给界面对账用 */
async function topLevelDirs(rootC: string): Promise<string[]> {
  const entries = await fs.readdir(rootC, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name.normalize('NFC'));
}

// ── 审查状态 ────────────────────────────────────────────────────────

/**
 * dirty = 用户在应用里写过这一页、有审查快照、且正文有待审查条目。口径是 core 的审查引擎（@reading/core/review，
 * 任务 14 从界面搬来，界面与服务同一份）：页头改动不审，块 id、空行数量不算改动。
 */
export function reviewStateOf(type: WikiPage['type'], row: Pick<StateRow, 'editedByUser' | 'reviewSnapshot'> | undefined, content: string): 'clean' | 'dirty' {
  if (!isReviewable(type)) return 'clean';
  try {
    return pageReviewState(row ? { editedByUser: row.editedByUser, reviewSnapshot: row.reviewSnapshot } : null, content);
  } catch {
    // 认不出的原生文档：不硬判，只看全文是否一致
    return row?.reviewSnapshot === content ? 'clean' : 'dirty';
  }
}

/** 写入命令把变更批次记在谁名下 */
export interface WriteMeta {
  origin: Origin;
  requestId: number | null;
  /** 这次写入的挪动（文件或文件夹前缀）：同一页的 remove + upsert 合成 move */
  moves?: ReadonlyArray<{ from: string; to: string }>;
  /** 另外要报 entry 变更的路径（文件夹、原文、替身） */
  entries?: readonly string[];
}

function movedTo(rel: string, moves: ReadonlyArray<{ from: string; to: string }>): string | null {
  let cur = rel;
  for (const { from, to } of moves) {
    if (cur === from) cur = to;
    else if (cur.startsWith(`${from}/`)) cur = `${to}${cur.slice(from.length)}`;
  }
  return cur === rel ? null : cur;
}

/** 一批变更里，被挪走的页 / 主题的 remove + 新位置的 upsert 合成一条 move */
export function foldMoves(changes: Change[], moves: ReadonlyArray<{ from: string; to: string }>): Change[] {
  if (moves.length === 0) return changes;
  const out: Change[] = [];
  const upserts = new Map<string, Change>();
  for (const c of changes) if ((c.entity === 'page' || c.entity === 'topic') && c.op === 'upsert') upserts.set(`${c.entity}\u0000${c.key}`, c);
  const folded = new Set<Change>();
  for (const c of changes) {
    if ((c.entity === 'page' || c.entity === 'topic') && c.op === 'remove') {
      const to = movedTo(c.key, moves);
      const up = to ? upserts.get(`${c.entity}\u0000${to}`) : undefined;
      if (to && up && up.op === 'upsert') {
        folded.add(up);
        out.push({ entity: c.entity, op: 'move', from: c.key, key: to, data: (up as { data: unknown }).data } as Change);
        continue;
      }
    }
    out.push(c);
  }
  return out.filter(c => !folded.has(c));
}

// ── 服务 ────────────────────────────────────────────────────────────────

export class WikiIndexService {
  private readonly db: SqlExecutor;
  private readonly bus: ChangeBus;
  private readonly note: (r: DiagRecord) => void;
  private readonly watchEnabled: boolean;
  private readonly watchDebounceMs?: number;
  private parser: IndexParser;

  /** settings 里的原样根（wiki_page_state.root 用它） */
  private root: string | null = null;
  /** realpath 过的根（读盘、监听用） */
  private rootC: string | null = null;
  private index: WikiIndex = emptyWikiIndex();
  private files = new Map<string, FileState>();
  private review = new Map<string, 'clean' | 'dirty'>();
  private rows = new Map<string, StateRow>();
  private pages = new Map<string, PageMeta>();
  private pageJson = new Map<string, string>();
  private topics = new Map<string, TopicMeta>();
  private topicJson = new Map<string, string>();
  private topicIds = new Map<string, string>();
  private introText: string | null = null;
  private watcher: WikiWatchHandle | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private unsubscribe: (() => void) | null = null;
  /** 冷启动建索引完成（不论成败）；查询先等它 */
  readonly ready: Promise<void>;
  /** 最近一次建索引的耗时（毫秒），system 诊断与性能脚本用 */
  lastBuildMs = 0;

  /** 没人认领的改动记给谁（见 WikiIndexServiceOptions.externalAuthor） */
  private readonly externalAuthor: (() => 'user' | 'ai') | undefined;

  constructor(opts: WikiIndexServiceOptions) {
    this.db = opts.db;
    this.bus = opts.bus;
    this.note = opts.note ?? (() => {});
    this.watchEnabled = opts.watch !== false;
    this.watchDebounceMs = opts.watchDebounceMs;
    this.externalAuthor = opts.externalAuthor;
    this.parser = DEFAULT_INDEX_PARSER;
    this.ready = this.enqueue(async () => {
      const repo = settingsRepo(this.db);
      if ((await repo.get('ui_language')) === 'en') this.setLanguage('en');
      const root = await repo.get('wiki_root');
      await this.switchRoot(typeof root === 'string' && root ? root : null, null);
    }).then(() => undefined, () => undefined);
    // 根换了：设置走服务落盘后由 settings 领域发 setting 变更；这里跟着换根
    this.unsubscribe = this.bus.subscribe(m => {
      if (m.type !== 'changes') return;
      for (const c of m.changes) {
        if (c.entity === 'setting' && c.key === 'ui_language') {
          const lang = c.op === 'upsert' && c.value === 'en' ? 'en' : 'zh';
          if ((this.parser.labels === EN_MODULE_LABELS) !== (lang === 'en')) {
            this.setLanguage(lang);
            void this.rebuild('界面语言变了');
          }
          continue;
        }
        if (c.entity !== 'setting' || c.key !== 'wiki_root') continue;
        const next = c.op === 'upsert' && typeof c.value === 'string' && c.value ? c.value : null;
        void this.setRoot(next);
      }
    });
  }

  private pathListeners = new Set<(rels: readonly string[]) => void>();

  /** 盘上动过的路径：文件监听报上来的外部改动 + 写入命令写的（服务自己发起的不报）。内容迁移据此盯老结构。返回退订 */
  onWatchedPaths(fn: (rels: readonly string[]) => void): () => void {
    this.pathListeners.add(fn);
    return () => this.pathListeners.delete(fn);
  }

  /** 排队执行（索引状态只在队列里改） */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** 设置界面语言：影响摘要里模块的叫法（下一次解析起生效） */
  setLanguage(lang: 'zh' | 'en'): void {
    this.parser = lang === 'en' ? { ...DEFAULT_INDEX_PARSER, labels: EN_MODULE_LABELS } : DEFAULT_INDEX_PARSER;
  }

  /** 换根（同一个根再调不做事）。resync 的 scope 由调用方定：system.setWikiRoot 发 all */
  setRoot(root: string | null, scope: 'wiki' | 'all' = 'wiki'): Promise<void> {
    return this.enqueue(async () => {
      if (root === this.root && this.rootC) return;
      await this.switchRoot(root, scope);
    });
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.watcher = null;
    this.unsubscribe?.();
    if (this.dbTimer) clearTimeout(this.dbTimer);
  }

  // ── 查询（都等冷启动建完） ──────────────────────────────────────────

  async snapshot(): Promise<{
    seq: number;
    pages: PageMeta[];
    warnings: string[];
    readFailures: string[];
    root: string | null;
    sources: SourceFile[];
  }> {
    await this.ready;
    // 队列里正在应用的一批要么已经发了批次、要么还没动索引：同步取，seq 与页面一致
    return {
      seq: this.bus.currentSeq,
      pages: [...this.pages.values()],
      warnings: [...this.index.warnings],
      readFailures: [...this.index.readFailures],
      root: this.root,
      sources: [...this.sources.values()],
    };
  }

  async page(rel: string): Promise<PageMeta | null> {
    await this.ready;
    return this.pages.get(rel) ?? null;
  }

  async allPages(): Promise<PageMeta[]> {
    await this.ready;
    return [...this.pages.values()];
  }

  async backlinksOf(rel: string): Promise<string[]> {
    await this.ready;
    return [...(this.index.backlinks.get(rel) ?? [])];
  }

  async nameIndex(): Promise<Array<{ name: string; rels: string[] }>> {
    await this.ready;
    const byName = new Map<string, string[]>();
    for (const page of this.index.byRel.values()) {
      const list = byName.get(page.title);
      if (list) list.push(page.rel);
      else byName.set(page.title, [page.rel]);
    }
    return [...byName].map(([name, rels]) => ({ name, rels: rels.sort((a, b) => a.localeCompare(b)) }));
  }

  async read(rel: string): Promise<{ rel: string; content: string; hash: string; version: number; mtimeMs: number | null } | null> {
    await this.ready;
    if (!this.root) return null;
    let content: string;
    try {
      content = await wikiReadFile(this.rootC ?? this.root, rel);
    } catch {
      return null;
    }
    const hash = contentHash(content);
    const known = this.files.get(rel);
    // 读到的比索引新（监听还没报上来）：版本号照「观察到一次变化」算，但不在这里改索引，等监听那一批
    const version = known ? (known.hash === hash ? known.version : known.version + 1) : 0;
    return { rel, content, hash, version, mtimeMs: known?.mtimeMs ?? null };
  }

  async topicList(): Promise<TopicMeta[]> {
    await this.ready;
    return [...this.topics.values()];
  }

  async topic(rel: string): Promise<TopicMeta | null> {
    await this.ready;
    return this.topics.get(rel) ?? null;
  }

  async intro(): Promise<string | null> {
    await this.ready;
    return this.introText;
  }

  /** 替身（rel → 资料）；从索引的 sourceRefs 来 */
  async aliases(): Promise<Array<{ rel: string; bookId: string }>> {
    await this.ready;
    return [...(this.index.sourceRefs ?? [])].map(([rel, bookId]) => ({ rel, bookId }));
  }

  /** 新布局主题文件夹里一个 rel 归哪个主题（主题文件的 rel）；不在任何主题里为 null */
  topicRelOfPath(rel: string): string | null {
    const dir = topicDirOf(rel, this.index.topicDirs ?? new Set());
    return dir ? `${dir}/主题.md` : null;
  }

  async topicRef(topicRel: string): Promise<{ rel: string; topicId: string | null }> {
    const meta = this.topics.get(topicRel);
    return { rel: topicRel, topicId: meta?.topicId ?? null };
  }

  async summaries(): Promise<Array<{ title: string; topics: string[] }>> {
    await this.ready;
    return this.index.byType.output.map(page => ({
      title: page.title,
      topics: page.topic ? [page.topic.trim().replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim()].filter(Boolean) : [],
    }));
  }

  get currentRoot(): string | null {
    return this.root;
  }

  // ── 更新 ────────────────────────────────────────────────────────────

  /** 文件监听报上来的一批 rel（也给测试直接调） */
  applyPaths(rels: readonly string[]): Promise<void> {
    return this.enqueue(() => this.applyPathsNow(rels));
  }

  /**
   * 立刻对一遍盘（pages.refresh）：给 rels 只重读这几页，不给就列树按修改时间整库对账。
   * 排在同一条队列里，返回时引起的变更批次已经发出。返回那之后的 seq
   */
  async refresh(rels?: readonly string[]): Promise<number> {
    await this.ready;
    await this.enqueue(() => this.applyPathsNow(rels ?? [], undefined, !rels));
    return this.bus.currentSeq;
  }

  /**
   * 服务自己写了盘（写入命令，任务 14）：这些路径立刻对账，变更批次记在发起方名下（origin + requestId，
   * 编辑器据此认出自己的保存）。挪动把同一页的 remove + upsert 合成 move；不是页面的路径（文件夹、原文、替身）发 entry 变更。
   * 服务进程里的写盘都登记了自写，自己的监听不会再报一遍。
   */
  applyWrite(rels: readonly string[], meta: WriteMeta): Promise<void> {
    if (meta.origin !== 'service') for (const fn of this.pathListeners) fn(rels);
    return this.enqueue(() => this.applyPathsNow(rels, meta));
  }

  /** 最近几批监听改动处理之前的索引（外部改动对账用，见 indexBefore） */
  private recentBefore: Array<{ at: number; paths: string[]; index: WikiIndex }> = [];

  private rememberBefore(rels: readonly string[]): void {
    const now = Date.now();
    this.recentBefore = this.recentBefore.filter(e => now - e.at < RECENT_BEFORE_MS);
    this.recentBefore.push({ at: now, paths: rels.map(logicalRel), index: this.index });
  }

  /**
   * 外部改动对账（files.reconcile）要的「改动之前」的索引：这批路径最近已经被监听处理过，就取最早那一批处理之前的；
   * 还没处理过（监听还在防抖）就是当前的。排在队列里取
   */
  indexBefore(paths: readonly string[]): Promise<WikiIndex> {
    return this.ready.then(() => this.enqueue(async () => {
      const now = Date.now();
      const wanted = paths.map(logicalRel);
      const touches = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
      const hit = this.recentBefore.find(e => now - e.at < RECENT_BEFORE_MS && e.paths.some(rel => wanted.some(w => touches(rel, w))));
      return hit?.index ?? this.index;
    }));
  }

  /** 当前索引（写入规划用；排在队列里取，拿到的是处理完前面各批之后的） */
  currentIndex(): Promise<WikiIndex> {
    return this.ready.then(() => this.enqueue(async () => this.index));
  }

  /** realpath 过的根（还没就绪为 null） */
  get canonicalRoot(): string | null {
    return this.rootC;
  }

  /** 整库重建（监听断开重连、外部要求对账）：发 resync(wiki) */
  rebuild(reason: string): Promise<void> {
    return this.enqueue(async () => {
      if (!this.root) return;
      await this.fullBuild();
      this.bus.resync('wiki', reason);
    });
  }

  private async switchRoot(root: string | null, scope: 'wiki' | 'all' | null): Promise<void> {
    this.watcher?.close();
    this.watcher = null;
    this.root = root;
    this.rootC = null;
    if (root) {
      try {
        this.rootC = await wikiCanonicalRoot(root);
      } catch (e) {
        this.note({ kind: 'wiki-index', level: 'warn', message: `wiki 根不可读：${e instanceof Error ? e.message : String(e)}` });
      }
    }
    if (this.rootC) {
      await this.fullBuild();
      this.startWatch();
    } else {
      this.resetState();
    }
    if (scope) this.bus.resync(scope, 'wiki 根变了');
  }

  private resetState(): void {
    this.index = emptyWikiIndex();
    this.files.clear();
    this.review.clear();
    this.rows.clear();
    this.pages.clear();
    this.pageJson.clear();
    this.topics.clear();
    this.topicJson.clear();
    this.sources.clear();
    this.introText = null;
    this.recentBefore = [];
  }

  private startWatch(): void {
    if (!this.watchEnabled || !this.rootC || this.closed) return;
    const rootC = this.rootC;
    const root = this.root;
    this.watcher = startWikiWatch(rootC, {
      onChange: rels => {
        if (this.rootC !== rootC) return;
        // 原始路径先发（界面的外部改动收尾要「改动之前」的索引），再排队按页更新
        this.publishFs(root, rels, false);
        // 记下这批处理之前的索引：外部改动对账（files.reconcile）按改动之前的名字认反链、改链接
        void this.enqueue(async () => {
          this.rememberBefore(rels);
          await this.applyPathsNow(rels);
        });
        for (const fn of this.pathListeners) fn(rels);
      },
      onResync: () => {
        if (this.rootC !== rootC) return;
        void topLevelDirs(rootC).then(dirs => { if (this.rootC === rootC) this.publishFs(root, dirs, true); });
        void this.rebuild('文件监听断开过，重新对账');
      },
      log: message => this.note({ kind: 'wiki-index', level: 'warn', message }),
      ...(this.watchDebounceMs !== undefined ? { debounceMs: this.watchDebounceMs } : {}),
    });
  }

  /** 文件监听的一批原始路径推给界面（契约 wikiFs 变更，见 changes.ts） */
  private publishFs(root: string | null, paths: string[], resync: boolean): void {
    if (!root || paths.length === 0) return;
    this.bus.publish('watcher', null, [{ entity: 'wikiFs', op: 'upsert', key: root, paths, resync }]);
  }

  private async loadBookLocations(): Promise<Map<string, string>> {
    const rows = await this.db
      .select<Array<{ id: string; rel_path: string }>>("SELECT id, rel_path FROM books WHERE rel_path IS NOT NULL AND rel_path != ''")
      .catch(() => [] as Array<{ id: string; rel_path: string }>);
    return new Map(rows.map(r => [r.id, r.rel_path]));
  }

  private async loadTopicIds(): Promise<void> {
    const rows = await this.db
      .select<Array<{ id: string; name: string }>>('SELECT id, name FROM topics')
      .catch(() => [] as Array<{ id: string; name: string }>);
    this.topicIds = new Map(rows.map(r => [r.name, r.id]));
  }

  private async loadRows(rels?: readonly string[]): Promise<void> {
    if (!this.root) return;
    type Raw = { rel: string; last_seen_hash: string; edited_by_user: number; edited_by_ai: number; review_snapshot: string | null };
    const toRow = (r: Raw): StateRow => ({
      lastSeenHash: r.last_seen_hash,
      editedByUser: r.edited_by_user === 1,
      editedByAi: r.edited_by_ai === 1,
      reviewSnapshot: r.review_snapshot,
    });
    const sql = 'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot FROM wiki_page_state WHERE root = ?';
    if (!rels) {
      const rows = await this.db.select<Raw[]>(sql, [this.root]).catch(() => [] as Raw[]);
      this.rows = new Map(rows.map(r => [r.rel, toRow(r)]));
      return;
    }
    for (let i = 0; i < rels.length; i += 400) {
      const part = rels.slice(i, i + 400);
      for (const rel of part) this.rows.delete(rel);
      const rows = await this.db
        .select<Raw[]>(`${sql} AND rel IN (${part.map(() => '?').join(', ')})`, [this.root, ...part])
        .catch(() => [] as Raw[]);
      for (const r of rows) this.rows.set(r.rel, toRow(r));
    }
  }

  private async loadIntro(): Promise<void> {
    try {
      this.introText = this.rootC ? await wikiReadFile(this.rootC, TOPIC_INTRO_REL) : null;
    } catch {
      this.introText = null;
    }
  }

  /** 记下一个文件读到的内容：指纹、版本号、编辑者对账（要写库的语句攒进 writes）、审查状态 */
  private observe(
    rel: string,
    text: string,
    mtimeMs: number | null,
    type: WikiPage['type'] | null,
    writes: Write[],
    files = this.files,
    review = this.review,
  ): void {
    const hash = contentHash(text);
    const prev = files.get(rel);
    files.set(rel, { hash, version: prev ? (prev.hash === hash ? prev.version : prev.version + 1) : 0, mtimeMs });
    this.attribute(rel, text, hash, writes);
    if (type) review.set(rel, reviewStateOf(type, this.rows.get(rel), text));
  }

  /**
   * 编辑者对账（任务 9b 从界面 pageAttribution.reconcile 搬来，口径不变）：
   *   · 库里没有这一页 → 盘上凭空出现的（app 自己建的页建的那一刻就落了行）；
   *   · 指纹变了 → 不是 app 存的那一版；
   *   这两种记给谁看 externalAuthor（W3 起：助手一轮在跑算 AI，否则算用户在别处改的，同界面保存，快照跟上）；没给一律 AI。
   *   · 指纹没变 → 不动；唯一例外：用户写过而还没有审查快照的存量页，此刻盘上就是用户上次保存的那一版，补成快照。
   * 只改内存里的行并攒语句，调用方一次写库。两个标位只加不减。
   */
  private attribute(rel: string, text: string, hash: string, writes: Write[]): void {
    if (!this.root) return;
    const row = this.rows.get(rel);
    const now = Date.now();
    const user = this.externalAuthor?.() === 'user';
    if (!row) {
      if (user) {
        this.rows.set(rel, { lastSeenHash: hash, editedByUser: true, editedByAi: false, reviewSnapshot: text });
        writes.push([
          'INSERT OR IGNORE INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at) VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
          [this.root, rel, hash, text, now, now],
        ]);
        return;
      }
      this.rows.set(rel, { lastSeenHash: hash, editedByUser: false, editedByAi: true, reviewSnapshot: null });
      writes.push([
        'INSERT OR IGNORE INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, updated_at) VALUES (?, ?, ?, 0, 1, ?)',
        [this.root, rel, hash, now],
      ]);
      return;
    }
    if (row.lastSeenHash === hash) {
      if (row.editedByUser && row.reviewSnapshot === null) {
        row.reviewSnapshot = text;
        writes.push([
          'UPDATE wiki_page_state SET review_snapshot = ?, reviewed_at = ?, updated_at = ? WHERE root = ? AND rel = ?',
          [text, now, now, this.root, rel],
        ]);
      }
      return;
    }
    row.lastSeenHash = hash;
    if (user) {
      // 用户自己在别处改的：同界面保存，审查快照跟到这一版（不出审查批注）
      row.editedByUser = true;
      row.reviewSnapshot = text;
      writes.push([
        'UPDATE wiki_page_state SET last_seen_hash = ?, edited_by_user = 1, review_snapshot = ?, reviewed_at = ?, updated_at = ? WHERE root = ? AND rel = ?',
        [hash, text, now, now, this.root, rel],
      ]);
      return;
    }
    row.editedByAi = true;
    writes.push([
      'UPDATE wiki_page_state SET last_seen_hash = ?, edited_by_ai = 1, updated_at = ? WHERE root = ? AND rel = ?',
      [hash, now, this.root, rel],
    ]);
  }

  /** 对账攒下的语句写库（失败只记日志：归属是锦上添花，下一次读到这页再对） */
  private async flushWrites(writes: Write[]): Promise<void> {
    for (const [sql, params] of writes) {
      try {
        await this.db.execute(sql, params);
      } catch (e) {
        this.note({ kind: 'wiki-index', level: 'warn', message: `编辑者对账写库失败：${e instanceof Error ? e.message : String(e)}` });
        return;
      }
    }
  }

  private async fullBuild(): Promise<void> {
    const rootC = this.rootC!;
    const t0 = performance.now();
    const [bookLocations] = await Promise.all([this.loadBookLocations(), this.loadTopicIds(), this.loadRows(), this.loadIntro()]);
    const texts = new Map<string, string>();
    const mtimes = new Map<string, number | null>();
    const index = await buildWikiIndex(
      {
        listTree: async () => {
          const tree = await wikiListTree(rootC);
          for (const e of tree) if (!e.isDir) mtimes.set(e.relPath, e.mtimeMs ?? null);
          return tree;
        },
        readFile: async rel => {
          const text = await wikiReadFile(rootC, rel);
          texts.set(rel, text);
          return text;
        },
      },
      { bookLocations, parser: this.parser, yieldEvery: YIELD_EVERY, yieldNow },
    );
    // 每批页面让出一次（任务 B1）：让出期间别人看到的还是上一版的 files / review，处理完整体换上
    const prevFiles = this.files;
    const files = new Map<string, FileState>();
    const review = new Map<string, 'clean' | 'dirty'>();
    const writes: Write[] = [];
    let i = 0;
    for (const [rel, text] of texts) {
      if (++i % YIELD_EVERY === 0) await yieldNow();
      const prev = prevFiles.get(rel);
      if (prev) files.set(rel, prev);
      this.observe(rel, text, mtimes.get(rel) ?? null, index.byRel.get(rel)?.type ?? null, writes, files, review);
    }
    this.files = files;
    this.review = review;
    await this.flushWrites(writes);
    this.index = index;
    // 冷启动 / 重建：不发逐页批次（调用方发 resync 或客户端本来就要拉快照），只刷新派生表
    this.derive(false);
    this.lastBuildMs = Math.round(performance.now() - t0);
    this.note({ kind: 'wiki-index-built', pages: index.byRel.size, ms: this.lastBuildMs });
  }

  /** 读一批逻辑 rel 的现状（不存在 → text null） */
  private async readRels(rels: readonly string[]): Promise<WikiIndexUpdate[]> {
    const rootC = this.rootC!;
    return Promise.all(rels.map(async (rel): Promise<WikiIndexUpdate> => {
      let mtimeMs: number | null | undefined;
      for (const cand of diskCandidates(rel)) {
        mtimeMs = await statMtime(path.join(rootC, cand));
        if (mtimeMs !== undefined) break;
      }
      if (mtimeMs === undefined) return { rel, text: null, mtimeMs: null };
      try {
        return { rel, text: await wikiReadFile(rootC, rel), mtimeMs };
      } catch {
        return { rel, text: null, mtimeMs, failed: true };
      }
    }));
  }

  private async applyPathsNow(raw: readonly string[], meta?: WriteMeta, force = false): Promise<void> {
    if (!this.rootC) return;
    const rootC = this.rootC;
    const t0 = performance.now();
    const rels = [...new Set(raw.map(r => logicalRel(r.normalize('NFC'))))];
    const introChanged = rels.includes(TOPIC_INTRO_REL);
    if (introChanged) await this.loadIntro();
    const topicDirs = this.index.topicDirs ?? new Set<string>();
    const known = new Set(indexedRels(this.index));

    // 不是 .md 的：原文、图片、模块数据这类文件不进索引（原文位置下面统一重查）；
    // 文件夹（挪进来 / 改名）或者消失了的文件夹（底下有索引过的页）要按列树对账；force = 调用方要求整库对一遍
    let reconcile = force;
    for (const rel of rels) {
      if (rel.toLowerCase().endsWith('.md')) continue;
      const st = await fs.lstat(path.join(rootC, rel)).catch(() => null);
      if (st?.isDirectory() || (!st && [...known].some(k => k.startsWith(`${rel}/`)))) reconcile = true;
    }
    const mdRels = rels.filter(rel => rel.toLowerCase().endsWith('.md') && (known.has(rel) || isIndexableRel(rel, topicDirs) || isFolderTopicRel(rel)));
    let updates: WikiIndexUpdate[] = [];
    let nextTopicDirs: ReadonlySet<string> | undefined;
    if (!reconcile) {
      updates = await this.readRels(mdRels);
      // 主题文件本身增删：整个文件夹里页面的归属都变了
      for (const u of updates) {
        if (isFolderTopicRel(u.rel) && known.has(u.rel) !== (u.text !== null || !!u.failed)) reconcile = true;
      }
    }
    if (reconcile) {
      const tree = await wikiListTree(rootC);
      nextTopicDirs = topicDirsOfTree(tree);
      const present = new Map<string, number | null>();
      for (const e of tree) if (!e.isDir && isIndexableRel(e.relPath, nextTopicDirs)) present.set(e.relPath, e.mtimeMs ?? null);
      const want = new Set<string>(mdRels);
      for (const rel of known) if (!present.has(rel)) want.add(rel);
      for (const [rel, mtime] of present) {
        if (!known.has(rel) || this.files.get(rel)?.mtimeMs !== mtime) want.add(rel);
        // 主题文件夹集合变了：这些文件夹里的页面类型与归属要按新集合重新判
        const dir = topicDirOf(rel);
        if (dir && topicDirs.has(dir) !== nextTopicDirs.has(dir)) want.add(rel);
      }
      updates = await this.readRels([...want]);
    }

    const bookLocations = await this.loadBookLocations();
    const locationsChanged = !sameMap(bookLocations, this.index.bookLocations);
    const topicIdsChanged = await this.reloadTopicIds();
    if (updates.length === 0 && !introChanged && !locationsChanged && !topicIdsChanged && !reconcile) {
      if (meta) await this.publishEntries(rels, meta, []);
      return;
    }

    if (updates.length > 0) await this.loadRows(updates.map(u => u.rel));
    for (const u of updates) {
      if (u.text === null) {
        this.files.delete(u.rel);
        this.review.delete(u.rel);
      }
    }
    const next = applyWikiIndexUpdates(this.index, updates, {
      bookLocations,
      parser: this.parser,
      ...(nextTopicDirs ? { topicDirs: nextTopicDirs } : {}),
    });
    const writes: Write[] = [];
    for (const u of updates) {
      if (u.text !== null) this.observe(u.rel, u.text, u.mtimeMs, next.byRel.get(u.rel)?.type ?? null, writes);
    }
    await this.flushWrites(writes);
    this.index = next;
    if (meta) await this.publishEntries(rels, meta, foldMoves(this.derive(true), meta.moves ?? []));
    else this.bus.publish('watcher', null, this.derive(true));
    const ms = Math.round(performance.now() - t0);
    if (ms >= 200) this.note({ kind: 'slow-command', via: 'wiki-index', name: reconcile ? 'reconcile' : 'pages', ms, ok: true, count: updates.length });
  }

  /**
   * 数据库那边动了索引依赖的表（过渡期界面经裸 SQL 写：books.rel_path、topics、wiki_page_state）：
   * 原文位置 / 主题 id 重查；页面状态行按语句参数里出现的页 rel 重读那几页。合批 50ms。
   */
  noteDbWrite(sql: string, params?: readonly unknown[]): void {
    const s = sql.trimStart().toLowerCase();
    if (s.startsWith('select') || !this.root) return;
    if (s.includes('wiki_page_state')) {
      for (const p of params ?? []) if (typeof p === 'string' && this.pages.has(p)) this.pendingDb.add(p);
    }
    if (/\b(books|topics|book_topics)\b/.test(s)) this.pendingMeta = true;
    if (this.pendingDb.size === 0 && !this.pendingMeta) return;
    if (this.dbTimer) return;
    this.dbTimer = setTimeout(() => {
      this.dbTimer = null;
      const rels = [...this.pendingDb];
      this.pendingDb.clear();
      this.pendingMeta = false;
      // rels 为空也会重查原文位置与主题 id（applyPathsNow 里），有变化才发批次
      void this.enqueue(() => this.applyPathsNow(rels));
    }, 50);
    this.dbTimer.unref?.();
  }

  /** 写入命令的批次：页面 / 主题变更之外，补上非页面路径的 entry 变更，整批记在发起方名下 */
  private async publishEntries(rels: readonly string[], meta: WriteMeta, changes: Change[]): Promise<void> {
    const rootC = this.rootC;
    const out = [...changes];
    const seen = new Set<string>();
    const moved = new Map((meta.moves ?? []).map(m => [m.to, m.from]));
    for (const raw of [...rels, ...(meta.entries ?? [])]) {
      const rel = logicalRel(raw);
      // 页面（.md）走 page 变更
      if (!rootC || seen.has(rel) || rel.toLowerCase().endsWith('.md')) continue;
      seen.add(rel);
      const st = await fs.stat(path.join(rootC, rel)).catch(() => null);
      if (st) {
        const entry = { rel, isDir: st.isDirectory(), size: st.isDirectory() ? null : st.size, mtimeMs: Math.floor(st.mtimeMs) };
        const from = moved.get(rel);
        out.push(from ? { entity: 'entry', op: 'move', from, key: rel, data: entry } : { entity: 'entry', op: 'upsert', key: rel, data: entry });
      } else if (![...moved.values()].includes(rel)) {
        out.push({ entity: 'entry', op: 'remove', key: rel });
      }
    }
    if (out.length > 0) this.bus.publish(meta.origin, meta.requestId, out);
  }

  private pendingDb = new Set<string>();
  private pendingMeta = false;
  private dbTimer: ReturnType<typeof setTimeout> | null = null;

  private async reloadTopicIds(): Promise<boolean> {
    const before = this.topicIds;
    await this.loadTopicIds();
    return !sameMap(before, this.topicIds);
  }

  /** 由索引 + 文件状态重算对外的元数据表；diff 为真时返回与上一份的差异（变更批次） */
  private derive(diff: boolean): Change[] {
    const changes: Change[] = [];
    const nextPages = new Map<string, PageMeta>();
    const nextJson = new Map<string, string>();
    for (const page of this.index.byRel.values()) {
      const file = this.files.get(page.rel);
      const row = this.rows.get(page.rel);
      const meta: PageMeta = {
        rel: page.rel,
        type: page.type,
        title: page.title,
        status: page.status,
        topic: page.topic,
        createdAt: page.createdAt,
        mtimeMs: file?.mtimeMs ?? page.mtimeMs,
        hash: file?.hash ?? '',
        version: file?.version ?? 0,
        summary: page.summary,
        bookId: page.bookId,
        bookIds: [...(page.bookIds ?? [])],
        referenceBooks: { ...(page.referenceBooks ?? {}) },
        mergedFrom: [...page.mergedFrom],
        outLinks: [...page.outLinks],
        danglingLinks: [...page.danglingLinks],
        linkNames: [...page.linkNames],
        parseWarnings: [...page.parseWarnings],
        noResearchNote: page.noResearchNote === true,
        review: this.review.get(page.rel) ?? 'clean',
        editedBy: { user: row?.editedByUser ?? false, ai: row?.editedByAi ?? false },
      };
      const json = JSON.stringify(meta);
      nextPages.set(page.rel, meta);
      nextJson.set(page.rel, json);
      if (diff && this.pageJson.get(page.rel) !== json) changes.push({ entity: 'page', op: 'upsert', key: page.rel, data: meta });
    }
    if (diff) {
      for (const rel of this.pageJson.keys()) if (!nextPages.has(rel)) changes.push({ entity: 'page', op: 'remove', key: rel });
      // 反链：前后两份里出现过的目标逐个比（data 是完整新列表）
      const targets = new Set<string>([...this.prevBacklinks.keys(), ...this.index.backlinks.keys()]);
      for (const rel of targets) {
        const before = this.prevBacklinks.get(rel) ?? [];
        const after = this.index.backlinks.get(rel) ?? [];
        if (before.length !== after.length || before.some((r, i) => r !== after[i])) {
          changes.push({ entity: 'backlinks', op: 'upsert', key: rel, data: [...after] });
        }
      }
    }
    this.prevBacklinks = new Map([...this.index.backlinks].map(([k, v]) => [k, [...v]]));
    this.pages = nextPages;
    this.pageJson = nextJson;

    const intros = this.introText ? introEntries(this.introText) : new Map();
    const nextTopics = new Map<string, TopicMeta>();
    const nextTopicJson = new Map<string, string>();
    for (const page of this.index.byType.question) {
      const meta: TopicMeta = {
        rel: page.rel,
        dir: isFolderTopicRel(page.rel) ? topicDirOf(page.rel) : null,
        name: page.title,
        topicId: this.topicIds.get(page.title) ?? null,
        status: page.status,
        intro: intros.get(page.title)?.intro ?? '',
        version: this.files.get(page.rel)?.version ?? 0,
      };
      const json = JSON.stringify(meta);
      nextTopics.set(page.rel, meta);
      nextTopicJson.set(page.rel, json);
      if (diff && this.topicJson.get(page.rel) !== json) changes.push({ entity: 'topic', op: 'upsert', key: page.rel, data: meta });
    }
    if (diff) for (const rel of this.topicJson.keys()) if (!nextTopics.has(rel)) changes.push({ entity: 'topic', op: 'remove', key: rel });
    this.topics = nextTopics;
    this.topicJson = nextTopicJson;

    // 替身 / 原文快照
    const nextSources = new Map<string, SourceFile>();
    for (const [rel, bookId] of this.index.sourceRefs ?? []) nextSources.set(rel, { rel, kind: 'ref', bookId });
    for (const [rel, bookId] of this.index.sourceSnapshots ?? []) nextSources.set(rel, { rel, kind: 'snapshot', bookId });
    if (diff) {
      for (const [rel, source] of nextSources) {
        const prev = this.sources.get(rel);
        if (!prev || prev.kind !== source.kind || prev.bookId !== source.bookId) changes.push({ entity: 'source', op: 'upsert', key: rel, data: source });
      }
      for (const rel of this.sources.keys()) if (!nextSources.has(rel)) changes.push({ entity: 'source', op: 'remove', key: rel });
    }
    this.sources = nextSources;
    return changes;
  }

  private sources = new Map<string, SourceFile>();

  private prevBacklinks = new Map<string, string[]>();
}
