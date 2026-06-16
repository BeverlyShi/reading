import { create } from 'zustand';
import { toast } from 'sonner';
import * as svc from '@/services/bookService';
import { isTauri } from '@/services/env';
import { startTranscription } from '@/services/transcriptionService';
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
  /** BEV-189：正在等待 AI 分类的书（暂存区显示，整卡极光呼吸；不落未归类） */
  classifyingIds: Set<string>;
  /** BEV-189：刚移入分组的书（slot-in 展开淡入动画，约 2s 后清除） */
  arrivedIds: Set<string>;
  /** BEV-189：本次 AI 新建的主题（分组生长 + 一次性扫光，约 2s 后清除） */
  bornTopicIds: Set<string>;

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
  /** 原始错误信息（PARSE_FAILED 时透传，供上层做针对性文案，如知乎登录墙/风控/超时）。 */
  errorMessage?: string;
}

export const useBookStore = create<BookStore>((set, get) => ({
  books: [],
  loading: false,
  error: null,
  classifyingIds: new Set<string>(),
  arrivedIds: new Set<string>(),
  bornTopicIds: new Set<string>(),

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

    // BEV-189：分类中状态管理——导入即标记，AI 回调/扫描版兜底失败时解除
    const markDone = (id: string) => {
      set(s => {
        if (!s.classifyingIds.has(id)) return s;
        const next = new Set(s.classifyingIds);
        next.delete(id);
        return { classifyingIds: next };
      });
    };

    for (const source of sources) {
      try {
        const book = await svc.importBook(
          source,
          (id, totalChars) => { get().patchBook(id, { totalChars }); },
          (id, error) => {
            // 扫描版 PDF 分支 A（SCANNED_PDF）：书名兜底 AI 还会回调，分类中状态保持；
            // SCANNED_PDF_LOW_INFO / AI_SKIPPED：永远不会有 AI 回调，立刻解除、书落未归类
            if (error === 'SCANNED_PDF_LOW_INFO' || error === 'AI_SKIPPED') markDone(id);
            onDeepParseError?.(id, error);
          },
          (id, data) => {
            // BEV-189 直接归类：结果一到立即落组（卡片离开暂存区 → 分组内 slot-in 淡入；
            // 新建主题时分组生长 + 扫光）。无法识别（topic=null）则落未归类，无动画。
            markDone(id);
            get().patchBook(id, { aiSummary: data.aiSummary, tags: data.tags, topicId: data.topicId, topicSource: data.topicSource });
            if (data.topicId) {
              set(s => ({
                arrivedIds: new Set(s.arrivedIds).add(id),
                bornTopicIds: data.topicIsNew ? new Set(s.bornTopicIds).add(data.topicId!) : s.bornTopicIds,
              }));
              setTimeout(() => {
                set(s => {
                  const arrived = new Set(s.arrivedIds);
                  arrived.delete(id);
                  const born = new Set(s.bornTopicIds);
                  if (data.topicId) born.delete(data.topicId);
                  return { arrivedIds: arrived, bornTopicIds: born };
                });
              }, 2000);
            }
          },
        );
        // Cache File reference so the reader can open it in browser mode
        if (source.type === 'file') {
          browserFileCache.set(book.id, source.file);
        }
        // 文本三格式导入后都会触发 AI 分类（article 在 quickParse 后、epub/pdf 在 deepParse 后），
        // 一律进「分类中」名单——暂存区显示极光呼吸，不落未归类（BEV-189 验收修复）。
        // transcript（视频/音频，BEV-214）本阶段不触发 AI、无回调，故不进「分类中」——否则极光呼吸永不消除。
        // 其「解析中 → AI 归类」生命周期另由 BEV-216 实现。
        const isTranscript = book.format === 'transcript';
        set(s => ({
          books: [book, ...s.books],
          classifyingIds: isTranscript
            ? s.classifyingIds
            : new Set(s.classifyingIds).add(book.id),
        }));
        // transcript（BEV-215）：后台触发转写，不阻塞导入返回；完成后刷新卡片就绪态。
        // 实时进度 UI 属 BEV-216（订阅 transcribe-progress 事件）。
        if (isTranscript) {
          void startTranscription(book)
            .then(() => get().patchBook(book.id, { transcriptReady: true }))
            .catch(err => {
              console.error('[transcription]', err);
              toast.error(`转写失败：${err instanceof Error ? err.message : String(err)}`);
            });
        }
        results.push({ filePath: source.path, book });
      } catch (err) {
        console.error('[importBooks] 导入失败:', source.path, err);
        const msg = String(err);
        results.push({
          filePath: source.path,
          error: msg.includes('DUPLICATE') ? 'DUPLICATE' : 'PARSE_FAILED',
          errorMessage: msg,
        });
      }
    }

    return results;
  },

  removeBook: async (id: string) => {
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
