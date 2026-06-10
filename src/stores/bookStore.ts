import { create } from 'zustand';
import * as svc from '@/services/bookService';
import { isTauri } from '@/services/env';
import { useMindmapStore } from '@/stores/mindmapStore';
import type { ParseSource } from '@/services/parsers/base';
import type { Book, BookProgress } from '@/types/book';

// Runtime-only cache for browser File objects (not persisted to Zustand state)
const browserFileCache = new Map<string, File>();

export function getBookSource(book: Book): ParseSource | null {
  if (isTauri()) return { type: 'path', path: book.filePath };
  const file = browserFileCache.get(book.id);
  return file ? { type: 'file', file, path: book.filePath } : null;
}

// ── Store ──────────────────────────────────────────────────────────────────

interface BookStore {
  books: Book[];
  loading: boolean;
  error: string | null;

  loadBooks: () => Promise<void>;
  importBooks: (
    sources: ParseSource[],
    onDeepParseError?: (bookId: string, error: string) => void,
  ) => Promise<ImportResult[]>;
  removeBook: (id: string) => Promise<void>;
  updateBookMeta: (id: string, data: Partial<Pick<Book, 'title' | 'author'>>) => Promise<void>;
  saveProgress: (bookId: string, progress: BookProgress) => Promise<void>;
  patchBook: (id: string, data: Partial<Book>) => void;
}

export interface ImportResult {
  filePath: string;
  book?: Book;
  error?: 'DUPLICATE' | 'PARSE_FAILED';
}

export const useBookStore = create<BookStore>((set, get) => ({
  books: [],
  loading: false,
  error: null,

  loadBooks: async () => {
    set({ loading: true, error: null });
    try {
      const books = await svc.getAllBooks();
      set({ books, loading: false });
    } catch (err) {
      set({ loading: false, error: String(err) });
    }
  },

  importBooks: async (sources: ParseSource[], onDeepParseError?: (bookId: string, error: string) => void) => {
    const results: ImportResult[] = [];

    for (const source of sources) {
      try {
        const book = await svc.importBook(
          source,
          (id, totalChars) => { get().patchBook(id, { totalChars }); },
          onDeepParseError,
          (id, data) => { get().patchBook(id, { aiSummary: data.aiSummary, tags: data.tags, topicId: data.topicId, topicSource: data.topicSource }); },
        );
        // Cache File reference so the reader can open it in browser mode
        if (source.type === 'file') {
          browserFileCache.set(book.id, source.file);
        }
        set(s => ({ books: [book, ...s.books] }));
        results.push({ filePath: source.path, book });
      } catch (err) {
        console.error('[importBooks] 导入失败:', source.path, err);
        const msg = String(err);
        results.push({
          filePath: source.path,
          error: msg.includes('DUPLICATE') ? 'DUPLICATE' : 'PARSE_FAILED',
        });
      }
    }

    return results;
  },

  removeBook: async (id: string) => {
    const { isAnalysisRunning, bookId: mindmapBookId } = useMindmapStore.getState();
    if (isAnalysisRunning && mindmapBookId === id) {
      throw new Error('脑图正在生成中，请稍后再删除');
    }
    await svc.removeBook(id);
    browserFileCache.delete(id);
    set(s => ({ books: s.books.filter(b => b.id !== id) }));
  },

  updateBookMeta: async (id, data) => {
    await svc.updateBookMeta(id, data);
    set(s => ({ books: s.books.map(b => (b.id === id ? { ...b, ...data } : b)) }));
  },

  saveProgress: async (bookId, progress) => {
    await svc.saveProgress(bookId, progress);
    set(s => ({
      books: s.books.map(b =>
        b.id === bookId ? { ...b, progress } : b
      ),
    }));
  },

  patchBook: (id, data) => {
    set(s => ({ books: s.books.map(b => (b.id === id ? { ...b, ...data } : b)) }));
  },
}));
