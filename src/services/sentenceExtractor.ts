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
import { buildTocTitleMap, lookupChapterTitle } from '../utils/tocTitle';
import {
  buildParagraphChunks,
  buildParagraphChunksFromText,
  estimateCharCount,
  isChapterTooShort,
  isTextHeadingLine,
  isTextListItemLine,
  makeChapterChunkId,
} from './chunkingService';
import type { ChapterUnit } from './deepParse/chapterExtractor';
import type { Book } from '../types/book';
import type { ParagraphChunk, Sentence } from '../types/mindmap';

// ── 断句正则 ─────────────────────────────────────────────────────────────────
// 匹配以中英文句末标点结尾的句子，或以两个换行符分隔的段落
//
// 句末标点用 `*` 而非 `+`：终止符是可选的尾巴，不是准入条件。此前用 `+` 时，一段文本里
// **最后一个不以句末标点收尾的残段会被静默丢弃**——正则匹配不到它，循环直接结束，那段字
// 再也进不了 paragraph_chunks。这不是理论风险：断句是**逐文本节点**跑的（DOM 路径按
// TreeWalker 的 Text 节点、纯文本路径按行），行内元素会把一个自然段切成多个文本节点，于是
// 每个节点尾部的残段都在丢字。The Busy Brain Cure 的
// `Go to the website <a>www.BusyBrainCure.com</a> and take…` 就是典型：
//   节点「… Go to the website 」→ 只匹配到「… right now?」，「Go to the website」丢失；
//   节点「www.BusyBrainCure.com」→ 匹配「www.」「BusyBrainCure.」，「com」丢失。
// 入库文本因此成了 `…right now?www.BusyBrainCure.and take…`，网址被截成
// `www.BusyBrainCure.`——书里给的外部指针拿不到完整地址（见
// docs/agent-v2-检索取证与收口修复主线-20260811.md §2.5）。
// 改 `*` 后残段照常成句，过短的（如「com」）由 mergeShortMatches 并入相邻句，
// 网址重新完整（`BusyBrainCure.` + `com`）。
const SENTENCE_PATTERN = /[^。！？.!?\n\r]+[。！？.!?]*/g;
const MIN_SENTENCE_LEN = 10;  // 少于此字符数的片段并入相邻句（不再丢弃）

// 小数点保护占位符：Unicode 私有使用区字符，正文中几乎不可能出现，
// 且长度为 1，替换前后字符串长度不变，保证正则匹配的 index/length 在原文中仍然有效
const DECIMAL_PLACEHOLDER = '';

/**
 * 把形如 `10.5`、`3.2` 的小数点替换为占位符，避免断句正则把小数点当句子终止符。
 * 覆盖 `->3.2TB/s`、`12.5%` 等同型（只要求「数字.数字」，不关心前后其他字符）。
 */
function protectDecimalPoints(text: string): string {
  return text.replace(/(\d)\.(\d)/g, `$1${DECIMAL_PLACEHOLDER}$2`);
}

// ── 短句合并 ─────────────────────────────────────────────────────────────────

/**
 * 短于 MIN_SENTENCE_LEN 的片段并入相邻句，而不是丢弃：
 * - 优先并入前一句（在同一序列内向后扩展前一句）
 * - 若开头就是短句（没有前一句可并），则并入后一句
 * DOM 路径与纯文本路径共用此逻辑，保证行为一致。
 *
 * code review #8：合并双方 sectionIndex 不同时不合并——新章节标题后紧跟的短句
 * （如「是的。」）不能被吞并进上一节最后一句，否则下游按 sectionIndex 分组时会把
 * 新章节内容错误划进上一章节的 chunk，污染边界。短句宁可单独成句，交给后续
 * minChunkChars 层面的合并处理。
 *
 * C1：同样不得跨 structGroupIndex 合并——结构组（ol/ul/table/blockquote/pre）边界
 * 与 sectionIndex 边界同等对待，避免组外短句被吞并进组内句子（或反之），污染结构组归属。
 *
 * headingBlock：标题元素自身的文本不与正文合并。断句正则把句末标点改为可选后（见
 * SENTENCE_PATTERN），不带句号的标题文本才第一次进入句子流——而标题是「进入时递增
 * currentSection」的，它和其后的正文首句 sectionIndex 相同，光靠 sectionIndex 挡不住：
 * 「下一节标题」+「是的。」会被并成一句。标题本就是块级边界，单列一维不合并。
 */
function mergeShortMatches<
  T extends {
    text: string;
    sectionIndex: number;
    structGroupIndex?: number;
    headingBlock?: boolean;
  },
>(matches: T[], concat: (prev: T, next: T) => T): T[] {
  if (matches.length === 0) return matches;

  const sameGroup = (a: T, b: T) =>
    a.sectionIndex === b.sectionIndex
    && a.structGroupIndex === b.structGroupIndex
    && Boolean(a.headingBlock) === Boolean(b.headingBlock);

  const result: T[] = [];
  for (const m of matches) {
    const prev = result[result.length - 1];
    if (m.text.length < MIN_SENTENCE_LEN && prev && sameGroup(prev, m)) {
      result[result.length - 1] = concat(prev, m);
    } else {
      result.push(m);
    }
  }

  // 开头连续短句：没有前一句可并，向后并入（同样要求同 sectionIndex / structGroupIndex）
  while (
    result.length > 1 &&
    result[0].text.length < MIN_SENTENCE_LEN &&
    sameGroup(result[0], result[1])
  ) {
    const merged = concat(result[0], result[1]);
    result.splice(0, 2, merged);
  }

  return result;
}

// ── 核心：从单个已 load 的 spine item 提取句子 ─────────────────────────────

interface DomMatch {
  startNode: Text;
  startOffset: number;
  endNode: Text;
  endOffset: number;
  text: string;
  /** 该句所属的分节序号（由标题边界元素递增得到） */
  sectionIndex: number;
  /** C1：所属结构组序号（章内自增），不在任何结构组内时为 undefined */
  structGroupIndex?: number;
  /** C1：结构组内的条目序号（li/tr 每遇一个自增；blockquote/pre 恒 0） */
  structItemIndex?: number;
  /** 该句取自标题元素（h1–h4）自身的文本——不与其后正文短句合并，见 mergeShortMatches */
  headingBlock?: boolean;
}

// ── 分节边界探测（h1–h4）────────────────────────────────────────────────────

const SECTION_HEADING_TAGS = ['h1', 'h2', 'h3', 'h4'];

// ── C1 · 结构组边界探测（ol/ul/table/blockquote/pre）────────────────────────

/** 结构组容器标签：只认顶层，已在某组内时遇到嵌套容器不新开组 */
const STRUCT_GROUP_TAGS = new Set(['ol', 'ul', 'table', 'blockquote', 'pre']);
/** 组内条目边界标签：每遇一个 structItemIndex 自增（blockquote/pre 无此类子标签，恒 0） */
const STRUCT_ITEM_TAGS = new Set(['li', 'tr']);

/**
 * 预扫描章节 DOM，判定哪些标题级别（h1–h4）应作为分节硬边界。
 *
 * 规则：某级标题若整章只出现 1 次，且是文档中首个含非空文本的元素
 * （典型的孤立章标题，例如 `<h1>第三章</h1>` 后紧跟正文），则该级不计入边界；
 * 其余在章节中出现过的 h1–h4 级别均计入边界集合。全无 h1–h4 时返回空集。
 */
export function resolveSectionHeadingLevels(doc: Document): Set<string> {
  const body = doc.body;
  if (!body) return new Set();

  const counts: Record<string, number> = { h1: 0, h2: 0, h3: 0, h4: 0 };
  let firstContentTag: string | null = null;
  let firstContentSeen = false;

  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_ELEMENT, null);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (SECTION_HEADING_TAGS.includes(tag)) {
      counts[tag]++;
    }
    if (!firstContentSeen) {
      const hasOwnText = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0,
      );
      if (hasOwnText) {
        firstContentSeen = true;
        firstContentTag = tag;
      }
    }
  }

  const result = new Set<string>();
  for (const tag of SECTION_HEADING_TAGS) {
    if (counts[tag] === 0) continue;
    if (counts[tag] === 1 && tag === firstContentTag) continue; // 孤立章标题，不作为分节边界
    result.add(tag);
  }
  return result;
}

// 导出供单测直接调用（不依赖 Tauri / 真实 epub 环境）
export function extractSentencesFromItem(
  item: any,   // epubjs Section（已 load）
  bookId: string,
  chapterHref: string,
): Sentence[] {
  const doc: Document | null = item.document ?? null;
  if (!doc || !doc.body) return [];

  const boundaryLevels = resolveSectionHeadingLevels(doc);

  const walker = doc.createTreeWalker(
    doc.body,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    null,
  );

  const rawMatches: DomMatch[] = [];
  let currentSection = 0;

  // C1：结构组状态——groupRootEl 非空时表示当前正处于某个顶层结构组内
  let groupRootEl: Element | null = null;
  let groupContainerTag: string | null = null;
  // 当前所处的标题元素（h1–h4），供标题文本打 headingBlock 标记
  let headingEl: Element | null = null;
  let structGroupIndex = -1;    // 章内自增，尚未进组时为 -1（不写入句子）
  let structItemIndex = 0;

  let node: Node | null;
  while ((node = walker.nextNode())) {
    // TreeWalker 拿不到"离开容器"事件，每个节点先判定是否已经走出当前结构组
    // （contains() 对文本节点同样有效，覆盖组后紧跟兄弟文本的场景）
    if (groupRootEl && !groupRootEl.contains(node)) {
      groupRootEl = null;
      groupContainerTag = null;
    }

    // 同 groupRootEl 的判定方式：TreeWalker 没有「离开元素」事件，靠 contains() 判断是否
    // 已经走出标题元素
    if (headingEl && !headingEl.contains(node)) headingEl = null;

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (boundaryLevels.has(tag)) {
        currentSection++;
        headingEl = el;
      }

      if (STRUCT_GROUP_TAGS.has(tag) && !groupRootEl) {
        // 进入新顶层结构组（嵌套容器因 groupRootEl 已非空而被上面的判定跳过，不新开组）
        groupRootEl = el;
        groupContainerTag = tag;
        structGroupIndex++;
        structItemIndex = tag === 'blockquote' || tag === 'pre' ? 0 : -1;
      } else if (groupRootEl && STRUCT_ITEM_TAGS.has(tag) && groupContainerTag !== 'blockquote' && groupContainerTag !== 'pre') {
        structItemIndex++;
      }
      continue;
    }

    const textNode = node as Text;
    const text = textNode.textContent ?? '';
    if (!text.trim()) continue;

    const protectedText = protectDecimalPoints(text);

    // 重置正则状态
    SENTENCE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = SENTENCE_PATTERN.exec(protectedText)) !== null) {
      const start = match.index;
      const end = match.index + match[0].length;
      // 从原始文本（未做占位替换）取子串，保留真实小数点
      const sentenceText = text.slice(start, end).trim();
      if (!sentenceText) continue;

      rawMatches.push({
        startNode: textNode,
        startOffset: start,
        endNode: textNode,
        endOffset: end,
        text: sentenceText,
        sectionIndex: currentSection,
        structGroupIndex: groupRootEl ? structGroupIndex : undefined,
        structItemIndex: groupRootEl ? structItemIndex : undefined,
        ...(headingEl ? { headingBlock: true } : {}),
      });
    }
  }

  // 短句并入相邻句（可能跨文本节点边界）
  const merged = mergeShortMatches<DomMatch>(rawMatches, (prev, next) => ({
    startNode: prev.startNode,
    startOffset: prev.startOffset,
    endNode: next.endNode,
    endOffset: next.endOffset,
    text: prev.text + next.text,
    sectionIndex: prev.sectionIndex,
    structGroupIndex: prev.structGroupIndex,
    structItemIndex: prev.structItemIndex,
    headingBlock: prev.headingBlock,
  }));

  const sentences: Sentence[] = [];
  const now = Date.now();

  for (const m of merged) {
    try {
      const range = doc.createRange();
      range.setStart(m.startNode, m.startOffset);
      range.setEnd(m.endNode, m.endOffset);

      // Section.cfiFromRange(range) 返回 range CFI 字符串
      // 格式: epubcfi(/6/4[ch001]!/4/2/1:0,/4/2/1:42)
      const cfiRange: string = item.cfiFromRange(range);
      if (!cfiRange) continue;

      sentences.push({
        id: `${bookId.slice(0, 8)}_${normalizeHref(chapterHref)}_s${sentences.length + 1}`,
        bookId,
        chapterHref,
        ordinal: sentences.length,
        text: m.text,
        cfiRange,
        createdAt: now,
        chunkId: null,    // 由 buildParagraphChunks 回填
        seqInChunk: null, // 由 buildParagraphChunks 回填
        sectionIndex: m.sectionIndex,
        structGroupIndex: m.structGroupIndex,
        structItemIndex: m.structItemIndex,
      });
    } catch {
      // cfiFromRange 失败（跨节点边界等情况）→ 静默跳过
      continue;
    }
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
  const tocTitleMap = buildTocTitleMap(book.toc);

  // summaryOrder 跨章节累计，用于 chapter_chunk ID 生成和摘要链排序
  let summaryOrder = 0;

  for (let i = 0; i < contentItems.length; i++) {
    const spineItem = contentItems[i];
    const chapterHref: string = spineItem.href ?? spineItem.canonical ?? `chapter_${i}`;

    // 通过 spine.get() 拿到有 load() 方法的 Section 对象
    const item = (epubBook as any).spine.get(spineItem.href ?? spineItem.index ?? i);
    if (!item || typeof item.load !== 'function') {
      console.warn(`[sentenceExtractor] Chapter ${chapterHref}: no Section available; skipping`);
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
        console.log(`[sentenceExtractor] Chapter ${chapterHref}: ${charCount} chars below minimum; skipping`);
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
          chapterTitle: lookupChapterTitle(tocTitleMap, chapterHref),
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
          structGroupId: pc.structGroupId,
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
      console.warn(`[sentenceExtractor] Chapter ${chapterHref} extraction failed:`, err);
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
interface TextMatch {
  ref: string;
  text: string;
  /** 该句所属的分节序号（由标题行递增得到） */
  sectionIndex: number;
  /** C1：所属结构组序号（章内自增），不在任何结构组内时为 undefined */
  structGroupIndex?: number;
  /** C1：结构组内的条目序号（组内每行一个，0-based） */
  structItemIndex?: number;
  /** 该句取自标题行——不与其后正文短句合并，见 mergeShortMatches */
  headingBlock?: boolean;
}

/**
 * C1 · 纯文本路径的列表分组：扫描一批行，把连续 ≥3 行命中 isTextListItemLine 的
 * 区段标记为一个结构组（每行一个 structItemIndex，0-based）；不足 3 行的孤立命中
 * 不成组（避免散文里孤立的 "1." 误判）。groupIndex 从 nextGroupIndex 开始章内自增，
 * 返回值供调用方继续累计到下一个 segment。
 */
function computeTextListGroups(
  lines: string[],
  nextGroupIndex: number,
): { groups: (number | undefined)[]; items: (number | undefined)[]; nextGroupIndex: number } {
  const groups: (number | undefined)[] = new Array(lines.length).fill(undefined);
  const items: (number | undefined)[] = new Array(lines.length).fill(undefined);
  let groupIndex = nextGroupIndex;

  let i = 0;
  while (i < lines.length) {
    if (!isTextListItemLine(lines[i])) {
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && isTextListItemLine(lines[j])) j++;
    if (j - i >= 3) {
      for (let k = i; k < j; k++) {
        groups[k] = groupIndex;
        items[k] = k - i;
      }
      groupIndex++;
    }
    i = j;
  }

  return { groups, items, nextGroupIndex: groupIndex };
}

export function extractSentencesFromText(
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

  // 分节边界跨 segment（page/para）持续累计，用标题行判定（白名单版 isTextHeadingLine）递增
  let currentSection = 0;
  // C1：结构组序号同样跨 segment 持续累计，章内自增
  let nextStructGroupIndex = 0;

  for (const { text: segText, ref } of segments) {
    const rawMatches: TextMatch[] = [];

    // 断句正则不跨行匹配（字符类排除 \n\r），逐行处理不影响切句结果，
    // 只是额外在行粒度上判定标题行来维护 currentSection。
    const lines = segText.split(/\r?\n/);
    const { groups: lineGroups, items: lineItems, nextGroupIndex } = computeTextListGroups(
      lines,
      nextStructGroupIndex,
    );
    nextStructGroupIndex = nextGroupIndex;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // 标题行同 DOM 路径的 headingBlock：标题文本多半不带句末标点，断句正则放开尾段后
      // 才第一次成句，不能与其后正文短句并成一句（见 mergeShortMatches）
      const headingBlock = isTextHeadingLine(line);
      if (headingBlock) currentSection++;

      const protectedLine = protectDecimalPoints(line);
      SENTENCE_PATTERN.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = SENTENCE_PATTERN.exec(protectedLine)) !== null) {
        const start = match.index;
        const end = match.index + match[0].length;
        // 从原始文本（未做占位替换）取子串，保留真实小数点
        const sentenceText = line.slice(start, end).trim();
        if (!sentenceText) continue;
        rawMatches.push({
          ref,
          text: sentenceText,
          sectionIndex: currentSection,
          structGroupIndex: lineGroups[i],
          structItemIndex: lineItems[i],
          ...(headingBlock ? { headingBlock: true } : {}),
        });
      }
    }

    // 短句并入相邻句（与 DOM 路径共用同一合并逻辑）
    const merged = mergeShortMatches<TextMatch>(rawMatches, (prev, next) => ({
      ref: prev.ref,
      text: prev.text + next.text,
      sectionIndex: prev.sectionIndex,
      structGroupIndex: prev.structGroupIndex,
      structItemIndex: prev.structItemIndex,
      headingBlock: prev.headingBlock,
    }));

    for (const m of merged) {
      sentences.push({
        id: `${bookId.slice(0, 8)}_${chapterHref}_s${sentences.length + 1}`,
        bookId,
        chapterHref,
        ordinal: sentences.length,
        text: m.text,
        cfiRange: m.ref,
        createdAt: now,
        chunkId: null,
        seqInChunk: null,
        sectionIndex: m.sectionIndex,
        structGroupIndex: m.structGroupIndex,
        structItemIndex: m.structItemIndex,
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
      console.log(`[sentenceExtractor] Chapter ${chapterHref}: ${charCount} chars below minimum; skipping`);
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
          structGroupId: pc.structGroupId,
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
      console.warn(`[sentenceExtractor] Chapter ${chapterHref} write failed:`, err);
      onProgress?.({ done: i + 1, total, chapterHref, charCount: 0, chunkCount: 0 });
    }
  }

  return processedHrefs;
}
