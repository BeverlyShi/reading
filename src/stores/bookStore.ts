import { create } from 'zustand';
import i18n from '@/i18n';
import * as svc from '@/services/bookService';
import { isTauri } from '@/services/env';
import { youTubeVideoIdOf } from '@/services/youtube';
import { toast } from 'sonner';
import {
  downloadPodcastMedia,
  startTranscription,
  startPodcastTranscription,
  startYouTubeTranscription,
  type TranscribeOptions,
  type TranscribeProgress,
} from '@/services/transcriptionService';
import { getTranscribeCleanup } from '@/services/transcribePrefs';
import { summarizeUsage } from '@reading/core/transcribe';
import type { LightweightAiResult } from '@/services/lightweightAiService';
import type { LightweightAiCallback } from '@/services/bookService';
import { deriveProgress, type TranscribeView } from '@/stores/transcribeProgress';
import { useOpenBookRequestStore } from '@/stores/openBookRequestStore';
import { onBookLocationsChanged } from '@/services/bookLocationService';
import { resolveBookPath } from '@/services/sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';
import type { ParseSource } from '@/services/parsers/base';
import type { Book, BookProgress } from '@/types/book';
import { publishProgress, publishProgressList } from '@/stores/localChanges';
import { getEntitySnapshot } from '@/stores/entityCache';
import { getApi } from '@/services/api';
import { mergeBookMeta, sameBookMeta } from '@/services/library/bookMeta';
import type { BookMeta } from '@reading/core/api';
import { connectBookBridge } from '@/stores/entityBridge';

/** 转写完成 / 失败提示里的标题：太长截断，提示一行放得下 */
function truncate(title: string, max = 24): string {
  return title.length > max ? `${title.slice(0, max)}…` : title;
}

// Runtime-only cache for browser File objects (not persisted to Zustand state)
const browserFileCache = new Map<string, File>();

// BEV-189/216：动效 timer 管理——新调度前清旧，deleteBook 时同步清理
const effectTimers = new Map<string, ReturnType<typeof setTimeout>>();

// 还没落定的进度写库：saveProgress 先改内存再写库，loadBooks 整份替换 books 前要等它们落定。
// 否则读库拿到写入前的旧进度，会把内存里的新进度盖回去（整屏返回主题：卸载补存与 WikiPage 重读书单同一次提交）
const pendingProgressWrites = new Set<Promise<unknown>>();

/** 读这本书的来源：落进 wiki 的 epub / pdf 以 wiki 根 + rel_path 为准（根换了也读得到），见 bookFolders.resolveBookPath */
export function getBookSource(book: Book): ParseSource | null {
  if (isTauri()) return { type: 'path', path: resolveBookPath(book, useWikiStore.getState().root) };
  const file = browserFileCache.get(book.id);
  return file ? { type: 'file', file, path: book.filePath } : null;
}

/**
 * 服务推来的资料变更（别的窗口、助手改了书名等）合进书库：用实体缓存里已经合好的那个对象
 * （getApi 的 onChange 先喂缓存，见 services/api/libraryChanges），书库与缓存是同一个引用，变更桥不再重发。
 * 只在 Electron 里接（服务进程推批次）；第一次整份加载时接上。
 */
let serviceChangesHooked = false;
function hookServiceChanges(): void {
  if (serviceChangesHooked || !isTauri()) return;
  serviceChangesHooked = true;
  getApi().onChange(msg => {
    if (msg.type !== 'changes') return;
    for (const c of msg.changes) {
      if (c.entity !== 'book') continue;
      if (c.op === 'remove') {
        useBookStore.setState(s => (s.books.some(b => b.id === c.key) ? { books: s.books.filter(b => b.id !== c.key) } : s));
        continue;
      }
      useBookStore.setState(s => {
        const i = s.books.findIndex(b => b.id === c.key);
        if (i < 0) return s;
        const cached = getEntitySnapshot().books.get(c.key) as Book | undefined;
        const next = cached ?? mergeBookMeta(s.books[i], c.data as BookMeta);
        if (next === s.books[i] || sameBookMeta(next, s.books[i])) return s;
        const books = s.books.slice();
        books[i] = next;
        return { books };
      });
    }
  });
}

// ── Store ──────────────────────────────────────────────────────────────────

interface BookStore {
  books: Book[];
  loading: boolean;
  /** 至少成功加载过一次书库；之前的 books 是空数组占位，计数类展示要等它为真再报数，免得先闪一个 0 */
  loaded: boolean;
  error: string | null;
  /** 最近一次整份重读书库（loadBooks）的时间：变更桥据此把这次当整块替换，而不是逐条差分 */
  booksLoadedAt: number;
  /** BEV-189：正在等待 AI 分类的书（暂存区显示，整卡极光呼吸；不落未归类） */
  classifyingIds: Set<string>;
  /** BEV-189：刚移入分组的书（slot-in 展开淡入动画，约 2s 后清除） */
  arrivedIds: Set<string>;
  /** BEV-189：本次 AI 新建的主题（分组生长 + 一次性扫光，约 2s 后清除） */
  bornTopicIds: Set<string>;
  /** BEV-216：正在抽音频/转写中的 transcript book（暂存区显「解析中」+ 进度） */
  transcribingIds: Set<string>;
  /** BEV-216：各转写中 book 的实时进度视图（label + 百分比） */
  transcribeProgress: Record<string, TranscribeView>;
  /** BEV-216：转写失败的 book → 错误文案（卡片显「失败 · 重试」） */
  transcribeErrors: Record<string, string>;
  /** 播客音频正在后台下载到本地的 book（阅读页播放器显示「音频下载中…」而不是「源文件不可用」） */
  downloadingIds: Set<string>;

  loadBooks: () => Promise<void>;
  importBooks: (
    sources: ParseSource[],
    onDeepParseError?: (bookId: string, error: string) => void,
    /**
     * AI 归类结果旁路（对话内导入用）：界面侧只要「落组动效」，applyClassifyResult 已经全包了；
     * 但对话里要把主题名说给用户听，得在同一处把结果原样递出来。旁路而非替代——
     * applyClassifyResult 照常先跑，这里只是多一个观察者，抛错不影响归类落地。
     */
    onClassified?: LightweightAiCallback,
    /** 新布局下落进哪个文件夹（见 bookService.ImportBookOptions） */
    opts?: svc.ImportBookOptions,
  ) => Promise<ImportResult[]>;
  removeBook: (id: string) => Promise<void>;
  updateBookMeta: (id: string, data: Partial<Pick<Book, 'title' | 'author'>>) => Promise<void>;
  saveProgress: (bookId: string, progress: BookProgress) => Promise<void>;
  patchBook: (id: string, data: Partial<Book>) => void;
  /** 已落库的新资料（如新建的照片集）直接放进书库头部，不跑解析 / 转写 / 归类 */
  addImportedBook: (book: Book) => void;
  /** 资料被点开（进资料空间或进阅读器）：消掉未读红点，见迁移 v100 */
  markOpened: (id: string) => void;
  /** BEV-216：把 AI 分类结果落地（清极光呼吸 + patch + slot-in 动效），导入与转写后归类共用 */
  applyClassifyResult: (id: string, data: LightweightAiResult) => void;
  /**
   * 跑一本 transcript 的转写（后台、不阻塞）。用户在阅读页点「提取文字 / 重新提取」触发，导入不再自动跑。
   * cleanup 不传读设置里的「转写后整理文字稿」；force 跳过转写缓存。
   */
  runTranscription: (book: Book, opts?: TranscribeOptions) => Promise<void>;
  /** BEV-216：失败后重试转写（命中缓存秒回） */
  retryTranscription: (bookId: string, opts?: TranscribeOptions) => Promise<void>;
  /** 播客：后台把音频下载到本地（不转写）。导入后自动跑；阅读页打开一条还没下载的也会补跑。同一条不并发 */
  downloadMedia: (book: Book) => Promise<void>;
  /** 原文位置变了（挪动 / 落盘 / 删除文件）：从库里重读每本书的 file_path、rel_path、指纹，就地改内存 */
  syncLocations: () => Promise<void>;
}

export interface ImportResult {
  filePath: string;
  book?: Book;
  error?: 'DUPLICATE' | 'PARSE_FAILED';
  /** 原始错误信息（PARSE_FAILED 时透传，供上层做针对性文案，如知乎登录墙/风控/超时）。 */
  errorMessage?: string;
  /** DUPLICATE 时库里已有的那本 */
  existingBookId?: string;
}

export const useBookStore = create<BookStore>((set, get) => ({
  books: [],
  loading: false,
  loaded: false,
  booksLoadedAt: 0,
  error: null,
  classifyingIds: new Set<string>(),
  arrivedIds: new Set<string>(),
  bornTopicIds: new Set<string>(),
  transcribingIds: new Set<string>(),
  transcribeProgress: {},
  transcribeErrors: {},
  downloadingIds: new Set<string>(),

  loadBooks: async () => {
    set({ loading: true, error: null });
    hookServiceChanges();
    // 防抖中的进度先写出去，再等它们落定；写失败也不挡读：失败照旧由 saveProgress 抛给它的调用方
    await svc.flushProgress();
    if (pendingProgressWrites.size > 0) await Promise.allSettled([...pendingProgressWrites]);
    try {
      const fresh = await svc.getAllBooks();
      // 内容没变的书沿用旧对象：按条目订阅（useBook）的组件不因整份重读而重渲。进度不参与比较（它单独走 progress）
      const prevById = new Map(get().books.map(b => [b.id, b] as const));
      const books = fresh.map(b => {
        const old = prevById.get(b.id);
        return old && sameBookMeta(old, b) ? old : b;
      });
      // 库里的进度是最新的（上面等过没落定的写入）：先灌进 progress 实体，书对象沿用旧的也不丢进度
      publishProgressList(fresh);
      set({ books, loading: false, loaded: true, booksLoadedAt: Date.now() });
    } catch (err) {
      set({ loading: false, error: String(err) });
    }
  },

  importBooks: async (
    sources: ParseSource[],
    onDeepParseError?: (bookId: string, error: string) => void,
    onClassified?: LightweightAiCallback,
    opts?: svc.ImportBookOptions,
  ) => {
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
          // BEV-189 直接归类：结果一到立即落组（卡片离开暂存区 → 分组内 slot-in 淡入；新建主题分组生长+扫光）。
          // 抽成 applyClassifyResult，与「转写完成后归类」（BEV-216）共用同一套落地逻辑，避免漂移。
          (id, data) => {
            get().applyClassifyResult(id, data);
            try {
              onClassified?.(id, data);
            } catch (err) {
              console.warn('[importBooks] onClassified side callback threw:', err);
            }
          },
          undefined,
          opts,
        );
        // Cache File reference so the reader can open it in browser mode
        if (source.type === 'file') {
          browserFileCache.set(book.id, source.file);
        }
        // 导入不再自动分类：书直接进列表、落「未整理」，不进「分类中」暂存区
        set(s => ({ books: [book, ...s.books] }));
        // 播客：后台把音频下载到本地（不转写），没转写也能播放；转写由用户在阅读页点「提取文字」触发。
        // YouTube 不下：播放用在线流，音频只在没有字幕、要语音识别时才下
        if (book.format === 'transcript' && !book.mediaPath && book.sourceUrl && !youTubeVideoIdOf(book)) {
          void get().downloadMedia(book);
        }
        results.push({ filePath: source.path, book });
      } catch (err) {
        console.error('[importBooks] import failed:', source.path, err);
        const msg = String(err);
        results.push({
          filePath: source.path,
          error: msg.includes('DUPLICATE') ? 'DUPLICATE' : 'PARSE_FAILED',
          errorMessage: msg,
          ...((err as { existingBookId?: string }).existingBookId ? { existingBookId: (err as { existingBookId: string }).existingBookId } : {}),
        });
      }
    }

    return results;
  },

  removeBook: async (id: string) => {
    await svc.removeBook(id);
    browserFileCache.delete(id);
    const timer = effectTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      effectTimers.delete(id);
    }
    set(s => ({ books: s.books.filter(b => b.id !== id) }));
  },

  updateBookMeta: async (id, data) => {
    await svc.updateBookMeta(id, data);
    // 服务的变更批次可能已经先到、把这本换好了：内容一样就不再换对象
    set(s => ({ books: s.books.map(b => (b.id === id && !sameBookMeta(b, { ...b, ...data }) ? { ...b, ...data } : b)) }));
  },

  // 先改内存再落库：阅读器卸载时补写的那一笔，紧接着挂上的另一个阅读器（整屏返回主题标签）
  // 在同一次提交里就要读到，等落库回来再改就晚了
  // 进度只进 progress 实体（entityCache），不替换 books：存一次进度只牵动订阅这本书进度的组件
  // 落库走 progress.save，按资料防抖（bookService.saveProgress），返回的 Promise 在那一笔落定时才结束
  saveProgress: async (bookId, progress) => {
    publishProgress(bookId, progress);
    const write = svc.saveProgress(bookId, progress);
    pendingProgressWrites.add(write);
    try {
      await write;
    } finally {
      pendingProgressWrites.delete(write);
    }
  },

  syncLocations: async () => {
    const paths = new Map((await svc.getBookPaths()).map(p => [p.id, p]));
    set(s => {
      let changed = false;
      const books = s.books.map(b => {
        const p = paths.get(b.id);
        if (!p || (p.filePath === b.filePath && (p.relPath ?? null) === (b.relPath ?? null) && (p.fileHash ?? null) === (b.fileHash ?? null))) return b;
        changed = true;
        return { ...b, filePath: p.filePath, relPath: p.relPath ?? null, fileHash: p.fileHash ?? null };
      });
      return changed ? { books } : s;
    });
  },

  patchBook: (id, data) => {
    // 进度改走 progress 实体；其余字段就地换这一本（只这一本换新对象，其余引用不变）
    const { progress, ...meta } = data;
    if (progress) publishProgress(id, progress);
    if (Object.keys(meta).length === 0) return;
    set(s => ({ books: s.books.map(b => (b.id === id ? { ...b, ...meta } : b)) }));
  },

  addImportedBook: book => {
    set(s => ({ books: [book, ...s.books.filter(b => b.id !== book.id)] }));
  },

  // 未读红点：先本地置时间戳（红点立刻消失，不等落库），再异步写 DB。
  // 落库失败不打扰用户——下次重载书库红点会再亮，重点一次即可。
  markOpened: id => {
    const book = get().books.find(b => b.id === id);
    if (!book || book.firstOpenedAt != null) return;
    // 内存与库用同一个时间戳：服务的变更批次回来和内存一致，不再换一次对象
    const now = Date.now();
    get().patchBook(id, { firstOpenedAt: now });
    void svc.markBookOpened(id, now).catch(() => {});
  },

  // BEV-216：AI 分类结果落地（清极光呼吸 + patch 主题/摘要 + slot-in / 新分组动效）
  applyClassifyResult: (id, data) => {
    // 合并 set 调用：清 classifyingIds + 设 arrivedIds/bornTopicIds（如适用）
    set(s => {
      if (!s.classifyingIds.has(id)) return s;
      const nextClassifying = new Set(s.classifyingIds);
      nextClassifying.delete(id);

      if (!data.topicId) {
        return { classifyingIds: nextClassifying };
      }

      // 有 topicId 时一并设动效状态
      return {
        classifyingIds: nextClassifying,
        arrivedIds: new Set(s.arrivedIds).add(id),
        bornTopicIds: data.topicIsNew ? new Set(s.bornTopicIds).add(data.topicId) : s.bornTopicIds,
      };
    });

    // BEV-159：patch 前实时判钉住——用户手动归类（topicSource='user'）不被 AI 覆盖，
    // 只更新摘要与标签。DB 层同款守卫在 lightweightAiService 写库前的 pinned 检查；
    // 这里再守一层，堵「服务写库 → 本回调 patch 内存」间隙里用户刚钉住的窗口。
    const pinned = get().books.find(b => b.id === id)?.topicSource === 'user';
    get().patchBook(id, {
      aiSummary: data.aiSummary,
      tags: data.tags,
      ...(pinned ? {} : { topicId: data.topicId, topicSource: data.topicSource }),
    });

    // 动效 timer：新调度前清旧，存入 Map 以备 removeBook 清理
    if (data.topicId) {
      const oldTimer = effectTimers.get(id);
      if (oldTimer) clearTimeout(oldTimer);

      const newTimer = setTimeout(() => {
        set(s => {
          const arrived = new Set(s.arrivedIds);
          arrived.delete(id);
          const born = new Set(s.bornTopicIds);
          if (data.topicId) born.delete(data.topicId);
          return { arrivedIds: arrived, bornTopicIds: born };
        });
        effectTimers.delete(id);
      }, 2000);

      effectTimers.set(id, newTimer);
    }
  },

  // BEV-216：转写 → AI 归类 全流程（后台、不阻塞）。进度经事件实时回写卡片。
  runTranscription: async (bookArg, opts = {}) => {
    const id = bookArg.id;
    // 取内存里最新的那份：后台下载可能已经把 mediaPath 补上了
    const book = get().books.find(b => b.id === id) ?? bookArg;
    const runOpts: TranscribeOptions = { ...opts, cleanup: opts.cleanup ?? getTranscribeCleanup() };
    // ⑥ 已在转写中则忽略——挡住重复触发（重试/重复导入）导致的并发双跑双计费
    if (get().transcribingIds.has(id)) return;
    set(s => {
      const errs = { ...s.transcribeErrors };
      delete errs[id];
      return {
        transcribingIds: new Set(s.transcribingIds).add(id),
        transcribeProgress: { ...s.transcribeProgress, [id]: { phase: 'extract', percent: 3, label: i18n.t('import:transcribe.phase.preparing') } },
        transcribeErrors: errs,
      };
    });
    try {
      // BEV-250：还没下载到本地的播客（transcript + 无本地文件 + 有来源链接）先下载再识别；
      // 有本地文件（含已下载的播客）走本地链路。YouTube 另走一条：先拿字幕，没有才下纯音频识别（下过的音频也在那条里复用）。
      const isYouTube = !!youTubeVideoIdOf(book);
      const isPodcast = !isYouTube && book.format === 'transcript' && !book.mediaPath && !!book.sourceUrl;
      // BEV-298 P1：卡死兜底——15 分钟收不到任何进度事件视为挂起，中止等待走 catch
      // 收走「转写中」状态（否则 UI 永久显示转写中）。每个进度事件重置计时；长播客
      // 远端 ASR 排队阶段也有 phase 事件，正常链路不会误伤。Rust 侧「在飞去重 +
      // 结果缓存」保证之后重试安全且命中缓存秒回。
      const STALL_MS = 15 * 60_000;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let stallReject: (e: Error) => void = () => {};
      const stalled = new Promise<never>((_, reject) => { stallReject = reject; });
      const armWatchdog = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(
          () => stallReject(new Error(i18n.t('import:transcribe.stalled'))),
          STALL_MS,
        );
      };
      const onProgress = (p: TranscribeProgress) => {
        armWatchdog();
        const d = deriveProgress(p);
        set(s => {
          const prev = s.transcribeProgress[id];
          const percent = d.percent < 0 ? prev?.percent ?? 0 : d.percent;
          // note（如超两小时不分说话人）一旦出现就留到这次转写结束
          const note = d.note ?? prev?.note;
          return { transcribeProgress: { ...s.transcribeProgress, [id]: { ...d, percent, ...(note ? { note } : {}) } } };
        });
      };
      armWatchdog();
      const run = isYouTube
        ? startYouTubeTranscription(book, onProgress, path => get().patchBook(id, { mediaPath: path }), runOpts)
        : isPodcast
          ? startPodcastTranscription(book, onProgress, path => get().patchBook(id, { mediaPath: path }), runOpts)
          : startTranscription(book, onProgress, runOpts);
      run.catch(() => {}); // watchdog 中止后迟到的 rejection 不落成 unhandled
      let result: Awaited<typeof run> | undefined;
      try {
        result = await Promise.race([run, stalled]);
      } finally {
        clearTimeout(stallTimer);
      }
      // 转写成功：离开「转写中」+ 清实时进度（同一次 set 原子完成，
      // 避免两次 set 之间渲染读到 transcribingIds 已清、progress 还在的中间态）
      set(s => {
        const next = new Set(s.transcribingIds);
        next.delete(id);
        const prog = { ...s.transcribeProgress };
        delete prog[id];
        return { transcribingIds: next, transcribeProgress: prog };
      });
      get().patchBook(id, { transcriptReady: true });
      // 新布局：文件夹里的转写稿换成这次的转写（覆盖同一个文件）
      const done = get().books.find(b => b.id === id) ?? book;
      void import('@/services/sources/bookFolders').then(m => m.refreshTranscriptFile(done));
      // 给助手读的文字版（.reading/texts/）：这次的转写（整理过的优先）覆盖旧的
      void import('@/services/bookTextService').then(m => m.refreshBookText(done));
      // 提取在后台跑，人可能早离开了那一页：提示写明是哪一条，带「打开」；实际计费放在第二行（有时长报分钟、有 token 报 token 数）
      const usage = summarizeUsage(result?.usage);
      const title = truncate(get().books.find(b => b.id === id)?.title ?? book.title);
      toast.success(i18n.t('import:transcribe.doneTitled', { title }), {
        description: usage?.kind === 'duration' ? i18n.t('import:transcribe.doneWithMinutes', { count: usage.minutes })
          : usage?.kind === 'tokens' ? i18n.t('import:transcribe.doneWithTokens', { count: usage.tokens })
            : undefined,
        action: { label: i18n.t('import:transcribe.open'), onClick: () => useOpenBookRequestStore.getState().open(id) },
      });
      // 转写完成即结束：不再接 AI 归类，也不再并入 RAG 管线
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[transcription]', err);
      // 失败同样一次 set 原子清理：离开「转写中」+ 记错误 + 清实时进度
      //（卡片态此后由 transcribeErrors / classifyingIds / transcriptReady 决定）
      set(s => {
        const next = new Set(s.transcribingIds);
        next.delete(id);
        const prog = { ...s.transcribeProgress };
        delete prog[id];
        return { transcribingIds: next, transcribeProgress: prog, transcribeErrors: { ...s.transcribeErrors, [id]: msg } };
      });
      // 失败也说一声：离开了那一页就看不到页里的失败提示，「查看」回去重试
      const title = truncate(get().books.find(b => b.id === id)?.title ?? book.title);
      toast.error(i18n.t('import:transcribe.failedTitled', { title }), {
        description: msg,
        action: { label: i18n.t('import:transcribe.view'), onClick: () => useOpenBookRequestStore.getState().open(id) },
      });
    }
  },

  // BEV-216：失败后重试（命中缓存秒回）
  downloadMedia: async book => {
    const id = book.id;
    if (book.format !== 'transcript' || book.mediaPath || !book.sourceUrl || youTubeVideoIdOf(book)) return;
    if (get().downloadingIds.has(id)) return;
    set(s => ({ downloadingIds: new Set(s.downloadingIds).add(id) }));
    try {
      const path = await downloadPodcastMedia(book);
      if (path) get().patchBook(id, { mediaPath: path });
    } catch (err) {
      console.warn('[downloadMedia] podcast download failed:', err);
    } finally {
      set(s => {
        const next = new Set(s.downloadingIds);
        next.delete(id);
        return { downloadingIds: next };
      });
    }
  },

  retryTranscription: async (bookId, opts) => {
    const book = get().books.find(b => b.id === bookId);
    if (!book) return;
    await get().runTranscription(book, opts);
  },
}));

// 原文被挪（放进主题、主题改名、Finder 里挪）之后 rel_path / file_path 在库里变了：内存里的书跟着改，阅读器才读得到新位置
onBookLocationsChanged(() => {
  void useBookStore.getState().syncLocations().catch(err => console.warn('[bookStore] syncLocations', err));
});

// 过渡期，任务 6/9 推真批次后删除：books 变化本地差分成资料变更批次，喂给 entityCache（窄订阅 hook 的数据源）
connectBookBridge(useBookStore);
