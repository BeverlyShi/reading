/**
 * useBookImportPipeline.ts
 * 导入流水线编排 Hook
 *
 * 阶段一（主线程）：epub.js spine 遍历 → 句子预标注 → 语义分块 → 写 SQLite sentences/chunks 表
 * 向量化：SiliconFlow embedding 挂载（RAG 语义检索依赖：AI 对话引用、画布关系推荐）
 *
 * 历史：原两阶段流水线的阶段二（脑图节点 AI 生成）已随脑图功能整体移除（BEV-193）。
 */

import { useEffect, useCallback } from 'react';
import { toast } from 'sonner';
import { isTauri } from '../services/env';
import { annotateAllChapters, annotateChapterUnits } from '../services/sentenceExtractor';
import { extractChapters } from '../services/deepParse/chapterExtractor';
import {
  getSiliconflowKey,
  createEmbeddingMounter,
  backfillBookEmbeddings,
  EMBEDDING_MODEL,
} from '../services/embeddingService';
import {
  getMmBookStatus,
  markPhase1Done,
  updateEmbeddingStatus,
  setBookStatusError,
} from '../services/bookAnalysisService';
import type { Book } from '../types/book';
import type { EmbeddingStatus } from '../types/mindmap';

// 超大书籍字数阈值
const LARGE_BOOK_CHAR_THRESHOLD = 500_000;

// BEV-216：phase1 防重——改为模块级 Set（防 hook 重建后同书双跑）
const phase1Running = new Set<string>();

function resolveEmbeddingStatus(apiKey: string, fail: number): { status: EmbeddingStatus; model: string | null } {
  if (!apiKey) return { status: 'skipped', model: null };
  return {
    status: fail > 0 ? 'partial' : 'done',
    model: EMBEDDING_MODEL,
  };
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useBookImportPipeline(
  book: Book | null,
  getBook: () => any,
  /** epub.js 是否已加载完成，必须为 true 才能调用 getBook() */
  epubReady: boolean,
) {
  // ── 阶段一：句子预标注 + 语义分块 ───────────────────────────────────────

  const runPhase1 = useCallback(async (bookId: string) => {
    if (phase1Running.has(bookId)) return;
    phase1Running.add(bookId);

    // 向量化挂载（BEV-40）：取 key（硬编码在 Rust），无 key 则挂载器内部静默跳过
    const embedKey = await getSiliconflowKey();
    const embedMounter = createEmbeddingMounter(embedKey);

    const progressCb = (progress: { done: number; total: number; chapterHref: string; charCount: number; chunkCount: number }) => {
      if (progress.chunkCount > 0) {
        console.debug(
          `[Phase1] ${progress.chapterHref}：${progress.charCount} 字，${progress.chunkCount} 个段落组`,
        );
      }
    };

    try {
      if (book!.format === 'epub') {
        const epubBook = getBook();
        if (!epubBook) return;
        await annotateAllChapters(
          epubBook, book!, bookId,
          progressCb,
          (chunks) => embedMounter.mountChapter(chunks),
        );
      } else {
        // PDF / Article：从 chapterExtractor 获取 ChapterUnit[]，走纯文本路径
        const units = await extractChapters(book!);
        if (units.length === 0) {
          throw new Error(`${book!.format === 'pdf' ? 'PDF' : '文章'}无可解析正文，无法建立语义索引`);
        }
        await annotateChapterUnits(
          units, bookId,
          progressCb,
          (chunks) => embedMounter.mountChapter(chunks),
        );
      }
      // 分块完成即标记 phase1，不等向量化（向量化失败不影响分块主流程）
      await markPhase1Done(bookId);

      // 仅为兜错 + 汇总日志：等后台向量化收尾（BEV-46：成功 info / 有失败 warn）
      const embedCounters = await embedMounter.finish();
      const embeddingStatus = resolveEmbeddingStatus(embedKey, embedCounters.fail);
      await updateEmbeddingStatus(bookId, embeddingStatus.status, embeddingStatus.model);
      if (!embedKey) {
        console.info('[embedding] 未配置 siliconflow key，已跳过向量化');
      } else if (embedCounters.fail > 0) {
        console.warn(
          `[embedding] 向量化完成：成功 ${embedCounters.ok} / 失败 ${embedCounters.fail} 个 chunk`,
        );
      } else {
        console.info(`[embedding] 向量化完成：成功 ${embedCounters.ok} 个 chunk`);
      }
    } catch (err) {
      console.error('[useBookImportPipeline] 阶段一失败:', err);
      await setBookStatusError(bookId, String(err));
    } finally {
      phase1Running.delete(bookId);
    }
  }, [book, getBook]);

  // ── 缺失 embedding 补偿（BEV-44）：后台补跑，不阻塞阅读、失败静默 ──────────

  const runBackfill = useCallback(async (bookId: string) => {
    try {
      const status = await getMmBookStatus(bookId);
      if (status?.embeddingStatus === 'done' && status.embeddingModel === EMBEDDING_MODEL) return;

      const key = await getSiliconflowKey();
      if (!key) {
        await updateEmbeddingStatus(bookId, 'skipped', null);
        return;
      }

      const r = await backfillBookEmbeddings(bookId, key);
      if (r === null) return; // 无 key，跳过
      const embeddingStatus = resolveEmbeddingStatus(key, r.fail);
      await updateEmbeddingStatus(bookId, embeddingStatus.status, embeddingStatus.model);
      if (r.ok === 0 && r.fail === 0) return; // 无缺失，静默
      if (r.fail > 0) {
        console.warn(`[embedding] 补跑完成：成功 ${r.ok} / 失败 ${r.fail} 个 chunk`);
      } else {
        console.info(`[embedding] 补跑完成：补齐 ${r.ok} 个 chunk`);
      }
    } catch (e) {
      console.warn('[embedding] 补跑异常:', e);
    }
  }, []);

  // ── 主入口 ────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!book?.id || !isTauri()) return;
    // EPUB：等 epubjs 渲染器就绪。PDF / Article：挂载后直接开始。
    if (book.format === 'epub' && !epubReady) return;

    let cancelled = false;

    const run = async () => {
      const bookId = book.id;

      const status = await getMmBookStatus(bookId);

      if (!status || !status.phase1Done) {
        // 超大书籍提示（需求 3.3 节）
        if (book.totalChars && book.totalChars > LARGE_BOOK_CHAR_THRESHOLD) {
          toast.info(
            `这是一本大型书籍（约 ${Math.round(book.totalChars / 10_000)} 万字），` +
            `语义索引预计需要较长时间，处理过程中不影响正常阅读。`,
            { duration: 6000 },
          );
        }
        if (!cancelled) await runPhase1(bookId);
      }

      if (cancelled) return;
      const updatedStatus = await getMmBookStatus(bookId);

      // BEV-44 补偿：phase1 完成后后台补跑缺失 embedding（不 await，不阻塞阅读）
      if (updatedStatus?.phase1Done) {
        void runBackfill(bookId);
      }
    };

    run().catch(console.error);

    return () => {
      cancelled = true;
      phase1Running.delete(book.id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id, epubReady]);
}
