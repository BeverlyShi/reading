/**
 * bookTextService —— PDF、EPUB、转写稿的「文字版」（wiki 根下 `.reading/texts/<book_id>.md`，给内置助手读）。
 *
 * 生成与写盘都在主进程（core 的 tools/bookText + wiki/bookTexts，命令 book_text_refresh / book_text_remove /
 * book_text_list）；EPUB 的章节只有界面解析得出来（epubjs 要 DOM），由这里解析好随命令带过去。
 *
 * 什么时候生成：PDF 逐页文字存好后、EPUB 导入解析完、转写（含重转与整理）完成后覆盖；删资料时删掉。
 * 导入 PDF 时带 ocr：扫描版（没有文字层）≤ 100 页由主进程在后台用 DeepSeek 识字（没 Key 就跳过），存量不补识。
 * 一律尽力而为：失败只记日志，不影响导入、转写、删除本身。
 *
 * 存量补齐（runBookTextBackfill）：启动后在后台跑一次，所有落了盘的 PDF、EPUB、有文字稿的音视频，
 * 缺文字版的补上（扫描版 PDF 由主进程跳过）。一份一份来，每份之间让一下主线程；跑完在 settings 记
 * `book_texts_backfilled:<wiki 根>`，之后不再全量扫。中途关掉的下次接着补：已生成的直接跳过。
 */
import { invoke } from '@/platform';
import { getDb } from './db';
import { isTauri } from './env';
import { useWikiStore } from '@/stores/wikiStore';
import type { Book } from '@/types/book';

/** 生成文字版要看的那几样 */
export type BookTextTarget = Pick<Book, 'id' | 'format' | 'filePath' | 'relPath'>;

type Chapters = Array<{ title: string; text: string }>;

const TEXT_FORMATS = new Set(['pdf', 'epub', 'transcript']);

function currentRoot(): string | null {
  if (!isTauri()) return null;
  return useWikiStore.getState().root || null;
}

/** EPUB 从文件现解析章节；解析失败返回 null */
async function epubChapters(book: BookTextTarget, root: string): Promise<Chapters | null> {
  try {
    const { resolveBookPath } = await import('./sources/bookFolders');
    const { EpubParser } = await import('./parsers/epub');
    const path = resolveBookPath(book, root);
    return (await new EpubParser().deepParse({ type: 'path', path })).chapters ?? [];
  } catch (err) {
    console.warn('[bookText] epub parse', book.id, err);
    return null;
  }
}

/**
 * 重新生成一份资料的文字版（覆盖旧的）。EPUB 已经解析过的把章节带进来，免得再解析一遍。
 * ocr：扫描版 PDF 要不要识字（只有导入时传 true）。
 * 返回写没写成；没有 wiki 根、格式没有文字版、出错都是 false。
 */
export async function refreshBookText(book: BookTextTarget, opts: { chapters?: Chapters; ocr?: boolean } = {}): Promise<boolean> {
  const root = currentRoot();
  if (!root || !TEXT_FORMATS.has(book.format)) return false;
  try {
    let chapters = opts.chapters;
    if (book.format === 'epub' && !chapters) {
      const parsed = await epubChapters(book, root);
      if (!parsed) return false;
      chapters = parsed;
    }
    const result = await invoke<{ status: string }>('book_text_refresh', {
      root, bookId: book.id, ...(chapters ? { chapters } : {}), ...(opts.ocr && book.format === 'pdf' ? { ocr: true } : {}),
    });
    return result?.status === 'written';
  } catch (err) {
    console.warn('[bookText] refresh', book.id, err);
    return false;
  }
}

/** 删掉一份资料的文字版（删资料时顺手调）；本来就没有、删不掉都不报错 */
export async function removeBookText(bookId: string): Promise<void> {
  const root = currentRoot();
  if (!root) return;
  await invoke('book_text_remove', { root, bookId }).catch(err => console.warn('[bookText] remove', bookId, err));
}

// ── 存量补齐 ──────────────────────────────────────────────────────────────────

/** wiki 根读完后再等这么久才开始：错开启动时的书库加载与逐页文字补抽 */
export const BOOK_TEXT_BACKFILL_DELAY_MS = 8000;

/** 每份之间让一下主线程（EPUB 解析在界面线程上） */
const BETWEEN_ITEMS_MS = 50;

const DONE_KEY_PREFIX = 'book_texts_backfilled:';

export interface BookTextBackfillPorts {
  isDone: (root: string) => Promise<boolean>;
  markDone: (root: string) => Promise<void>;
  /** 落了盘的 PDF / EPUB、有转写句的音视频（PDF 只挑逐页文字已抽好的，没抽的由逐页补抽写完后生成） */
  listCandidates: () => Promise<BookTextTarget[]>;
  /** 已经有文字版的资料 ID */
  listExisting: (root: string) => Promise<string[]>;
  refresh: (book: BookTextTarget) => Promise<boolean>;
  pause: () => Promise<void>;
}

const CANDIDATES_SQL = `SELECT id, format, file_path, rel_path FROM books b
  WHERE rel_path IS NOT NULL AND rel_path <> ''
    AND (format = 'epub'
      OR (format = 'pdf' AND EXISTS (SELECT 1 FROM book_pages p WHERE p.book_id = b.id AND p.page > 0))
      OR (format = 'transcript' AND EXISTS (SELECT 1 FROM transcript_segments s WHERE s.book_id = b.id)))
  ORDER BY created_at DESC`;

export const productionBookTextBackfillPorts: BookTextBackfillPorts = {
  isDone: async root => {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [`${DONE_KEY_PREFIX}${root}`]);
    return rows.length > 0;
  },
  markDone: async root => {
    const db = await getDb();
    await db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [`${DONE_KEY_PREFIX}${root}`, String(Date.now())],
    );
  },
  listCandidates: async () => {
    const db = await getDb();
    const rows = await db.select<Array<{ id: string; format: string; file_path: string; rel_path: string | null }>>(CANDIDATES_SQL);
    return rows.map(row => ({ id: row.id, format: row.format as Book['format'], filePath: row.file_path, relPath: row.rel_path }));
  },
  listExisting: async root => (await invoke<string[]>('book_text_list', { root })) ?? [],
  refresh: book => refreshBookText(book),
  pause: () => new Promise(resolve => setTimeout(resolve, BETWEEN_ITEMS_MS)),
};

export interface BookTextBackfillResult {
  written: string[];
  /** 这一轮跑完了（没被取消）并记了标记 */
  completed: boolean;
}

/**
 * 跑一轮补齐。这个根补过就什么都不做；isCancelled 在每份之间看一次，被取消就不记标记，下次接着补。
 * 单份生成不了（扫描版、EPUB 解析失败）不拦整轮：照样记标记，之后靠导入、转写那几处生成。
 */
export async function runBookTextBackfill(
  root: string | null,
  ports: BookTextBackfillPorts = productionBookTextBackfillPorts,
  isCancelled: () => boolean = () => false,
): Promise<BookTextBackfillResult> {
  const result: BookTextBackfillResult = { written: [], completed: false };
  if (!root) return result;
  if (await ports.isDone(root)) return result;
  const existing = new Set(await ports.listExisting(root));
  const pending = (await ports.listCandidates()).filter(book => !existing.has(book.id));
  for (const book of pending) {
    if (isCancelled()) return result;
    if (await ports.refresh(book)) result.written.push(book.id);
    await ports.pause();
  }
  if (isCancelled()) return result;
  await ports.markDone(root);
  result.completed = true;
  return result;
}

/** 启动补齐：wiki 根读完后延迟开始。返回的函数取消（还没开始就不开始，跑着就在下一份前停） */
export function startBookTextBackfill(delayMs = BOOK_TEXT_BACKFILL_DELAY_MS): () => void {
  if (!isTauri()) return () => {};
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;

  const schedule = () => {
    unsubscribe?.();
    unsubscribe = null;
    timer = setTimeout(() => {
      timer = null;
      if (cancelled) return;
      void runBookTextBackfill(currentRoot(), productionBookTextBackfillPorts, () => cancelled)
        .catch(err => console.warn('[bookTextBackfill]', err));
    }, delayMs);
  };

  if (useWikiStore.getState().rootLoaded) schedule();
  else unsubscribe = useWikiStore.subscribe(state => { if (state.rootLoaded) schedule(); });

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    unsubscribe?.();
  };
}
