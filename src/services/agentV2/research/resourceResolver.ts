/**
 * research/resourceResolver.ts — 范围 ref → 可检索资源（BEV-363）
 *
 * 探测环冻结的 resolvedScope 只有 ref 与 label，研究环要知道的是「这些 ref 背后
 * 到底有没有能搜的东西」。索引态必须在规划前查清：让 Planner 在一本还没向量化的书上
 * 排三轮检索，烧掉的预算换不回一条证据。
 *
 * ref 一律经 protocol/refs.ts 解析，禁止裸切字符串。
 */

import { getBookIndexStates, type BookIndexState } from '../../bookAnalysisService';
import { isTauri } from '../../env';
// 只借类型：`import type` 会被完全擦除，不会把 bookService 连同 pdfjs 静态拖进来
// （真正取值仍走下面的 await import）。书目投影的定义只该有一份。
import type { BookDigest } from '../../bookService';
import {
  bookRef,
  chapterRef,
  parseRef,
  type ProbeContextFocus,
  type ResourceDescriptor,
  type ScopeTarget,
} from '../protocol';

/** 结构化最小依赖：测试传内存桩，生产走真实 service */
export interface ResourceResolverDeps {
  /** 按 id 精确查。全量拉书库会连 base64 封面一起搬进内存 */
  loadBooks: (ids: string[]) => Promise<BookDigest[]>;
  loadTopicBooks: (topicId: string) => Promise<BookDigest[]>;
  /** 批量查索引态：逐本一次往返，主题展开出十几本书就是十几次 */
  indexStates: (bookIds: string[]) => Promise<Map<string, BookIndexState>>;
}

/** 全库清单的最小依赖（同上，测试传桩） */
export interface LibraryResolverDeps {
  /** 整个书架，按最近阅读排序前的原始列表 */
  loadLibrary: () => Promise<LibraryBook[]>;
  indexStates: (bookIds: string[]) => Promise<Map<string, BookIndexState>>;
}

/** 全库清单要的书目投影：书名/作者进 prompt 清单，lastReadAt 决定「最近读的排前面」 */
export interface LibraryBook {
  id: string;
  title: string;
  author?: string;
  lastReadAt?: number;
}

/** 全库清单条目：ResourceDescriptor + 作者（prompt 的书架清单要展示作者） */
export interface LibraryResource extends ResourceDescriptor {
  author?: string;
}

export interface LibraryListing {
  /** 可检索（索引态 available）的书，按最近阅读倒序 */
  resources: LibraryResource[];
  /** 因 limit 截断而没有进清单的书数——prompt 尾注如实说明「还有 M 本未列出」 */
  omitted: number;
}

/**
 * 动态 import 而非顶层引入：bookService 静态依赖 parsers/pdf → pdfjs-dist，
 * 后者在 jsdom 下取不到 DOMMatrix 会直接把整个测试文件炸掉。同 webSearchService
 * 惰性引 rerankService 的做法。
 */
async function loadBooksFromLibrary(ids: string[]): Promise<BookDigest[]> {
  const { getBookDigests } = await import('../../bookService');
  return getBookDigests(ids);
}

async function loadTopicBooksFromLibrary(topicId: string): Promise<BookDigest[]> {
  const { getTopicBookDigests } = await import('../../bookService');
  return getTopicBookDigests(topicId);
}

async function loadWholeLibrary(): Promise<LibraryBook[]> {
  // 先看环境再 import：全库清单每轮必查，而 bookService 静态依赖 pdfjs——非 Tauri 环境
  // （单测 / 浏览器预览）下 getAllBooks 本就返回空，没必要为了拿到空数组把 pdfjs 拖进来
  if (!isTauri()) return [];
  const { getAllBooks } = await import('../../bookService');
  return (await getAllBooks()).map(book => ({
    id: book.id,
    title: book.title,
    ...(book.author ? { author: book.author } : {}),
    ...(book.progress?.lastReadAt ? { lastReadAt: book.progress.lastReadAt } : {}),
  }));
}

/**
 * indexing / none 都归 unindexed：对研究环而言二者行为一致（现在搜不到），
 * 区别只在于「等等就好」还是「从没建过」，那是 UI 文案的事。
 * no_key 归 unavailable：缺 key 时索引根本建不起来，不是等待问题。
 */
const AVAILABILITY: Record<BookIndexState, ResourceDescriptor['availability']> = {
  ready: 'available',
  indexing: 'unindexed',
  none: 'unindexed',
  no_key: 'unavailable',
};

export interface ResolveResourcesInput {
  targets: ScopeTarget[];
  /**
   * 发送时冻结的焦点。selection / prior_turn 这类范围指向的是对话材料而非可检索资源，
   * 但它们总是发生在某本书里——需要回落到「这段话出自哪本书」，才不会把「选中这段话追问」
   * 变成一次零资源的研究。优先用选区自带的来源书（选区发生时的确凿事实，不随全局状态漂移），
   * 其次才是单书入口冻结的 currentBook；主题工作台入口下 currentBook 缺席且无选区时，
   * 不再兜底出一本书——没有真信号就不造假信号。
   */
  focus?: ProbeContextFocus;
}

export async function resolveResources(
  input: ResolveResourcesInput,
  deps: Partial<ResourceResolverDeps> = {},
): Promise<ResourceDescriptor[]> {
  const loadBooks = deps.loadBooks ?? loadBooksFromLibrary;
  const loadTopicBooks = deps.loadTopicBooks ?? loadTopicBooksFromLibrary;
  const indexStates = deps.indexStates ?? getBookIndexStates;

  // 先把 ref 摊平成「书 / 章节 / 主题」三类意图，再一次性查书目
  const bookLabels = new Map<string, string>();
  const chapters: Array<{ bookId: string; href: string; label: string }> = [];
  const topics: Array<{ topicId: string; label: string }> = [];
  let needsFocusFallback = false;

  for (const target of input.targets) {
    const parsed = parseRef(target.ref);
    if (!parsed) continue;
    if (parsed.kind === 'book') {
      bookLabels.set(parsed.id, target.label);
    } else if (parsed.kind === 'chapter' && parsed.extra) {
      chapters.push({ bookId: parsed.id, href: parsed.extra, label: target.label });
      if (!bookLabels.has(parsed.id)) bookLabels.set(parsed.id, target.label);
    } else if (parsed.kind === 'topic') {
      topics.push({ topicId: parsed.id, label: target.label });
    } else {
      needsFocusFallback = true;
    }
  }

  if (needsFocusFallback) {
    const fallbackBook = input.focus?.selection?.sourceBook ?? input.focus?.currentBook;
    const parsed = fallbackBook ? parseRef(fallbackBook.ref) : null;
    if (parsed?.kind === 'book' && !bookLabels.has(parsed.id)) {
      bookLabels.set(parsed.id, fallbackBook!.label);
    }
  }

  if (bookLabels.size === 0 && chapters.length === 0 && topics.length === 0) return [];

  const titles = new Map<string, string>();
  // 主题成员书走 books.topic_id（已有列），不必新建关系表
  for (const members of await Promise.all(topics.map(t => loadTopicBooks(t.topicId)))) {
    for (const book of members) {
      titles.set(book.id, book.title);
      if (!bookLabels.has(book.id)) bookLabels.set(book.id, book.title);
    }
  }
  // 只补主题展开没覆盖到的那些 id
  for (const book of await loadBooks([...bookLabels.keys()].filter(id => !titles.has(id)))) {
    titles.set(book.id, book.title);
  }

  const states = await indexStates([...bookLabels.keys()]);

  const resources: ResourceDescriptor[] = [];
  for (const [bookId, label] of bookLabels) {
    // 书目里查不到 = 书已被删除；范围指向一本不存在的书，如实记为 unavailable
    const known = titles.has(bookId);
    resources.push({
      ref: bookRef(bookId),
      label: titles.get(bookId) ?? label,
      kind: 'book',
      availability: known ? AVAILABILITY[states.get(bookId) ?? 'none'] : 'unavailable',
    });
  }
  for (const chapter of chapters) {
    const known = titles.has(chapter.bookId);
    resources.push({
      ref: chapterRef(chapter.bookId, chapter.href),
      label: chapter.label,
      kind: 'chapter',
      availability: known ? AVAILABILITY[states.get(chapter.bookId) ?? 'none'] : 'unavailable',
    });
  }
  return resources;
}

/**
 * 全库可检索清单（C.1）：范围判断内化进 agent 之后，模型必须先看得见书架上有什么，
 * 才谈得上「问的是别的书就去搜别的书」。焦点派生的那几本（resolveResources）只是环境线索，
 * 不再是检索的边界。
 *
 * 口径：按最近阅读倒序取前 limit 本（最近读的最可能被追问），再按索引态过滤——
 * available 之外的书搜不出东西，列进 prompt 只会诱导模型去搜一本空书。
 * 截断数 omitted 只数「因 limit 落在窗口外」的书，索引未就绪的不计（那不是列表长度的问题）。
 */
export async function listLibraryResources(
  limit: number,
  deps: Partial<LibraryResolverDeps> = {},
): Promise<LibraryListing> {
  const loadLibrary = deps.loadLibrary ?? loadWholeLibrary;
  const indexStates = deps.indexStates ?? getBookIndexStates;

  const all = await loadLibrary();
  if (all.length === 0) return { resources: [], omitted: 0 };

  const window = [...all]
    .sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0))
    .slice(0, Math.max(0, limit));
  const states = await indexStates(window.map(book => book.id));

  const resources: LibraryResource[] = [];
  for (const book of window) {
    if (AVAILABILITY[states.get(book.id) ?? 'none'] !== 'available') continue;
    resources.push({
      ref: bookRef(book.id),
      label: book.title,
      kind: 'book',
      availability: 'available',
      ...(book.author ? { author: book.author } : {}),
    });
  }
  return { resources, omitted: all.length - window.length };
}

/** 可实际投入检索的书 id（章节 ref 归到所属书——语义检索的粒度是书） */
export function searchableBookIds(resources: ResourceDescriptor[]): string[] {
  const ids = new Set<string>();
  for (const resource of resources) {
    if (resource.availability !== 'available') continue;
    const parsed = parseRef(resource.ref);
    if (parsed && (parsed.kind === 'book' || parsed.kind === 'chapter')) ids.add(parsed.id);
  }
  return [...ids];
}
