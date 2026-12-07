/**
 * entityBridge — 过渡期，任务 6/9 推真批次后删除。
 *
 * 服务进程还没接管索引与书库之前，变更批次在界面本地生成：盯着 wikiIndexStore.index 与 bookStore.books 的引用变化，
 * 按条目引用做差分（wikiIndexStore 发布前已经过 shareWikiIndex 结构共享，没变的页对象 / 反链数组保持原引用），
 * 编成契约形状的批次交给 entityCache。阅读进度不经差分，由 bookStore.saveProgress 直接调 publishProgress。
 *
 * 换根 / 首次建成 / 书库整份重载走 replaceScope（相当于 resync），其余一律走批次。
 * 两个 store 在各自模块末尾调 connectWikiIndexBridge / connectBookBridge 接上。
 * 服务就绪后：界面侧 ApiClient 单例的 onChange 已经接到 entityCache.applyChangeMessage（见 src/services/api），
 * 删掉本文件与两个 store 末尾那一行即可。
 */
import type { ReadingProgress } from '@reading/core/api';
import type { Book } from '@/types/book';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { publishLocal as publish, toReadingProgress } from './localChanges';
import {
  getEntitySnapshot,
  replaceScope,
  resetWikiTables,
  setResyncHandler,
  type CachedBook,
  type LocalChange,
} from './entityCache';

// ── wiki：页面 + 反链 ───────────────────────────────────────────────

let wikiRoot: string | null = null;

function diffIndex(prev: WikiIndex, next: WikiIndex): LocalChange[] {
  const changes: LocalChange[] = [];
  if (prev.byRel !== next.byRel) {
    for (const [rel, page] of next.byRel) {
      if (prev.byRel.get(rel) !== page) changes.push({ entity: 'page', op: 'upsert', key: rel, data: page });
    }
    for (const rel of prev.byRel.keys()) {
      if (!next.byRel.has(rel)) changes.push({ entity: 'page', op: 'remove', key: rel });
    }
  }
  if (prev.backlinks !== next.backlinks) {
    for (const [rel, list] of next.backlinks) {
      if (prev.backlinks.get(rel) !== list) changes.push({ entity: 'backlinks', op: 'upsert', key: rel, data: list });
    }
    for (const rel of prev.backlinks.keys()) {
      if (!next.backlinks.has(rel)) changes.push({ entity: 'backlinks', op: 'upsert', key: rel, data: [] });
    }
  }
  return changes;
}

function syncWiki(next: WikiIndex, prev: WikiIndex | null, root: string | null): void {
  if (!root) { wikiRoot = null; resetWikiTables(); return; }
  const cache = getEntitySnapshot();
  // 换根或首次建成：整块替换（resync）；之后一律按差分发批次
  if (root !== wikiRoot || !cache.wikiReady || !prev) {
    wikiRoot = root;
    replaceScope('wiki', { pages: new Map(next.byRel), backlinks: new Map(next.backlinks) });
    return;
  }
  const changes = diffIndex(prev, next);
  if (changes.length > 0) publish(changes);
}

// ── 书库：资料 + 进度 ───────────────────────────────────────────────

function stripProgress(book: Book): CachedBook {
  return book;
}

function progressOf(books: readonly Book[]): ReadingProgress[] {
  const list: ReadingProgress[] = [];
  for (const b of books) if (b.progress) list.push(toReadingProgress(b.id, b.progress));
  return list;
}

function syncBooks(next: readonly Book[], prev: readonly Book[] | null, loaded: boolean, reload: boolean): void {
  const cache = getEntitySnapshot();
  if (!loaded && next.length === 0 && !cache.libraryReady && cache.books.size === 0) return;
  // 首次加载 / 整份重读：整块替换，并以库里的进度为准灌一遍进度表（库里的值此时已是最新，见 bookStore.loadBooks 等待写入落定）
  if (cache.libraryReady !== loaded || reload || !prev) {
    // 书对象上的 progress 只补缓存里还没有的那几本（首次加载 / 测试直接灌 store）；已有的以 progress 变更为准——
    // loadBooks 会先发库里的最新进度，而书对象可能是沿用的旧对象，上面的 progress 字段不可信
    const missing = progressOf(next).filter(p => !cache.progress.has(p.bookId));
    replaceScope('library', { books: next.map(stripProgress), libraryReady: loaded, progress: missing });
    return;
  }
  const prevIds = prev.map(b => b.id);
  const nextIds = next.map(b => b.id);
  // 列表序变了（新书插在头部、删书、重排）：批次表达不了顺序，整块替换；条目引用不变，按条目订阅的不重渲
  if (prevIds.length !== nextIds.length || prevIds.some((id, i) => nextIds[i] !== id)) {
    replaceScope('library', { books: next.map(stripProgress) });
    return;
  }
  const changes: LocalChange[] = [];
  for (let i = 0; i < next.length; i++) {
    // 缓存里已经是这个对象（服务推来的资料变更先进了缓存，书库再接过同一个引用）：不再重发
    if (prev[i] !== next[i] && cache.books.get(next[i].id) !== next[i]) {
      changes.push({ entity: 'book', op: 'upsert', key: next[i].id, data: stripProgress(next[i]) });
    }
  }
  if (changes.length > 0) publish(changes);
}

interface WikiIndexStoreLike {
  getState(): { index: WikiIndex; indexedRoot: string | null };
  subscribe(fn: (s: { index: WikiIndex; indexedRoot: string | null }, p: { index: WikiIndex; indexedRoot: string | null }) => void): () => void;
}
interface BookStoreLike {
  getState(): { books: Book[]; loaded: boolean; booksLoadedAt: number };
  subscribe(fn: (s: { books: Book[]; loaded: boolean; booksLoadedAt: number }, p: { books: Book[]; loaded: boolean; booksLoadedAt: number }) => void): () => void;
}

/** 收到 resync（或本地批次跳号）时各范围怎么重灌：两个 store 接桥时各登记自己的 */
const reloaders = new Map<'wiki' | 'library', () => void>();
setResyncHandler(scope => {
  for (const [s, reload] of reloaders) if (scope === 'all' || scope === s) reload();
});

/**
 * wikiIndexStore 建好时调（store 模块末尾）：索引的引用每变一次就差分出一批页面 / 反链变更。
 * 用参数传 store 而不 import，免得 store ↔ 桥循环引用。
 */
export function connectWikiIndexBridge(store: WikiIndexStoreLike): void {
  const wiki = store.getState();
  if (wiki.indexedRoot) syncWiki(wiki.index, null, wiki.indexedRoot);
  store.subscribe((s, p) => {
    if (s.index === p.index && s.indexedRoot === p.indexedRoot) return;
    if (!s.indexedRoot) { if (p.indexedRoot) syncWiki(s.index, null, null); return; }
    syncWiki(s.index, s.indexedRoot === p.indexedRoot ? p.index : null, s.indexedRoot);
  });
  reloaders.set('wiki', () => {
    const w = store.getState();
    if (w.indexedRoot) replaceScope('wiki', { pages: new Map(w.index.byRel), backlinks: new Map(w.index.backlinks) });
  });
}

/** bookStore 建好时调（store 模块末尾）：books 数组每换一次就差分出一批资料变更；整份重读走整块替换 */
export function connectBookBridge(store: BookStoreLike): void {
  const lib = store.getState();
  if (lib.loaded || lib.books.length > 0) syncBooks(lib.books, null, lib.loaded, true);
  store.subscribe((s, p) => {
    if (s.books === p.books && s.loaded === p.loaded) return;
    syncBooks(s.books, p.books, s.loaded, s.booksLoadedAt !== p.booksLoadedAt);
  });
  reloaders.set('library', () => {
    const b = store.getState();
    replaceScope('library', { books: b.books.map(stripProgress), libraryReady: b.loaded });
  });
}

/** 仅测试用 */
export function __resetEntityBridge(): void {
  wikiRoot = null;
}
