/**
 * aiChatReadSection.ts — read_section 工具执行层（BEV-321 第②刀）。
 * 从 executeToolCalls 分离的精读工具处理：参数解析、readSection 调用、
 * 编号复用/分配、结果格式化、状态更新。
 */

import { readSection, type ReadSectionResult } from './readSectionService';
import type { ToolRunState } from './aiChatTools';
import type { BookContext, CitationCandidate } from './aiChatService';
import type { LedgerState } from './aiChatLedger';

/**
 * 执行 read_section 工具，返回回灌文本。
 * BEV-324 S6-②：支持 E 锚点精读（evidence 参数优先于 paragraph）。
 * 编号策略：
 * - 已在 state.sources 里的段落（通过 chunkId 匹配）沿用旧 index
 * - 新段落分配递增编号（state.sources.length 为基数）
 * - state.didSearch 置真；有新段落时 state.withCitation 置真
 * - consecutiveWeakRounds 不变（精读无相关度分，既不累加也不清零）
 */
export async function executeReadSection(
  args: string,
  ctx: BookContext,
  state: ToolRunState,
  ledger?: LedgerState,
): Promise<string> {
  // 解析参数
  let paragraph: number | undefined;
  let evidence: number | undefined;
  let before: number | undefined;
  let after: number | undefined;

  try {
    const parsed = JSON.parse(args);
    if (typeof parsed.paragraph === 'number') {
      paragraph = Math.floor(parsed.paragraph);
    }
    if (typeof parsed.evidence === 'number') {
      evidence = Math.floor(parsed.evidence);
    }
    if (typeof parsed.before === 'number') {
      before = Math.floor(parsed.before);
    }
    if (typeof parsed.after === 'number') {
      after = Math.floor(parsed.after);
    }
  } catch {
    // 参数解析失败，返回错误提示
    return '（参数解析失败，read_section 调用异常。请确认 paragraph/evidence 编号有效。）';
  }

  // 优先级：evidence > paragraph；至少传一个
  let candidate;
  let anchorIndex: number; // 用于格式化结果的锚点段落编号

  if (evidence !== undefined) {
    // E 锚点模式
    if (!ledger || !ledger.evidence || ledger.evidence.length === 0) {
      return `（E${evidence} 不存在于账本，或账本为空。请先用 search_books 检索。）`;
    }
    const evidenceEntry = ledger.evidence.find(e => e.id === evidence);
    if (!evidenceEntry) {
      return `（E${evidence} 不存在于账本。有效的 E 编号范围：E1~E${ledger.nextEvidenceId - 1}。）`;
    }
    // 从 evidence 条目取 chunkId 和 bookId 等信息
    anchorIndex = evidenceEntry.sourceIndex;
    candidate = {
      index: anchorIndex,
      chunkId: evidenceEntry.chunkId,
      text: evidenceEntry.quote,
      cfiStart: evidenceEntry.cfiStart,
      cfiEnd: evidenceEntry.cfiEnd,
      bookId: evidenceEntry.bookId,
      bookTitle: evidenceEntry.bookTitle,
      chapterTitle: evidenceEntry.chapterTitle,
    };
  } else if (paragraph !== undefined) {
    // 既有段落编号模式
    anchorIndex = paragraph;
    candidate = state.sources.find(c => c.index === paragraph);
    if (!candidate) {
      return `（段落 ${paragraph} 不存在或不属于本轮对话的检索结果。请先用 search_books 检索定位，再用返回的 [段落 N] 编号精读。）`;
    }
  } else {
    // 两个都没传
    return '（缺少必要参数：至少传入 paragraph 或 evidence 之一。）';
  }

  // 调用 readSection 模式B（以段为锚）
  state.didSearch = true;
  try {
    const result = await readSection({
      bookId: candidate.bookId || ctx.bookId,
      paragraphId: candidate.chunkId,
      before: before ?? 2,
      after: after ?? 5,
      maxChars: 6000,
    });

    if (result.segments.length === 0) {
      return `（段落 ${anchorIndex} 的精读数据异常，未获取到连续原文。）`;
    }

    return formatReadSectionResult(
      anchorIndex,
      before ?? 2,
      after ?? 5,
      result,
      candidate,
      ctx,
      state
    );
  } catch (e) {
    const errMsg = e instanceof Error ? e.message : String(e);
    return `（精读失败：${errMsg}）`;
  }
}

/**
 * 格式化精读结果回灌给 LLM。
 * 包括编号复用逻辑：旧段落沿用旧编号、新段落递增分配。
 */
function formatReadSectionResult(
  anchorParagraph: number,
  before: number,
  after: number,
  result: ReadSectionResult,
  candidate: CitationCandidate,
  ctx: BookContext,
  state: ToolRunState
): string {
  // 书名以 readSection 返回的实际归属书为准（候选可能不带 bookTitle，兜底顺序：
  // 候选自带 → scope 成员书里按实际 bookId 查 → 锚点书名）
  const bookTitle = candidate.bookTitle
    || ctx.scope?.books.find(b => b.id === result.bookId)?.title
    || ctx.title;
  const chapterTitle = result.chapterTitle ?? '未知章节';

  // 头部信息行
  const header = `【连续原文 · 《${bookTitle}》· ${chapterTitle}】（以段落 ${anchorParagraph} 为锚，前 ${before} 段至后 ${after} 段）`;

  // 处理各段落的编号（复用 vs 新分配）
  const nextNewIndex = state.sources.length + 1;  // 下一个未用的编号（1-based）
  let newIndexCounter = 0;
  const formattedSegments: string[] = [];

  for (const seg of result.segments) {
    // 检查该 chunk 是否已在 sources 里
    const existing = state.sources.find(s => s.chunkId === seg.paragraphId);

    let segmentLabel: string;
    if (existing) {
      // 复用旧编号
      segmentLabel = `[段落 ${existing.index}]`;
    } else {
      // 分配新编号
      const newIndex = nextNewIndex + newIndexCounter;
      segmentLabel = `[段落 ${newIndex}]`;
      newIndexCounter++;

      // 注册到 state.sources（seenChunkIds 同步登记：后续 search 命中同一 chunk
      // 时走去重复用旧编号，防同一段落出现两个编号）
      state.sources.push({
        index: newIndex,
        chunkId: seg.paragraphId,
        text: seg.text,
        cfiStart: seg.cfiStart || '',
        cfiEnd: seg.cfiEnd || '',
        ...(ctx.scope && ctx.scope.books.length > 1
          ? { bookId: result.bookId, bookTitle }
          : {}),
        ...(result.chapterTitle ? { chapterTitle: result.chapterTitle } : {}),
      });
      state.seenChunkIds.add(seg.paragraphId);

      // 首次注册新段落时置 withCitation=true
      state.withCitation = true;
    }

    formattedSegments.push(`${segmentLabel}\n${seg.text}`);
  }

  // 拼装结果
  const segments = formattedSegments.join('\n\n');
  let resultText = `${header}\n\n${segments}`;

  // truncated 标志
  if (result.truncated) {
    resultText += '\n\n（本次精读达到长度上限，后续原文未取回）';
  }

  return resultText;
}
