/**
 * sentenceExtractor.ts
 * 阶段一：遍历 epub spine，对每章用 TreeWalker 断句 + 语义分块，写入 SQLite
 *
 * 关键约束：
 * - 必须在主线程执行（需要 epubjs Section 的 DOM API：item.document / item.cfiFromRange）
 * - 使用 item.load() / item.unload() 模式，不依赖 rendition，不打扰用户阅读
 * - 每章调用 buildParagraphChunks 产出 paragraph_chunks，句子附带 chunkId / seqInChunk
 * - 通过 Rust 命令 write_chapter_phase1 原子写入三层数据
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { isBeforeFirstContent } from '../utils/epubContentUtils';
import { normalizeHref } from '../utils/hrefUtils';
import {
  buildParagraphChunks,
  buildParagraphChunksFromText,
  estimateCharCount,
  isChapterTooShort,
  makeChapterChunkId,
} from './chunkingService';
import type { ChapterUnit } from './deepParse/chapterExtractor';
import type { Book } from '../types/book';
import type { ParagraphChunk, Sentence } from '../types/mindmap';

// ── 断句正则 ─────────────────────────────────────────────────────────────────
// 匹配以中英文句末标点结尾的句子，或以两个换行符分隔的段落
const SENTENCE_PATTERN = /[^。！？.!?\n\r]+[。！？.!?]+/g;
const MIN_SENTENCE_LEN = 10;  // 少于此字符数的片段跳过

// ── 核心：从单个已 load 的 spine item 提取句子 ─────────────────────────────

function extractSentencesFromItem(
  item: any,   // epubjs Section（已 load）
  bookId: string,
  chapterHref: string,
): Sentence[] {
  const doc: Document | null = item.document ?? null;
  if (!doc || !doc.body) return [];

  const sentences: Sentence[] = [];
  const now = Date.now();

  const walker = doc.createTreeWalker(
    doc.body,
    NodeFilter.SHOW_TEXT,
    null,
  );

  let textNode: Text | null;
  let globalOffset = 0;

  while ((textNode = walker.nextNode() as Text | null)) {
    const text = textNode.textContent ?? '';
    if (!text.trim()) {
      globalOffset += text.length;
      continue;
    }

    // 重置正则状态
    SENTENCE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = SENTENCE_PATTERN.exec(text)) !== null) {
      const sentenceText = match[0].trim();
      if (sentenceText.length < MIN_SENTENCE_LEN) continue;

      try {
        const range = doc.createRange();
        range.setStart(textNode, match.index);
        range.setEnd(textNode, match.index + match[0].length);

        // Section.cfiFromRange(range) 返回 range CFI 字符串
        // 格式: epubcfi(/6/4[ch001]!/4/2/1:0,/4/2/1:42)
        const cfiRange: string = item.cfiFromRange(range);
        if (!cfiRange) continue;

        sentences.push({
          id: `${bookId.slice(0, 8)}_${normalizeHref(chapterHref)}_s${sentences.length + 1}`,
          bookId,
          chapterHref,
          ordinal: sentences.length,
          text: sentenceText,
          cfiRange,
          createdAt: now,
          chunkId: null,    // 由 buildParagraphChunks 回填
          seqInChunk: null, // 由 buildParagraphChunks 回填
        });
      } catch {
        // cfiFromRange 失败（跨节点边界等情况）→ 静默跳过
        continue;
      }
    }

    globalOffset += text.length;
  }

  return sentences;
}

// ── 公共接口：全书章节预标注 ─────────────────────────────────────────────────

export interface AnnotateProgress {
  done: number;
  total: number;
  chapterHref: string;
  /** 章节字数（0 表示该章被跳过）*/
  charCount: number;
  /** 该章产出的 paragraph_chunk 数量 */
  chunkCount: number;
}

/**
 * 遍历全书 spine，对每章提取句子 + 语义分块，写入 SQLite。
 * 运行期间阅读器正常使用，因为这里用 item.load/unload 而不是 rendition.display。
 *
 * 写入路径：
 *   sentences + paragraph_chunks + chapter_chunks → write_chapter_phase1（Rust 原子事务）
 *
 * @param epubBook   epubjs Book 实例（来自 getBook()）
 * @param book       应用层 Book 元数据（用于 isBeforeFirstContent 判断）
 * @param bookId     书籍 ID
 * @param onProgress 进度回调
 * @param onChapterPersisted 每章三层数据落库成功后回调，传该章的 paragraph_chunks
 *                           （供 BEV-40 挂载向量化；外键要求 chunk 先落库）
 * @returns          成功写入的章节 href 列表（已跳过短章节的不含）
 */
export async function annotateAllChapters(
  epubBook: any,
  book: Book,
  bookId: string,
  onProgress?: (p: AnnotateProgress) => void,
  onChapterPersisted?: (chunks: ParagraphChunk[]) => void,
): Promise<string[]> {
  if (!isTauri()) return [];

  // spine.items 是原始元数据对象（SpineItem），没有 load() 方法
  // 必须通过 spine.get(index) 获取真正的 Section 对象（有 load/unload/cfiFromRange）
  const spineItems: any[] = epubBook?.spine?.items ?? [];
  // 只处理有内容的章节（跳过封面/目录/版权页）
  const contentItems = spineItems.filter(
    (item) => !isBeforeFirstContent(item.href ?? item.canonical ?? '', book, epubBook),
  );

  const total = contentItems.length;
  const processedHrefs: string[] = [];

  // summaryOrder 跨章节累计，用于 chapter_chunk ID 生成和摘要链排序
  let summaryOrder = 0;

  for (let i = 0; i < contentItems.length; i++) {
    const spineItem = contentItems[i];
    const chapterHref: string = spineItem.href ?? spineItem.canonical ?? `chapter_${i}`;

    // 通过 spine.get() 拿到有 load() 方法的 Section 对象
    const item = (epubBook as any).spine.get(spineItem.href ?? spineItem.index ?? i);
    if (!item || typeof item.load !== 'function') {
      console.warn(`[sentenceExtractor] 章节 ${chapterHref} 无法获取 Section，跳过`);
      onProgress?.({ done: i + 1, total, chapterHref, charCount: 0, chunkCount: 0 });
      continue;
    }

    try {
      // 加载章节 DOM（静默，不改变阅读器视图）
      await item.load((epubBook as any).load.bind(epubBook));

      const doc: Document | null = item.document ?? null;

      // ── 章节字数校验（需求 6.2）──────────────────────────────────────────
      const charCount = doc ? estimateCharCount(doc) : 0;
      if (isChapterTooShort(charCount)) {
        console.log(`[sentenceExtractor] 章节 ${chapterHref} 字数 ${charCount} < 最小阈值，跳过`);
        onProgress?.({ done: i + 1, total, chapterHref, charCount, chunkCount: 0 });
        continue;
      }

      // ── 提取句子 ─────────────────────────────────────────────────────────
      const rawSentences = extractSentencesFromItem(item, bookId, chapterHref);
      if (rawSentences.length === 0) {
        onProgress?.({ done: i + 1, total, chapterHref, charCount, chunkCount: 0 });
        continue;
      }

      // ── 语义分块（需求 6.2）──────────────────────────────────────────────
      const chapterChunkId = makeChapterChunkId(bookId, summaryOrder);
      const { paragraphChunks, annotatedSentences } = doc
        ? buildParagraphChunks(doc, rawSentences, bookId, chapterChunkId)
        : { paragraphChunks: [], annotatedSentences: rawSentences };

      // ── 原子写入三层数据 ──────────────────────────────────────────────────
      await invoke('write_chapter_phase1', {
        chapterChunk: {
          id: chapterChunkId,
          bookId,
          chapterHref,
          chapterTitle: null, // 由 useBookImportPipeline 通过 TOC 填充
          charCount,
          cfiStart: annotatedSentences[0]?.cfiRange ?? null,
          cfiEnd: annotatedSentences[annotatedSentences.length - 1]?.cfiRange ?? null,
          summaryOrder,
        },
        paragraphChunks: paragraphChunks.map((pc) => ({
          id: pc.id,
          bookId: pc.bookId,
          chapterChunkId: pc.chapterChunkId,
          text: pc.text,
          charCount: pc.charCount,
          cfiStart: pc.cfiStart,
          cfiEnd: pc.cfiEnd,
          seq: pc.seq,
        })),
        sentences: annotatedSentences.map((s) => ({
          id: s.id,
          bookId: s.bookId,
          chapterHref: s.chapterHref,
          chunkId: s.chunkId,
          seqInChunk: s.seqInChunk,
          ordinal: s.ordinal,
          text: s.text,
          cfiRange: s.cfiRange,
          createdAt: s.createdAt,
        })),
      });

      processedHrefs.push(chapterHref);
      summaryOrder++;
      // 落库成功后挂载向量化（BEV-40）：不在此处 await，由调用方并发编排
      onChapterPersisted?.(paragraphChunks);
      onProgress?.({
        done: i + 1,
        total,
        chapterHref,
        charCount,
        chunkCount: paragraphChunks.length,
      });
    } catch (err) {
      // 单章失败不中断整体流程，继续下一章
      console.warn(`[sentenceExtractor] 章节 ${chapterHref} 提取失败:`, err);
      onProgress?.({ done: i + 1, total, chapterHref, charCount: 0, chunkCount: 0 });
    } finally {
      // 立即释放内存（用局部 item 变量，避免闭包问题）
      try { item.unload?.(); } catch { /* ignore */ }
    }
  }

  return processedHrefs;
}

/**
 * 仅提取单章句子（供测试/验证用，不写库）
 */
export async function annotateChapter(
  epubBook: any,
  bookId: string,
  chapterHref: string,
): Promise<Sentence[]> {
  const spineItems: any[] = epubBook?.spine?.items ?? [];
  const item = spineItems.find(
    (i) => normalizeHref(i.href ?? '') === normalizeHref(chapterHref),
  );
  if (!item) return [];

  try {
    await item.load((epubBook as any).load.bind(epubBook));
    return extractSentencesFromItem(item, bookId, chapterHref);
  } finally {
    try { item.unload(); } catch { /* ignore */ }
  }
}

/**
 * 仅提取单章分块结果（供测试/验证用，不写库）
 */
export async function annotateChapterWithChunks(
  epubBook: any,
  bookId: string,
  chapterHref: string,
  chapterChunkId: string,
): Promise<ReturnType<typeof buildParagraphChunks>> {
  const spineItems: any[] = epubBook?.spine?.items ?? [];
  const item = spineItems.find(
    (i) => normalizeHref(i.href ?? '') === normalizeHref(chapterHref),
  );
  if (!item) return { paragraphChunks: [], annotatedSentences: [] };

  try {
    await item.load((epubBook as any).load.bind(epubBook));
    const sentences = extractSentencesFromItem(item, bookId, chapterHref);
    const doc: Document | null = item.document ?? null;
    if (!doc) return { paragraphChunks: [], annotatedSentences: sentences };
    return buildParagraphChunks(doc, sentences, bookId, chapterChunkId);
  } finally {
    try { item.unload(); } catch { /* ignore */ }
  }
}

// ── 纯文本路径（PDF / Article）───────────────────────────────────────────────

/**
 * 从纯文本中提取句子。
 * - Article（positionRef === 'article'）：按段落（\n\n）拆分，每句 cfiRange = "para:N"
 * - PDF：优先按 pageTexts 逐页拆分，每句 cfiRange = "page:N"
 */
function extractSentencesFromText(
  text: string,
  bookId: string,
  chapterHref: string,
  positionRef: string,
  pageTexts?: ChapterUnit['pageTexts'],
): Sentence[] {
  const sentences: Sentence[] = [];
  const now = Date.now();

  const segments =
    pageTexts && pageTexts.length > 0
      ? pageTexts.map((p) => ({ text: p.text, ref: `page:${p.pageNum}` }))
      : positionRef === 'article'
      ? text.split(/\n\n+/).map((t, i) => ({ text: t, ref: `para:${i}` }))
      : [{ text, ref: positionRef }];

  for (const { text: segText, ref } of segments) {
    SENTENCE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = SENTENCE_PATTERN.exec(segText)) !== null) {
      const sentenceText = match[0].trim();
      if (sentenceText.length < MIN_SENTENCE_LEN) continue;
      sentences.push({
        id: `${bookId.slice(0, 8)}_${chapterHref}_s${sentences.length + 1}`,
        bookId,
        chapterHref,
        ordinal: sentences.length,
        text: sentenceText,
        cfiRange: ref,
        createdAt: now,
        chunkId: null,
        seqInChunk: null,
      });
    }
  }

  return sentences;
}

/**
 * 遍历 ChapterUnit[]（PDF / Article），对每章提取句子 + 语义分块，写入 SQLite。
 * 与 annotateAllChapters 的写入路径完全一致（同一个 Rust 命令 write_chapter_phase1）。
 */
export async function annotateChapterUnits(
  units: ChapterUnit[],
  bookId: string,
  onProgress?: (p: AnnotateProgress) => void,
  onChapterPersisted?: (chunks: ParagraphChunk[]) => void,
): Promise<string[]> {
  if (!isTauri()) return [];

  const total = units.length;
  const processedHrefs: string[] = [];
  let summaryOrder = 0;

  for (let i = 0; i < units.length; i++) {
    const { href: chapterHref, text, charCount, positionRef, title, pageTexts } = units[i];

    if (isChapterTooShort(charCount)) {
      console.log(`[sentenceExtractor] 章节 ${chapterHref} 字数 ${charCount} < 最小阈值，跳过`);
      onProgress?.({ done: i + 1, total, chapterHref, charCount, chunkCount: 0 });
      continue;
    }

    const rawSentences = extractSentencesFromText(text, bookId, chapterHref, positionRef, pageTexts);
    if (rawSentences.length === 0) {
      onProgress?.({ done: i + 1, total, chapterHref, charCount, chunkCount: 0 });
      continue;
    }

    const chapterChunkId = makeChapterChunkId(bookId, summaryOrder);
    const { paragraphChunks, annotatedSentences } = buildParagraphChunksFromText(
      rawSentences,
      bookId,
      chapterChunkId,
      text,
    );

    try {
      await invoke('write_chapter_phase1', {
        chapterChunk: {
          id: chapterChunkId,
          bookId,
          chapterHref,
          chapterTitle: title || null,
          charCount,
          cfiStart: annotatedSentences[0]?.cfiRange ?? null,
          cfiEnd: annotatedSentences[annotatedSentences.length - 1]?.cfiRange ?? null,
          summaryOrder,
        },
        paragraphChunks: paragraphChunks.map((pc) => ({
          id: pc.id,
          bookId: pc.bookId,
          chapterChunkId: pc.chapterChunkId,
          text: pc.text,
          charCount: pc.charCount,
          cfiStart: pc.cfiStart,
          cfiEnd: pc.cfiEnd,
          seq: pc.seq,
        })),
        sentences: annotatedSentences.map((s) => ({
          id: s.id,
          bookId: s.bookId,
          chapterHref: s.chapterHref,
          chunkId: s.chunkId,
          seqInChunk: s.seqInChunk,
          ordinal: s.ordinal,
          text: s.text,
          cfiRange: s.cfiRange,
          createdAt: s.createdAt,
        })),
      });

      processedHrefs.push(chapterHref);
      summaryOrder++;
      onChapterPersisted?.(paragraphChunks);
      onProgress?.({
        done: i + 1,
        total,
        chapterHref,
        charCount,
        chunkCount: paragraphChunks.length,
      });
    } catch (err) {
      console.warn(`[sentenceExtractor] 章节 ${chapterHref} 写入失败:`, err);
      onProgress?.({ done: i + 1, total, chapterHref, charCount: 0, chunkCount: 0 });
    }
  }

  return processedHrefs;
}
