/**
 * pdfPagesBackfill —— 存量 PDF 补抽逐页文字（book_pages，迁移 v114 之前导入的书）。
 *
 * 启动后等 wiki 根读完再缓几秒开始，一次一本、串行：从文件重跑 PdfParser.deepParse，只写 book_pages，
 * content_raw 和 books 的列一概不动。每本书的行一批原子写入，app 中途关掉不会留半本，没写完的那本
 * 下次启动照样在候选里。
 *
 * 文件找不到或解析失败的书插一行 page = 0 的哨兵（见 core 的 BOOK_PAGES_FAILED_PAGE）：选书只挑
 * 「一行都没有」的，哨兵让它下次启动不再重试；删书随外键清掉，重新导入整本重写时也被删掉。
 */
import { bookPagesFailedStatements } from '@reading/core/bookPages';
import { saveBookPages } from './contentRawService';
import { refreshBookText } from './bookTextService';
import { executeBatchAtomic, getDb } from './db';
import { isDesktop } from './env';
import { resolveBookPath } from './sources/bookFolders';
import { useWikiStore } from '@/stores/wikiStore';

/** wiki 根读完后再等这么久才开始，让开启动时的书库加载与迁移 */
export const BACKFILL_DELAY_MS = 5000;

interface PendingPdfRow {
  id: string;
  file_path: string;
  rel_path: string | null;
}

const PENDING_SQL = `SELECT id, file_path, rel_path FROM books b
  WHERE format = 'pdf' AND NOT EXISTS (SELECT 1 FROM book_pages p WHERE p.book_id = b.id)
  ORDER BY created_at DESC`;

export interface BackfillResult {
  done: string[];
  failed: string[];
}

/**
 * 跑一轮补抽。isCancelled 在每本之间看一次：已开始的那本跑完写完再停。
 * 落在 wiki 里（有 rel_path）但现在没有 wiki 根的书先跳过、不记失败——根回来后还读得到。
 */
export async function runPdfPagesBackfill(
  root: string | null,
  isCancelled: () => boolean = () => false,
): Promise<BackfillResult> {
  const result: BackfillResult = { done: [], failed: [] };
  if (!isDesktop()) return result;
  const db = await getDb();
  const pending = await db.select<PendingPdfRow[]>(PENDING_SQL);
  if (pending.length === 0) return result;
  const { PdfParser } = await import('./parsers/pdf');
  const parser = new PdfParser();

  for (const row of pending) {
    if (isCancelled()) break;
    if (row.rel_path && !root) continue;
    // 选书之后这本可能刚被导入流程写过（或已删），再看一眼
    const still = await db.select<Array<{ n: number }>>(
      'SELECT COUNT(*) AS n FROM books b WHERE id = ? AND NOT EXISTS (SELECT 1 FROM book_pages p WHERE p.book_id = b.id)',
      [row.id],
    );
    if (!Number(still[0]?.n)) continue;

    const path = resolveBookPath({ format: 'pdf', filePath: row.file_path, relPath: row.rel_path }, root);
    let pages: Array<{ page: number; text: string }> | undefined;
    try {
      pages = (await parser.deepParse({ type: 'path', path })).pages;
    } catch (err) {
      console.warn('[pdfPagesBackfill] parse', row.id, err);
    }
    try {
      if (pages?.length) {
        await saveBookPages(row.id, pages);
        result.done.push(row.id);
        // 逐页文字有了，给助手读的文字版跟着生成（扫描版由主进程跳过）
        if (row.rel_path) await refreshBookText({ id: row.id, format: 'pdf', filePath: row.file_path, relPath: row.rel_path });
      } else {
        await executeBatchAtomic(bookPagesFailedStatements(row.id));
        result.failed.push(row.id);
      }
    } catch (err) {
      // 写库失败不记哨兵：不是这本书的问题，下次启动再来
      console.warn('[pdfPagesBackfill] write', row.id, err);
    }
  }
  return result;
}

/** 启动补抽：wiki 根读完后延迟 BACKFILL_DELAY_MS 开始。返回的函数取消（还没开始就不开始，跑着就在下一本前停） */
export function startPdfPagesBackfill(delayMs = BACKFILL_DELAY_MS): () => void {
  if (!isDesktop()) return () => {};
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;

  const schedule = () => {
    unsubscribe?.();
    unsubscribe = null;
    timer = setTimeout(() => {
      timer = null;
      if (cancelled) return;
      void runPdfPagesBackfill(useWikiStore.getState().root, () => cancelled)
        .catch(err => console.warn('[pdfPagesBackfill]', err));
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
