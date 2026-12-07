/**
 * entityBridge — 过渡期（书库搬进服务后删除）：书库的变更批次在界面本地生成。
 *
 * 盯着 bookStore.books 的引用变化，按条目引用做差分，编成契约形状的批次交给 entityCache。
 * 阅读进度不经差分，由 bookStore.saveProgress 直接调 publishProgress。
 * 首次加载 / 书库整份重载走 replaceScope（相当于 resync），其余一律走批次。
 * bookStore 在模块末尾调 connectBookBridge 接上。
 *
 * wiki 那一半（盯着 wikiIndexStore.index 做差分）任务 9b 已删：页面 / 反链 / 主题 / 资料文件的批次由知识库服务推来，
 * 见 src/stores/entityCache 与 wikiIndexStore。
 */
import type { ReadingProgress } from '@reading/core/api';
import type { Book } from '@/types/book';
import { publishLocal as publish, toReadingProgress } from './localChanges';
import {
  getEntitySnapshot,
  onResync,
  replaceScope,
  type CachedBook,
  type LocalChange,
} from './entityCache';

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

interface BookStoreLike {
  getState(): { books: Book[]; loaded: boolean; booksLoadedAt: number };
  subscribe(fn: (s: { books: Book[]; loaded: boolean; booksLoadedAt: number }, p: { books: Book[]; loaded: boolean; booksLoadedAt: number }) => void): () => void;
}

let offResync: (() => void) | null = null;

/** bookStore 建好时调（store 模块末尾）：books 数组每换一次就差分出一批资料变更；整份重读走整块替换 */
export function connectBookBridge(store: BookStoreLike): void {
  const lib = store.getState();
  if (lib.loaded || lib.books.length > 0) syncBooks(lib.books, null, lib.loaded, true);
  store.subscribe((s, p) => {
    if (s.books === p.books && s.loaded === p.loaded) return;
    syncBooks(s.books, p.books, s.loaded, s.booksLoadedAt !== p.booksLoadedAt);
  });
  // 收到 resync（或本地批次跳号）：从 store 现有数据重新灌一遍
  offResync?.();
  offResync = onResync(scope => {
    if (scope !== 'all' && scope !== 'library') return;
    const b = store.getState();
    replaceScope('library', { books: b.books.map(stripProgress), libraryReady: b.loaded });
  });
}

/** 仅测试用（wiki 那一半删掉后没有要复位的状态了，留着给老测试调） */
export function __resetEntityBridge(): void {}
