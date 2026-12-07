/**
 * entityCache — 界面侧的实体缓存：页面、反链、主题、资料文件（替身 / 原文快照）、资料、阅读进度六张表，按「变更批次」增量维护。
 *
 * 为什么有它：以前界面订阅整份 wikiIndex / 整张 books 数组，保存一页、存一次阅读进度，
 * 二三十个组件跟着重渲。现在组件经 src/hooks/data 的窄 hook（usePage / useBacklinks / useBook / useProgress …）
 * 只订阅自己用到的那几条；缓存按批次应用变更，没变的条目保持原引用，订阅方据此判断要不要重渲。
 *
 * 批次的形状照契约（@reading/core/api 的 ChangeBatch / Change，见 docs/architecture/backend-api.md 第 4、9 节）：
 * entity ∈ page / backlinks / topic / source / book / progress，op ∈ upsert / remove / move，一批一次性应用，
 * seq 连续，跳号或换实例即整体重拉。别的实体（设置、订阅、wikiFs……）这里不管，由各自的订阅方处理。
 *
 * 数据从哪来：
 * - wiki（page / backlinks / topic / source）：知识库服务（任务 9a 建索引、9b 推给界面）。界面侧 ApiClient 单例
 *   （src/services/api）的 onChange 直接接到 applyChangeMessage；启动与收到 resync 时由 wikiIndexStore 拉
 *   pages.snapshot + topics.list 整块替换（replaceScope('wiki')）。
 *   page 的 data 是契约 PageMeta；界面自己编辑时还没落盘的草稿由 wikiIndexStore.applyDraft 经本地总线先发一批
 *   （data 是 PageMeta 的服务侧字段沿用上一版、其余按草稿重算的那一份），不等文件监听的防抖；落盘后服务的批次以盘为准盖回。
 * - 书库（book / progress）：过渡期仍由 src/stores/entityBridge.ts 在本地生成（盯着 bookStore.books 做差分，
 *   阅读进度由 bookStore.saveProgress 直接发），书库搬进服务（任务 6/16）后删掉那座桥。
 *   book 的 data 暂存界面的 Book（types/book，类型上去掉 progress），它比契约 BookMeta 多封面、目录等字段；
 *   进度不在这里，单独走 progress（Book.progress 只是书库加载那一刻的快照，不再跟着阅读更新，别读它）。
 */
import type { ChangeBatch, ChangeMessage, PageMeta, ReadingProgress, ResyncScope, SourceFile, TopicMeta } from '@reading/core/api';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';

/**
 * 缓存里的页面行：服务推来的是契约 PageMeta，它在结构上就是一份 WikiPage 再多 hash / version / review / editedBy
 * 四个服务侧字段，所以吃 WikiPage 的老派生函数照样能用。四个字段类型上标可选：测试直接灌 WikiPage 时没有它们。
 */
export type CachedPage = WikiPage & Partial<Pick<PageMeta, 'hash' | 'version' | 'review' | 'editedBy'>>;
/** 缓存里的资料行。过渡期 = Book（不含进度，进度见 progress 表）；服务就绪后换成契约 BookMeta */
export type CachedBook = Omit<Book, 'progress'>;

/** 与契约 Change 同构（entity / op / key / from），只是 book 的 data 用上面的过渡类型 */
export type LocalChange =
  | { entity: 'page'; op: 'upsert'; key: string; data: CachedPage }
  | { entity: 'page'; op: 'remove'; key: string }
  | { entity: 'page'; op: 'move'; from: string; key: string; data: CachedPage }
  | { entity: 'backlinks'; op: 'upsert'; key: string; data: string[] }
  | { entity: 'topic'; op: 'upsert'; key: string; data: TopicMeta }
  | { entity: 'topic'; op: 'remove'; key: string }
  | { entity: 'topic'; op: 'move'; from: string; key: string; data: TopicMeta }
  | { entity: 'source'; op: 'upsert'; key: string; data: SourceFile }
  | { entity: 'source'; op: 'remove'; key: string }
  | { entity: 'book'; op: 'upsert'; key: string; data: CachedBook }
  | { entity: 'book'; op: 'remove'; key: string }
  | { entity: 'progress'; op: 'upsert'; key: string; data: ReadingProgress };

export type LocalChangeBatch = Omit<ChangeBatch, 'changes'> & { changes: LocalChange[] };
export type LocalChangeMessage = LocalChangeBatch | Extract<ChangeMessage, { type: 'resync' }>;

export type Table = 'pages' | 'backlinks' | 'topics' | 'sources' | 'books' | 'progress';

export interface EntitySnapshot {
  pages: ReadonlyMap<string, CachedPage>;
  backlinks: ReadonlyMap<string, readonly string[]>;
  /** 主题（key = 主题文件 rel） */
  topics: ReadonlyMap<string, TopicMeta>;
  /** 替身与原文快照（不成页的资料文件） */
  sources: ReadonlyMap<string, SourceFile>;
  /** 插入序即书库列表序（新的在前，同 bookStore.books） */
  books: ReadonlyMap<string, CachedBook>;
  progress: ReadonlyMap<string, ReadingProgress>;
  /** books 表的数组视图，表没变就是同一个数组 */
  bookList: CachedBook[];
  /** wiki 这几张表已经由一次完整快照填好（之前是空表占位） */
  wikiReady: boolean;
  /** 书库已经加载过一次 */
  libraryReady: boolean;
}

const EMPTY_BACKLINKS: readonly string[] = Object.freeze([]);
export { EMPTY_BACKLINKS };

function emptyState(): EntitySnapshot {
  return {
    pages: new Map(),
    backlinks: new Map(),
    topics: new Map(),
    sources: new Map(),
    books: new Map(),
    progress: new Map(),
    bookList: [],
    wikiReady: false,
    libraryReady: false,
  };
}

let state: EntitySnapshot = emptyState();

/** 每张表一组监听；改了哪张表只通知那张表的订阅方（hook 里再按条目引用比较，决定是否重渲） */
const listeners: Record<Table, Set<() => void>> = {
  pages: new Set(),
  backlinks: new Set(),
  topics: new Set(),
  sources: new Set(),
  books: new Set(),
  progress: new Set(),
};

export function getEntitySnapshot(): EntitySnapshot {
  return state;
}

/** 一份资料的阅读进度，不订阅、现取（事件回调、排序、一次性恢复位置这类非渲染场合） */
export function getProgress(bookId: string): ReadingProgress | null {
  return state.progress.get(bookId) ?? null;
}

export function subscribeTables(tables: readonly Table[], fn: () => void): () => void {
  for (const t of tables) listeners[t].add(fn);
  return () => { for (const t of tables) listeners[t].delete(fn); };
}

/** 每个来源实例最后一次应用的 seq，用来发现跳号（本地过渡总线与 ApiClient 单例各是一个实例） */
const lastSeqOf = new Map<string, number>();
type ResyncHandler = (scope: ResyncScope, reason: string) => void;
const resyncHandlers = new Set<ResyncHandler>();

/**
 * 跳号 / 换实例 / 服务发 resync 时谁来整体重拉：各范围的数据源各登记一个（wiki 由 wikiIndexStore 拉快照，
 * 书库由 entityBridge 从 store 现有数据重新灌）。scope = all 时都会被调到，各自按 scope 判断管不管。
 */
export function onResync(handler: ResyncHandler): () => void {
  resyncHandlers.add(handler);
  return () => { resyncHandlers.delete(handler); };
}

function resync(scope: ResyncScope, reason: string): void {
  for (const handler of [...resyncHandlers]) handler(scope, reason);
}

function applyChanges(changes: readonly LocalChange[]): Set<Table> {
  const touched = new Set<Table>();
  let pages: Map<string, CachedPage> | null = null;
  let backlinks: Map<string, readonly string[]> | null = null;
  let topics: Map<string, TopicMeta> | null = null;
  let sources: Map<string, SourceFile> | null = null;
  let books: Map<string, CachedBook> | null = null;
  let progress: Map<string, ReadingProgress> | null = null;
  for (const c of changes) {
    switch (c.entity) {
      case 'page': {
        pages ??= new Map(state.pages);
        if (c.op === 'remove') pages.delete(c.key);
        else {
          if (c.op === 'move') pages.delete(c.from);
          pages.set(c.key, c.data);
        }
        touched.add('pages');
        break;
      }
      case 'backlinks': {
        backlinks ??= new Map(state.backlinks);
        if (c.data.length === 0) backlinks.delete(c.key);
        else backlinks.set(c.key, c.data);
        touched.add('backlinks');
        break;
      }
      case 'topic': {
        topics ??= new Map(state.topics);
        if (c.op === 'remove') topics.delete(c.key);
        else {
          if (c.op === 'move') topics.delete(c.from);
          topics.set(c.key, c.data);
        }
        touched.add('topics');
        break;
      }
      case 'source': {
        sources ??= new Map(state.sources);
        if (c.op === 'remove') sources.delete(c.key);
        else sources.set(c.key, c.data);
        touched.add('sources');
        break;
      }
      case 'book': {
        books ??= new Map(state.books);
        if (c.op === 'remove') books.delete(c.key);
        else books.set(c.key, c.data);
        touched.add('books');
        break;
      }
      case 'progress': {
        if (sameProgress((progress ?? state.progress).get(c.key), c.data)) break;
        progress ??= new Map(state.progress);
        progress.set(c.key, c.data);
        touched.add('progress');
        break;
      }
    }
  }
  if (touched.size === 0) return touched;
  state = {
    ...state,
    ...(pages ? { pages } : {}),
    ...(backlinks ? { backlinks } : {}),
    ...(topics ? { topics } : {}),
    ...(sources ? { sources } : {}),
    ...(books ? { books, bookList: [...books.values()] } : {}),
    ...(progress ? { progress } : {}),
  };
  return touched;
}

function notify(touched: Iterable<Table>): void {
  const fns = new Set<() => void>();
  for (const t of touched) for (const fn of listeners[t]) fns.add(fn);
  for (const fn of fns) fn();
}

/**
 * 应用一条变更消息（批次或 resync）。服务就绪后 ApiClient.onChange 直接接这里。
 * 同一实例 seq 跳号：丢掉这一批，交 resync 处理方整体重拉。服务重启换了实例，新实例会先发 resync。
 * 不认识的实体（设置、订阅、任务……）原样忽略，由各自的订阅方处理。
 */
export function applyChangeMessage(msg: LocalChangeMessage): void {
  const last = lastSeqOf.get(msg.instance);
  const expected = (last ?? 0) + 1;
  // 新实例的第一条从它当时的 seq 接上；已知实例跳号才算丢批次
  const gap = last !== undefined && msg.seq !== expected;
  lastSeqOf.set(msg.instance, msg.seq);
  if (msg.type === 'resync') { resync(msg.scope, msg.reason); return; }
  if (gap) { resync('all', `seq gap: expected ${expected}, got ${msg.seq}`); return; }
  notify(applyChanges(msg.changes));
}

/**
 * 整块替换某个范围（resync 的落地）：wiki = pages + backlinks + topics + sources，library = books（进度不随书库重拉丢掉，
 * 由 progress 变更单独维护）。条目引用的沿用由调用方负责（wiki 快照见 wikiIndexStore 的 shareSnapshot）：
 * 给的表与现有的是同一个对象就不换、不通知。
 */
export function replaceScope(scope: 'wiki' | 'library', data: {
  pages?: ReadonlyMap<string, CachedPage>;
  backlinks?: ReadonlyMap<string, readonly string[]>;
  topics?: ReadonlyMap<string, TopicMeta>;
  sources?: ReadonlyMap<string, SourceFile>;
  books?: readonly CachedBook[];
  /** 书库是否已经加载过一次（libraryReady） */
  libraryReady?: boolean;
  progress?: Iterable<ReadingProgress>;
}): void {
  const touched = new Set<Table>();
  if (scope === 'wiki') {
    if (data.pages && data.pages !== state.pages) { state = { ...state, pages: data.pages }; touched.add('pages'); }
    if (data.backlinks && data.backlinks !== state.backlinks) { state = { ...state, backlinks: data.backlinks }; touched.add('backlinks'); }
    if (data.topics && data.topics !== state.topics) { state = { ...state, topics: data.topics }; touched.add('topics'); }
    if (data.sources && data.sources !== state.sources) { state = { ...state, sources: data.sources }; touched.add('sources'); }
    if (!state.wikiReady) { state = { ...state, wikiReady: true }; touched.add('pages'); }
  } else {
    const ready = data.libraryReady ?? state.libraryReady;
    if (data.books) {
      // 整份重读回来的多半和现在一模一样（书库按条目沿用旧对象）：顺序与条目引用都没变就不换表
      const same = data.books.length === state.bookList.length && data.books.every((b, i) => state.bookList[i] === b);
      if (!same) {
        const books = new Map(data.books.map(b => [b.id, b] as const));
        state = { ...state, books, bookList: [...books.values()] };
        touched.add('books');
      }
    }
    if (ready !== state.libraryReady) { state = { ...state, libraryReady: ready }; touched.add('books'); }
    if (data.progress) {
      let progress: Map<string, ReadingProgress> | null = null;
      for (const p of data.progress) {
        if (sameProgress(state.progress.get(p.bookId), p)) continue;
        progress ??= new Map(state.progress);
        progress.set(p.bookId, p);
      }
      if (progress) { state = { ...state, progress }; touched.add('progress'); }
    }
  }
  notify(touched);
}

function sameProgress(a: ReadingProgress | undefined, b: ReadingProgress): boolean {
  return !!a && a.progressPercent === b.progressPercent && a.currentChapter === b.currentChapter
    && a.lastReadAt === b.lastReadAt && a.position === b.position;
}

/** wiki 根换了 / 清空：wiki 几张表回到未就绪的空表 */
export function resetWikiTables(): void {
  if (!state.wikiReady && state.pages.size === 0 && state.backlinks.size === 0 && state.topics.size === 0 && state.sources.size === 0) return;
  state = { ...state, pages: new Map(), backlinks: new Map(), topics: new Map(), sources: new Map(), wikiReady: false };
  notify(['pages', 'backlinks', 'topics', 'sources']);
}

/** 仅测试用：回到空缓存 */
export function __resetEntityCache(): void {
  state = emptyState();
  lastSeqOf.clear();
  notify(['pages', 'backlinks', 'topics', 'sources', 'books', 'progress']);
}
