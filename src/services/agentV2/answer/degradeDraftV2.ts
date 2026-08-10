/**
 * answer/degradeDraftV2.ts — 代码级降级发布：按失败引用删句（P0-5）
 *
 * 背景：Answer Gate 走向 fallback（证据罗列）之前的第三层失败处理——比起把整份成形的
 * 草稿丢弃、改交证据片段罗列，先试一次纯代码删句：把验证失败（quote_unverified/
 * not_citable/quote_too_short/unknown_alias/source_forbidden/quote_missing 等）的
 * [[cite:src_N]] 标记所在整句删掉，其余部分原样保留、降级 partial 发布——一句站不住的
 * 论断不该毁掉一整份答案。同旧 salvageDraftV2.ts（P0-1 随语义 Review 链一并删除）的删句
 * 思路，但定位依据从 reviewer 给的 claimExcerpt 换成本层自己就有的「失败引用的 alias」，
 * 不依赖任何模型输出，纯代码、零调用。
 *
 * 调用方（answer/answerGate.ts）负责：算出 badAliases、决定何时调用本函数、删句后拿
 * 结果重新跑一次完整机械校验（本模块不查库、不知道别名是否合法，只管文本操作）。
 */

import type { CitationQuote } from '../protocol';
import { filterCitationQuotesToDraft, parseCitationMarkers } from './citations';

export interface DegradeDraftInput {
  answerDraft: string;
  citationQuotes?: CitationQuote[];
  /** 本轮 Gate 失败引用指向的别名（去重与否不重要，内部会去重） */
  badAliases: string[];
}

export interface DegradedDraft {
  answerDraft: string;
  citationQuotes?: CitationQuote[];
  /** 被删除的句子（trim 后），供 trace/排查用 */
  removedSentences: string[];
  /** 删句之后正文里仍在引用的别名，去重、按首次出现顺序 */
  remainingAliases: string[];
}

/**
 * 按句切分为 [start, end) 原文区间，保留分隔符在句尾；换行也是边界（列表项/段落各自成句）。
 * 与旧 salvageDraftV2.ts 已删除版本的切分口径一致，纯函数重新实现，不依赖那个文件。
 */
function sentenceRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if ('。！？!?\n'.includes(text[i])) {
      ranges.push({ start, end: i + 1 });
      start = i + 1;
    }
  }
  if (start < text.length) ranges.push({ start, end: text.length });
  return ranges;
}

/**
 * 把引用了 badAliases 中任一别名的句子整句删除（含标记本身）。
 *
 * 返回 null 的两种情形：badAliases 为空（没有可删的引用，如 no_citations/
 * web_required_missing 这类没有 alias 的失败码）；或 badAliases 里的别名在正文里根本
 * 找不到对应的合法闭合标记（如 malformed_citation 的"疑似"别名，不是真实解析出的标记）—
 * 两种情形都意味着本层帮不上忙，调用方应照旧回落原有的 fallback 路径。
 */
export function degradeDraftByAliases(input: DegradeDraftInput): DegradedDraft | null {
  const badSet = new Set(input.badAliases.filter(alias => alias.length > 0));
  if (badSet.size === 0) return null;

  const markers = parseCitationMarkers(input.answerDraft);
  const hitMarkers = markers.filter(marker => marker.aliases.some(alias => badSet.has(alias)));
  if (hitMarkers.length === 0) return null;

  const removed: string[] = [];
  const kept: string[] = [];
  for (const range of sentenceRanges(input.answerDraft)) {
    const overlaps = hitMarkers.some(marker => marker.start < range.end && marker.end > range.start);
    const sentence = input.answerDraft.slice(range.start, range.end);
    if (overlaps && sentence.trim().length > 0) {
      removed.push(sentence.trim());
    } else {
      kept.push(sentence);
    }
  }
  if (removed.length === 0) return null;

  const body = kept.join('').replace(/\n{3,}/g, '\n\n').trim();
  const remainingAliases = [...new Set(parseCitationMarkers(body).flatMap(marker => marker.aliases))];
  // 删句后正文里可能还残留已无 quote 对应的 alias（跨句复用被部分删除）——
  // filterCitationQuotesToDraft 按"是否仍被引用"过滤，天然保证 citationQuotes 与正文一致。
  const citationQuotes = filterCitationQuotesToDraft(body, input.citationQuotes);

  return { answerDraft: body, citationQuotes, removedSentences: removed, remainingAliases };
}
