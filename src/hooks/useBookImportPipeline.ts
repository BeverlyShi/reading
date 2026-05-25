/**
 * useBookImportPipeline.ts
 * 两阶段流水线编排 Hook（替换 useMindmapCollector）
 *
 * 阶段一（主线程）：epub.js spine 遍历 → 句子预标注 → 写 SQLite sentences 表
 * 阶段二（主线程）：读取句子 → 分块 → DeepSeek（appFetch）→ 写 mm_nodes
 *
 * ⚠️ 阶段二从 Web Worker 迁回主线程：
 * Tauri/WKWebView 对 Worker 内的原生 fetch() 外网请求静默拦截（无报错，永远挂起）。
 * appFetch（tauri-plugin-http 走 Rust 层）可以访问外网，但只在主线程可用。
 * 异步 API 调用不阻塞 UI（React 在 await 间让出控制权），无需 Worker 隔离。
 */

import { useEffect, useRef, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { isTauri } from '../services/env';
import { getApiKey } from '../services/translationService';
import { annotateAllChapters } from '../services/sentenceExtractor';
import {
  splitChunksIntoGroups,
  buildAccumulativeFirstPrompt,
  buildAccumulativeIncrementalPrompt,
  parseAccumulativeResponse,
  accumulatedToAiResponse,
  formatAccumulatedForSummary,
  parseChapterResponseV2,
  callDeepSeekMain,
} from '../services/mindmapAiServiceV2';
import type { AccumulatedStructure } from '../types/mindmap';
import {
  getMmBookStatus,
  markPhase1Done,
  getAnnotatedChapterHrefs,
  getChunksForProcessing,
  updateChapterExtractionStatus,
  setBookStatusError,
  resetStuckProcessingChapters,
  getChapterNodeSummary,
} from '../services/mindmapServiceV2';
import { useMindmapStore } from '../stores/mindmapStore';
import type { Book, TocItem } from '../types/book';
import type { NewMindmapNode } from '../types/mindmap';

// 超大书籍字数阈值
const LARGE_BOOK_CHAR_THRESHOLD = 500_000;

// 短章节阈值：低于此字数视为辅助性内容（版权页、附录标题等），跳过 AI 分析
const MIN_CHAPTER_CHARS = 1000;

// 单批最大字数
const MAX_BATCH_CHARS = 6000;

// ── TOC → Map<href, title> ────────────────────────────────────────────────────

function buildTocTitleMap(toc: TocItem[]): Map<string, string> {
  const map = new Map<string, string>();
  function traverse(items: TocItem[]) {
    for (const item of items) {
      map.set(item.href, item.label);
      if (item.subitems?.length) traverse(item.subitems);
    }
  }
  traverse(toc);
  return map;
}

function makeRootNodeId(bookId: string): string {
  return `root_${bookId}`;
}

// ── 摘要链 ────────────────────────────────────────────────────────────────────

const SUMMARY_WINDOW = 5;
const SUMMARY_MAX_CHARS = 600;

interface SummaryEntry { title: string; summary: string }

function buildSummaryChain(entries: SummaryEntry[]): string {
  if (entries.length === 0) return '';
  return entries
    .map((e, i) => `第${i + 1}章《${e.title}》摘要：${e.summary}`)
    .join('\n\n');
}

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useBookImportPipeline(
  book: Book | null,
  getBook: () => any,
  /** epub.js 是否已加载完成，必须为 true 才能调用 getBook() */
  epubReady: boolean,
) {
  const phase1RunningRef = useRef(false);
  const phase2RunningRef = useRef(false);
  const phase2CancelledRef = useRef(false);

  const {
    setPhase1Progress,
    setPhase2Progress,
    setIsAnalysisRunning,
    mergeChapterNodes,
    setPhase2Done,
  } = useMindmapStore();

  // ── 阶段二：主线程循环（appFetch 调用 DeepSeek）────────────────────────────

  const runPhase2 = useCallback(async (
    bookId: string,
    bookTitle: string,
    bookAuthor: string,
    apiKey: string,
    epubBook: any,
  ) => {
    if (phase2RunningRef.current) return;
    phase2RunningRef.current = true;
    phase2CancelledRef.current = false;
    setIsAnalysisRunning(true);

    try {
      // 确保根节点存在（书名节点）
      const rootNodeId = makeRootNodeId(bookId);
      const storeNodes = useMindmapStore.getState().nodes;
      if (!storeNodes.some((n) => n.id === rootNodeId)) {
        const now = Date.now();
        const rootNode: NewMindmapNode = {
          id: rootNodeId, bookId, parentId: null,
          label: bookTitle, detail: null,
          nodeType: 'root', nodeSource: 'ai',
          chapterRef: null, sortOrder: 0,
          isLocked: true, isDeleted: false,
          createdAt: now, updatedAt: now,
        };
        await invoke('write_mm_analysis_result', {
          bookId, chapterRef: null,
          nodes: [{
            id: rootNode.id, bookId: rootNode.bookId, parentId: rootNode.parentId,
            label: rootNode.label, detail: rootNode.detail,
            nodeType: rootNode.nodeType, nodeSource: rootNode.nodeSource,
            chapterRef: rootNode.chapterRef, sortOrder: rootNode.sortOrder,
            isLocked: rootNode.isLocked, createdAt: rootNode.createdAt,
          }],
          nodeSentences: [],
          phase2Progress: JSON.stringify({ done: 0, total: 0 }),
          phase2Done: false,
        }).catch(console.error);
        mergeChapterNodes([rootNode], []);
      }

      // 读取已标注章节，按 spine 顺序排列
      const tocTitles = buildTocTitleMap(book?.toc ?? []);
      const annotatedHrefs = await getAnnotatedChapterHrefs(bookId);
      if (annotatedHrefs.length === 0) return;

      const spineItems: any[] = epubBook?.spine?.items ?? [];
      const spineOrdered = spineItems
        .map((item: any) => item.href ?? item.canonical ?? '')
        .filter((href: string) => annotatedHrefs.includes(href));
      const orderedHrefs = spineOrdered.length > 0 ? spineOrdered : annotatedHrefs;

      // 重置上次中断时卡在 processing 的章节，确保本次能重新处理
      await resetStuckProcessingChapters(bookId).catch(() => {});

      const chapters = await getChunksForProcessing(bookId, orderedHrefs, tocTitles);
      const total = chapters.length;
      const summaryChain: SummaryEntry[] = [];

      for (let i = 0; i < chapters.length; i++) {
        if (phase2CancelledRef.current) break;

        const chapter = chapters[i];
        const { href, title, chapterChunkId, chunks } = chapter;

        // 无内容的章节跳过
        if (chunks.length === 0) {
          setPhase2Progress({ done: i + 1, total });
          continue;
        }

        // ── 断点续跑：已完成的章节直接重建摘要链，跳过 AI ────────────────────
        if (chapter.extractionStatus === 'done') {
          const summary = await getChapterNodeSummary(bookId, href, SUMMARY_MAX_CHARS);
          if (summary) {
            summaryChain.push({ title, summary });
            if (summaryChain.length > SUMMARY_WINDOW) summaryChain.shift();
          }
          setPhase2Progress({ done: i + 1, total });
          continue;
        }

        try {
          // 标记该章为 processing
          await updateChapterExtractionStatus(chapterChunkId, 'processing').catch(() => {});

          // ── 短章节跳过（版权页、附录标题等辅助性内容）──────────────────────
          const totalChars = chunks.reduce((sum, c) => sum + c.text.length, 0);
          if (totalChars < MIN_CHAPTER_CHARS) {
            toast.info(`「${title}」为辅助性内容，暂不生成大纲`, { duration: 3000 });
            await updateChapterExtractionStatus(chapterChunkId, 'done').catch(() => {});
            setPhase2Progress({ done: i + 1, total });
            continue;
          }

          // ── 将整章句子扁平化（整章共享，供章末 parseChapterResponseV2 查表）──
          const allSentences = chunks.flatMap((chunk) =>
            chunk.sentences.map((s) => ({
              id: s.id,
              text: s.text,
              cfiRange: s.cfiRange,
              ordinal: s.ordinal,
              chunkId: chunk.id,
              seqInChunk: s.seqInChunk,
            })),
          );

          // ── 按字数分组（每组 ≤ MAX_BATCH_CHARS 字）──────────────────────────
          const batchGroups = splitChunksIntoGroups(chunks, MAX_BATCH_CHARS);

          // ── 批次循环：分批调用 AI，每批在已有结构上累积 ───────────────────────
          let currentStructure: AccumulatedStructure | null = null;

          for (let bIdx = 0; bIdx < batchGroups.length; bIdx++) {
            if (phase2CancelledRef.current) break;

            const group = batchGroups[bIdx];
            const chunksForPrompt = group.map((chunk) => ({
              chunkId: chunk.id,
              sentences: chunk.sentences.map((s) => ({
                seqInChunk: s.seqInChunk,
                text: s.text,
              })),
            }));

            // ✅ 使用 appFetch（走 Rust 层，绕过 WKWebView 网络限制）
            const prompt =
              currentStructure === null
                ? buildAccumulativeFirstPrompt(
                    bookTitle, bookAuthor, title,
                    buildSummaryChain(summaryChain),
                    chunksForPrompt,
                    batchGroups.length,
                  )
                : buildAccumulativeIncrementalPrompt(
                    bookTitle, bookAuthor, title,
                    chunksForPrompt,
                    currentStructure,
                    { batchIndex: bIdx, totalBatches: batchGroups.length },
                  );

            try {
              const raw = await callDeepSeekMain(prompt, apiKey);
              if (raw && !phase2CancelledRef.current) {
                const parsed = parseAccumulativeResponse(raw);
                if (parsed) {
                  currentStructure = parsed; // 完整结构覆盖
                }
                // parsed 为 null → 保留上次 currentStructure（降级，覆盖率可能不完整但不中断）
              }
            } catch (batchErr) {
              // 第一批失败：currentStructure 仍为 null，章末会跳过写库
              // 中间批次失败：保留现有 currentStructure，继续下一批
              console.warn(
                `[useBookImportPipeline] ${href} 批次 ${bIdx + 1}/${batchGroups.length} 失败:`,
                batchErr,
              );
            }

            // 批次间短暂延迟，避免 API 限流（最后一批不等待）
            if (!phase2CancelledRef.current && bIdx < batchGroups.length - 1) {
              await new Promise((r) => setTimeout(r, 200));
            }
          }

          // ── 章末处理：累积结构 → 节点树 → 写库 ──────────────────────────────
          if (currentStructure !== null && !phase2CancelledRef.current) {
            const { nodes, nodeSentences } = parseChapterResponseV2(
              accumulatedToAiResponse(currentStructure),
              allSentences,
              bookId,
              href,
              makeRootNodeId(bookId),
            );

            // 摘要链升级：使用结构化论点格式（替代原来的原文拼接）
            summaryChain.push({
              title,
              summary: formatAccumulatedForSummary(currentStructure, SUMMARY_MAX_CHARS),
            });
            if (summaryChain.length > SUMMARY_WINDOW) summaryChain.shift();

            // 标记该章抽取完成
            await updateChapterExtractionStatus(chapterChunkId, 'done').catch(() => {});

            // 写库（路径不变）
            if (nodes.length > 0) {
              await invoke('write_mm_analysis_result', {
                bookId,
                chapterRef: href,
                nodes: nodes.map((n) => ({
                  id: n.id, bookId: n.bookId, parentId: n.parentId,
                  label: n.label, detail: n.detail,
                  nodeType: n.nodeType, nodeSource: n.nodeSource,
                  chapterRef: n.chapterRef, sortOrder: n.sortOrder,
                  isLocked: n.isLocked, createdAt: n.createdAt,
                })),
                nodeSentences,
                phase2Progress: JSON.stringify({ done: i + 1, total }),
                phase2Done: i + 1 >= total,
              });
              mergeChapterNodes(nodes, nodeSentences);
            }
          } else if (currentStructure === null && !phase2CancelledRef.current) {
            // 所有批次均失败
            await updateChapterExtractionStatus(chapterChunkId, 'failed').catch(() => {});
            await setBookStatusError(bookId, `章节 ${href} 所有批次 AI 调用均失败`).catch(() => {});
          }

          setPhase2Progress({ done: i + 1, total });
        } catch (err) {
          console.warn('[useBookImportPipeline] 章节处理错误:', href, err);
          await updateChapterExtractionStatus(chapterChunkId, 'failed').catch(() => {});
          await setBookStatusError(bookId, String(err)).catch(() => {});
          // 单章失败不中断，继续下一章
        }

        // 章节间短暂延迟，避免 API 限流
        if (!phase2CancelledRef.current && i < chapters.length - 1) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }

      if (!phase2CancelledRef.current) {
        setPhase2Done();
      }
    } finally {
      setIsAnalysisRunning(false);
      phase2RunningRef.current = false;
    }
  }, [book, mergeChapterNodes, setPhase2Done, setIsAnalysisRunning, setPhase2Progress]);

  // ── 阶段一：句子预标注 + 语义分块 ───────────────────────────────────────

  const runPhase1 = useCallback(async (bookId: string) => {
    if (phase1RunningRef.current) return;
    phase1RunningRef.current = true;

    const epubBook = getBook();
    if (!epubBook) {
      phase1RunningRef.current = false;
      return;
    }

    try {
      await annotateAllChapters(
        epubBook, book!, bookId,
        (progress) => {
          setPhase1Progress({ done: progress.done, total: progress.total });
          // 可在此打印分块信息（调试用）
          if (progress.chunkCount > 0) {
            console.debug(
              `[Phase1] ${progress.chapterHref}：${progress.charCount} 字，${progress.chunkCount} 个段落组`,
            );
          }
        },
      );
      await markPhase1Done(bookId);
    } catch (err) {
      console.error('[useBookImportPipeline] 阶段一失败:', err);
      await setBookStatusError(bookId, String(err));
    } finally {
      phase1RunningRef.current = false;
    }
  }, [book, getBook, setPhase1Progress]);

  // ── 主入口 ────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!book?.id || !isTauri() || !epubReady) return;

    let cancelled = false;

    const run = async () => {
      const bookId = book.id;

      // 使用统一读取函数（Keychain 优先，SQLite 兜底）
      const apiKey = await getApiKey().catch(() => '');

      const status = await getMmBookStatus(bookId);

      if (!status || !status.phase1Done) {
        // 超大书籍提示（需求 3.3 节）
        if (book.totalChars && book.totalChars > LARGE_BOOK_CHAR_THRESHOLD) {
          toast.info(
            `这是一本大型书籍（约 ${Math.round(book.totalChars / 10_000)} 万字），` +
            `AI 分析预计需要较长时间，处理过程中不影响正常阅读。`,
            { duration: 6000 },
          );
        }
        if (!cancelled) await runPhase1(bookId);
      }

      if (!cancelled && apiKey) {
        const updatedStatus = await getMmBookStatus(bookId);
        if (updatedStatus?.phase1Done && !updatedStatus.phase2Done) {
          const epubBook = getBook();
          if (epubBook) {
            await runPhase2(bookId, book.title, book.author ?? '', apiKey, epubBook);
          }
        }
      }
    };

    run().catch(console.error);

    return () => {
      cancelled = true;
      phase2CancelledRef.current = true;
      phase1RunningRef.current = false;
      phase2RunningRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id, epubReady]);
}
