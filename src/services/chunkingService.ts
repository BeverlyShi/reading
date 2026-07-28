/**
 * chunkingService.ts
 * 语义分块：将已加载的 spine item DOM 分割为段落组块（paragraph_chunks）
 *
 * 两级分块策略（需求文档第六章）：
 * - 章节块（chapter_chunk）：每章一条，超大章节（>20000 字）内部再拆
 * - 段落组块（paragraph_chunk）：
 *   · 硬边界（最高优先级）：句子提取阶段精确记录的分节边界（h1–h4，见 sentenceExtractor）
 *   · 长度边界（兜底）：累积字数超过 maxChunkChars
 *   · 碎块合并：section 或尾块字数低于 minChunkChars 时并入相邻 chunk
 *
 * 关键约束：必须在主线程执行（需要 DOM），和句子提取在同一 spine 遍历中完成。
 */

import type { ParagraphChunk, Sentence } from '../types/mindmap';

// ── 可配置参数（需求文档 6.3 节）────────────────────────────────────────────

export const CHUNK_CONFIG = {
  /** 少于此字数的章节跳过（前言/致谢等），不发给 AI */
  minChapterChars: 1000,
  /** 超过此字数的章节，内部按长度边界拆成多个 chapter_chunk */
  maxChapterChars: 20_000,
  /** 段落组最大字数（长度边界） */
  maxChunkChars: 1500,
  /** 段落组最小字数：section 或尾块字数低于此值时并入相邻 chunk，避免碎块 */
  minChunkChars: 300,
  /** 摘要链最多保留最近几章 */
  summaryWindowSize: 5,
  /** DeepSeek API 失败最大重试次数 */
  apiRetryCount: 3,
} as const;

// ── ID 生成工具 ────────────────────────────────────────────────────────────────

/**
 * 生成 chapter_chunk ID
 * 格式：cc_${bookId前8位}_${summaryOrder 三位补零}
 */
export function makeChapterChunkId(bookId: string, summaryOrder: number): string {
  return `cc_${bookId.slice(0, 8)}_${String(summaryOrder).padStart(3, '0')}`;
}

/**
 * 生成 paragraph_chunk ID
 * 格式：pc_${chapterChunkId}_${seq 三位补零}
 */
export function makeParagraphChunkId(chapterChunkId: string, seq: number): string {
  return `pc_${chapterChunkId}_${String(seq).padStart(3, '0')}`;
}

/**
 * 生成供 AI 引用的句子引用 key
 * 格式：${paragraphChunkId}_s${seqInChunk}
 * 例如：pc_cc_abcd1234_001_001_s3
 */
export function makeSentenceRefKey(paragraphChunkId: string, seqInChunk: number): string {
  return `${paragraphChunkId}_s${seqInChunk}`;
}

// ── 章节字数工具 ───────────────────────────────────────────────────────────────

/**
 * 估算章节文字数（从已加载的 DOM 中提取）
 * 只统计正文文本节点，不包含标签名
 */
export function estimateCharCount(doc: Document): number {
  return (doc.body?.textContent ?? '').replace(/\s+/g, '').length;
}

export function isChapterTooShort(charCount: number): boolean {
  return charCount < CHUNK_CONFIG.minChapterChars;
}

export function isChapterTooLong(charCount: number): boolean {
  return charCount > CHUNK_CONFIG.maxChapterChars;
}

// ── 核心分块算法 ──────────────────────────────────────────────────────────────

/**
 * 依据句子精确携带的 sectionIndex（分节边界由提取阶段精确记录，见
 * sentenceExtractor.resolveSectionHeadingLevels / isTextHeadingLine）构建段落组块。
 *
 * 算法：
 * 1. 按 sectionIndex 连续分组（硬边界，undefined 视为同一组，即无分节信息时整章一组）
 * 2. section 合并：某 section 总字数 < minChunkChars 时并入前一 section（无前则并入后一）
 * 3. 组内按 maxChunkChars 累积切分（长度边界）
 * 4. 尾块合并：section 内切出 ≥2 块且最后一块 < minChunkChars 时并入前一块（允许超 1500）
 * 5. 给每个句子回填 chunkId 和 seqInChunk
 */
export function buildChunksFromSectionedSentences(
  sentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  const paragraphChunks: ParagraphChunk[] = [];
  const annotatedSentences: Sentence[] = sentences.map((s) => ({ ...s }));

  if (annotatedSentences.length === 0) {
    return { paragraphChunks, annotatedSentences };
  }

  // 1. 按 sectionIndex 连续分组
  const groups: Sentence[][] = [];
  let currentGroup: Sentence[] = [];
  let currentKey: number | undefined;
  for (const sentence of annotatedSentences) {
    if (currentGroup.length > 0 && sentence.sectionIndex !== currentKey) {
      groups.push(currentGroup);
      currentGroup = [];
    }
    currentKey = sentence.sectionIndex;
    currentGroup.push(sentence);
  }
  if (currentGroup.length > 0) groups.push(currentGroup);

  const sectionChars = (group: Sentence[]): number =>
    group.reduce((sum, s) => sum + s.text.length, 0);
  const isShortSection = (group: Sentence[]): boolean =>
    sectionChars(group) < CHUNK_CONFIG.minChunkChars;

  // 2. section 合并：短 section（<minChunkChars）向前并入已累积的上一个 mergedGroup；
  //  若合并后累计仍然过短，继续吸收下一个 section，而不是合并一次就停止判断——否则
  //  连续 3+ 个过短的前置 section（EPUB 扉页/献词/题记各自成节的常见场景）会产出一个
  //  明显低于阈值的碎块（code review #11）。首个 section 过短且无前可并的情况也统一
  //  由这个循环覆盖：mergedGroups 为空时当前 group 直接入列，下一个 group 一来就会
  //  因「上一个已入列的 group 过短」而被并入，等价于原来的"并入下一个"特殊分支。
  const mergedGroups: Sentence[][] = [];
  for (const group of groups) {
    const last = mergedGroups[mergedGroups.length - 1];
    if (last && (isShortSection(last) || isShortSection(group))) {
      mergedGroups[mergedGroups.length - 1] = last.concat(group);
    } else {
      mergedGroups.push(group);
    }
  }

  // 3. & 4. 组内按 maxChunkChars 切分，尾块过短则并回前一块
  let chunkSeq = 0;
  for (const group of mergedGroups) {
    const batches: Sentence[][] = [];
    let batch: Sentence[] = [];
    let batchChars = 0;

    for (const sentence of group) {
      if (batch.length > 0 && batchChars + sentence.text.length > CHUNK_CONFIG.maxChunkChars) {
        batches.push(batch);
        batch = [];
        batchChars = 0;
      }
      batch.push(sentence);
      batchChars += sentence.text.length;
    }
    if (batch.length > 0) batches.push(batch);

    // 尾块合并：本 section 切出 ≥2 块且最后一块过短 → 并入前一块（允许超 maxChunkChars）
    if (batches.length >= 2 && sectionChars(batches[batches.length - 1]) < CHUNK_CONFIG.minChunkChars) {
      const last = batches.pop()!;
      batches[batches.length - 1] = batches[batches.length - 1].concat(last);
    }

    for (const b of batches) {
      paragraphChunks.push(
        buildChunkRecord(b, bookId, chapterChunkId, chunkSeq, annotatedSentences),
      );
      chunkSeq++;
    }
  }

  if (paragraphChunks.length === 0) {
    return buildFallbackChunk(annotatedSentences, bookId, chapterChunkId, paragraphChunks);
  }

  return { paragraphChunks, annotatedSentences };
}

/**
 * EPUB DOM 路径：句子已在提取阶段精确携带 sectionIndex，直接分块。
 * doc 参数保留仅为签名兼容，不再用于边界探测（历史遗留的比例估算已废弃）。
 */
export function buildParagraphChunks(
  _doc: Document,
  sentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  const hasSectionInfo = sentences.some((s) => s.sectionIndex !== undefined);
  if (sentences.length === 0 || !hasSectionInfo) {
    return buildFallbackChunk(sentences.map((s) => ({ ...s })), bookId, chapterChunkId, []);
  }
  return buildChunksFromSectionedSentences(sentences, bookId, chapterChunkId);
}

// ── 内部工具 ──────────────────────────────────────────────────────────────────

/**
 * 根据一组句子构建 ParagraphChunk，并回填 chunkId / seqInChunk 到 annotatedSentences
 */
function buildChunkRecord(
  chunkSentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
  seq: number,
  annotatedSentences: Sentence[],
): ParagraphChunk {
  const chunkId = makeParagraphChunkId(chapterChunkId, seq);
  const text = chunkSentences.map((s) => s.text).join('');
  const charCount = text.replace(/\s+/g, '').length;

  // 回填到 annotatedSentences（找到对应的句子并更新）
  chunkSentences.forEach((s, idx) => {
    const target = annotatedSentences.find((a) => a.id === s.id);
    if (target) {
      target.chunkId = chunkId;
      target.seqInChunk = idx + 1; // 1-based
    }
  });

  return {
    id: chunkId,
    bookId,
    chapterChunkId,
    text,
    charCount,
    cfiStart: chunkSentences[0]?.cfiRange ?? null,
    cfiEnd: chunkSentences[chunkSentences.length - 1]?.cfiRange ?? null,
    seq,
    contextText: null, // 新分块尚未注释；由主题工作台入口后台补齐（BEV-377 第三步）
  };
}

/**
 * 纯文本路径（PDF / Article）：无 DOM，句子已在提取阶段由标题行判定
 * （isTextHeadingLine）精确携带 sectionIndex，直接分块。
 */
export function buildParagraphChunksFromText(
  sentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  const hasSectionInfo = sentences.some((s) => s.sectionIndex !== undefined);
  if (sentences.length === 0 || !hasSectionInfo) {
    return buildFallbackChunk(sentences.map((s) => ({ ...s })), bookId, chapterChunkId, []);
  }
  return buildChunksFromSectionedSentences(sentences, bookId, chapterChunkId);
}

/**
 * 纯文本标题行判定（白名单）：仅认已知的标题惯用写法，避免短对话行等
 * 正文被误判为标题。命中②③④时仍要求 trim 后长度 ≤40 且不以句末标点结尾。
 */
export function isTextHeadingLine(line: string): boolean {
  const text = line.trim();
  if (!text) return false;

  // ① Markdown 风格标题：# / ## / ### + 非空内容
  if (/^\s{0,3}#{1,3}\s+\S/.test(line)) return true;

  if (/[。！？!?；;，,.：:]$/.test(text)) return false;
  if (text.length > 40) return false;

  // ② 中文章节序号：第X章/节/回/部/篇/讲
  if (/^第[一二三四五六七八九十百千0-9]+[章节回部篇讲]/.test(text)) return true;
  // ③ 编号标题：1. / 1.2 / 一、 / （三） / Chapter 12 等
  // code review #9：原正则用 [.、\s] 收尾，"数字+任意空白"即命中，把 "1 准备材料"
  // "12 月的销售额上涨了不少" "5 分钟后取出" 这类数字开头的普通陈述句误判为标题。
  // 收紧为"点/顿号紧跟数字"（不含空格分隔）；"1.2 方法"这类多级编号仍可匹配——
  // 正则回溯会在 "1.2" 内部找到 "1." 这个合法前缀（即便后面跟空格），无需额外分支。
  if (/^\d+(\.\d+)*[.、]/.test(text)) return true;
  if (/^[一二三四五六七八九十]+、/.test(text)) return true;
  if (/^[（(][一二三四五六七八九十0-9]+[）)]/.test(text)) return true;
  if (/^(chapter|part|section)\s+\d+/i.test(text)) return true;
  // ④ 全大写英文短行（含英文单词大写标题，如 CHAPTER TWELVE）
  if (/^[A-Z][A-Z0-9\s'’&:,-]{2,}$/.test(text)) return true;

  return false;
}

/**
 * 降级处理：无 DOM 内容时把所有句子放入一个 chunk
 */
function buildFallbackChunk(
  annotatedSentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
  paragraphChunks: ParagraphChunk[],
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  if (annotatedSentences.length === 0) {
    return { paragraphChunks, annotatedSentences };
  }

  // 按 maxChunkChars 切分
  let chunkSeq = 0;
  let batch: Sentence[] = [];
  let batchChars = 0;

  for (const sentence of annotatedSentences) {
    if (batch.length > 0 && batchChars + sentence.text.length > CHUNK_CONFIG.maxChunkChars) {
      paragraphChunks.push(
        buildChunkRecord(batch, bookId, chapterChunkId, chunkSeq, annotatedSentences),
      );
      chunkSeq++;
      batch = [];
      batchChars = 0;
    }
    batch.push(sentence);
    batchChars += sentence.text.length;
  }
  if (batch.length > 0) {
    paragraphChunks.push(
      buildChunkRecord(batch, bookId, chapterChunkId, chunkSeq, annotatedSentences),
    );
  }

  return { paragraphChunks, annotatedSentences };
}
