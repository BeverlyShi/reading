/**
 * chunkingService.ts
 * 语义分块：将已加载的 spine item DOM 分割为段落组块（paragraph_chunks）
 *
 * 两级分块策略（需求文档第六章）：
 * - 章节块（chapter_chunk）：每章一条，超大章节（>20000 字）内部再拆
 * - 段落组块（paragraph_chunk）：
 *   · 硬边界（最高优先级）：h2/h3 标签
 *   · 长度边界（兜底）：累积字数超过 maxChunkChars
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
 * 将章节 DOM 中已提取的句子分组为段落组块
 *
 * 算法：
 * 1. 遍历 doc.body 直接子元素
 * 2. 遇到 h2/h3 → 触发硬边界，结束当前 chunk，开始新 chunk
 * 3. 每个 chunk 内，把落在该 DOM 区间的句子累积进来
 * 4. 累积字数超过 maxChunkChars → 触发长度边界，切分新 chunk
 * 5. 给每个句子回填 chunkId 和 seqInChunk
 *
 * @param doc           已加载的章节 Document
 * @param sentences     extractSentencesFromItem 产出的句子列表（顺序与 DOM 一致）
 * @param bookId        书籍 ID
 * @param chapterChunkId  所属 chapter_chunk 的 ID
 * @returns { paragraphChunks, annotatedSentences }
 */
export function buildParagraphChunks(
  doc: Document,
  sentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  const paragraphChunks: ParagraphChunk[] = [];
  // 深拷贝句子，避免修改原数组
  const annotatedSentences: Sentence[] = sentences.map((s) => ({ ...s }));

  if (!doc.body || annotatedSentences.length === 0) {
    // 无内容：整章作为一个 chunk
    return buildFallbackChunk(annotatedSentences, bookId, chapterChunkId, paragraphChunks);
  }

  // 按 DOM 树顺序确定每个句子所属的"段落区间"
  // 策略：先遍历 body 的直接子元素，记录每个 h2/h3 的位置作为边界
  // 然后把句子按 ordinal（提取顺序）划分到各区间

  const sections = detectSections(doc, annotatedSentences.length);

  // 把句子按 ordinal 顺序分配到 sections
  let sentenceIndex = 0;
  let chunkSeq = 0;

  for (let sectionIdx = 0; sectionIdx < sections.length; sectionIdx++) {
    const section = sections[sectionIdx];
    // 收集属于这个 section 的句子（按 ordinal 范围）
    const sectionSentences: Sentence[] = [];

    while (
      sentenceIndex < annotatedSentences.length &&
      annotatedSentences[sentenceIndex].ordinal < section.endOrdinal
    ) {
      sectionSentences.push(annotatedSentences[sentenceIndex]);
      sentenceIndex++;
    }

    if (sectionSentences.length === 0) continue;

    // 在 section 内按 maxChunkChars 切分
    let chunkSentences: Sentence[] = [];
    let chunkCharCount = 0;

    for (const sentence of sectionSentences) {
      const sentLen = sentence.text.length;

      // 长度边界：当前 chunk 超限，先提交
      if (chunkSentences.length > 0 && chunkCharCount + sentLen > CHUNK_CONFIG.maxChunkChars) {
        paragraphChunks.push(
          buildChunkRecord(chunkSentences, bookId, chapterChunkId, chunkSeq, annotatedSentences),
        );
        chunkSeq++;
        chunkSentences = [];
        chunkCharCount = 0;
      }

      chunkSentences.push(sentence);
      chunkCharCount += sentLen;
    }

    // 提交 section 最后的 chunk（硬边界结束时也提交）
    if (chunkSentences.length > 0) {
      paragraphChunks.push(
        buildChunkRecord(chunkSentences, bookId, chapterChunkId, chunkSeq, annotatedSentences),
      );
      chunkSeq++;
    }
  }

  // 处理漏掉的尾部句子（可能 DOM 遍历没覆盖到）
  while (sentenceIndex < annotatedSentences.length) {
    const remaining: Sentence[] = [];
    let charCount = 0;
    while (sentenceIndex < annotatedSentences.length) {
      const s = annotatedSentences[sentenceIndex];
      if (remaining.length > 0 && charCount + s.text.length > CHUNK_CONFIG.maxChunkChars) {
        paragraphChunks.push(
          buildChunkRecord(remaining, bookId, chapterChunkId, chunkSeq, annotatedSentences),
        );
        chunkSeq++;
        remaining.length = 0;
        charCount = 0;
      }
      remaining.push(s);
      charCount += s.text.length;
      sentenceIndex++;
    }
    if (remaining.length > 0) {
      paragraphChunks.push(
        buildChunkRecord(remaining, bookId, chapterChunkId, chunkSeq, annotatedSentences),
      );
      chunkSeq++;
    }
  }

  // 如果最终没有产出任何 chunk（极端情况），fallback
  if (paragraphChunks.length === 0) {
    return buildFallbackChunk(annotatedSentences, bookId, chapterChunkId, paragraphChunks);
  }

  return { paragraphChunks, annotatedSentences };
}

// ── 内部工具 ──────────────────────────────────────────────────────────────────

export interface DomSection {
  /** 该 section 结束时对应的句子 ordinal（不含），用于切分句子 */
  endOrdinal: number;
  /** section 的文本字数估算 */
  charCount: number;
}

interface TextSection {
  endOrdinal: number;
}

/**
 * 递归遍历 DOM 树检测 h2/h3 硬边界，
 * 返回各段的大致结束 ordinal（基于字符位置估算）。
 *
 * 策略：按文档顺序递归遍历所有节点，累计文本字数，
 * 遇到 h2/h3 即提交当前 section（支持任意嵌套层级）。
 * 最后按字数占比把总句子数分配给各 section。
 */
export function detectSections(doc: Document, totalSentences: number): DomSection[] {
  const body = doc.body;
  if (!body) return [{ endOrdinal: Number.MAX_SAFE_INTEGER, charCount: 0 }];

  let currentSectionChars = 0;
  let totalChars = 0;

  // 递归遍历，按文档顺序累计字数，h2/h3 触发 section 切分
  const sectionCharCounts: number[] = [];

  function walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      currentSectionChars += (node.textContent ?? '').replace(/\s+/g, '').length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName?.toLowerCase();
    if (tag === 'h2' || tag === 'h3') {
      // 硬边界：仅当有累积字数时才提交（避免首个元素即为标题时产生幽灵 section）
      if (currentSectionChars > 0) {
        sectionCharCounts.push(currentSectionChars);
        totalChars += currentSectionChars;
        currentSectionChars = 0;
      }
      // 标题文本计入新 section
      currentSectionChars += (node.textContent ?? '').replace(/\s+/g, '').length;
      return;
    }
    // 递归进入子元素（支持任意嵌套层级的 h2/h3）
    for (const child of Array.from(node.childNodes)) {
      walk(child);
    }
  }
  walk(body);
  // 最后一个 section
  sectionCharCounts.push(currentSectionChars);
  totalChars += currentSectionChars;

  if (totalChars === 0 || sectionCharCounts.length === 0) {
    return [{ endOrdinal: Number.MAX_SAFE_INTEGER, charCount: 0 }];
  }

  // 按字数比例推算每个 section 的 endOrdinal（这是近似值）
  // 实际句子分配以 ordinal 为准，DOM 节点和句子的关系通过顺序推断
  const sections: DomSection[] = [];
  let cumulativeRatio = 0;
  for (let i = 0; i < sectionCharCounts.length; i++) {
    cumulativeRatio += sectionCharCounts[i] / totalChars;
    const rawEnd = Math.round(cumulativeRatio * totalSentences);
    // 确保 endOrdinal 严格递增，防止相邻 section 因舍入映射到同一 ordinal
    const minEnd = i === 0 ? 1 : sections[i - 1].endOrdinal + 1;
    sections.push({
      endOrdinal: i === sectionCharCounts.length - 1
        ? Number.MAX_SAFE_INTEGER
        : Math.max(rawEnd, minEnd), // 按字数占比映射到句子 ordinal，防舍入吞句
      charCount: sectionCharCounts[i],
    });
  }

  return sections;
}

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
  };
}

/**
 * 纯文本路径（PDF / Article）：无 DOM，优先识别标题行作为边界，再按长度切分。
 * 调用方传入 extractSentencesFromText 产出的句子列表即可。
 */
export function buildParagraphChunksFromText(
  sentences: Sentence[],
  bookId: string,
  chapterChunkId: string,
  rawText?: string,
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  const annotated = sentences.map((s) => ({ ...s }));
  const sections = rawText ? detectTextSections(rawText, annotated) : [];
  if (sections.length === 0) {
    return buildFallbackChunk(annotated, bookId, chapterChunkId, []);
  }
  return buildChunksFromSections(annotated, sections, bookId, chapterChunkId);
}

function detectTextSections(rawText: string, sentences: Sentence[]): TextSection[] {
  if (sentences.length === 0) return [];

  const sentenceOffsets = mapSentenceOffsets(rawText, sentences);
  const headingOffsets = rawText
    .split(/\r?\n/)
    .reduce<{ offset: number; line: string }[]>((acc, line, _idx, lines) => {
      const offset = lines.slice(0, acc.length).join('\n').length + (acc.length > 0 ? 1 : 0);
      acc.push({ offset, line });
      return acc;
    }, [])
    .filter(({ line }) => isTextHeadingLine(line))
    .map(({ offset }) => offset);

  if (headingOffsets.length === 0) return [];

  const endOrdinals: number[] = [];
  for (const headingOffset of headingOffsets) {
    const firstSentenceIdx = sentenceOffsets.findIndex((offset) => offset >= headingOffset);
    if (firstSentenceIdx > 0) endOrdinals.push(firstSentenceIdx);
  }

  const uniqueEnds = [...new Set(endOrdinals)].sort((a, b) => a - b);
  if (uniqueEnds.length === 0) return [];
  return [
    ...uniqueEnds.map((endOrdinal) => ({ endOrdinal })),
    { endOrdinal: Number.MAX_SAFE_INTEGER },
  ];
}

function mapSentenceOffsets(rawText: string, sentences: Sentence[]): number[] {
  const offsets: number[] = [];
  let cursor = 0;
  for (const sentence of sentences) {
    const found = rawText.indexOf(sentence.text, cursor);
    const offset = found >= 0 ? found : cursor;
    offsets.push(offset);
    cursor = offset + sentence.text.length;
  }
  return offsets;
}

function isTextHeadingLine(line: string): boolean {
  const text = line.trim();
  if (!text) return false;
  if (/^\s{0,3}#{1,3}\s+\S/.test(line)) return true;
  if (/[。！？!?；;,.，、：:]$/.test(text)) return false;
  const plain = text.replace(/^#{1,3}\s+/, '').trim();
  if (plain.length === 0 || plain.length > 40) return false;
  if (/^[A-Z][A-Z0-9\s'’&:,-]{2,}$/.test(plain) && /[A-Z]/.test(plain)) return true;
  return plain.length <= 24 && !/\s{2,}/.test(plain);
}

function buildChunksFromSections(
  annotatedSentences: Sentence[],
  sections: TextSection[],
  bookId: string,
  chapterChunkId: string,
): { paragraphChunks: ParagraphChunk[]; annotatedSentences: Sentence[] } {
  const paragraphChunks: ParagraphChunk[] = [];
  let sentenceIndex = 0;
  let chunkSeq = 0;

  for (const section of sections) {
    let batch: Sentence[] = [];
    let batchChars = 0;

    while (
      sentenceIndex < annotatedSentences.length &&
      annotatedSentences[sentenceIndex].ordinal < section.endOrdinal
    ) {
      const sentence = annotatedSentences[sentenceIndex];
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
      sentenceIndex++;
    }

    if (batch.length > 0) {
      paragraphChunks.push(
        buildChunkRecord(batch, bookId, chapterChunkId, chunkSeq, annotatedSentences),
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
