/**
 * answer/salvageDraftV2.ts — 兜底前的草稿抢救（BEV-360 专项修复）
 *
 * 背景：语义审查 blocking 撑过全部 repair 额度后，旧兜底（fallbackSummaryV2）直接丢弃
 * 整份草稿、改交证据片段罗列——一句有争议的论断毁掉一整份成形的框架/时间线，是 BEV-360
 * 评测里 Q08/Q11 类失分的直接来源。审查提示词自己规定的补救方式就是「删除/收窄该论断」，
 * 本模块用纯代码把它落实：material violation 自带 claimExcerpt（引发问题的原句片段），
 * 按句定位并删除，其余部分原样保留、降级 partial 交付。
 *
 * 保守规则（宁可退回证据罗列，不冒险交付未除净的草稿）：
 *  - 每条 material check 都必须有 claimExcerpt 且能在草稿中定位到（空白归一后子串匹配）；
 *    任何一条定位不到 → 返回 null，调用方走原兜底。
 *  - 删除以「句」为单位（。！？!? 与换行切分），命中片段的整句移除。
 *  - 删完后正文必须仍有实质内容（非空）；引用合法性由调用方重新过
 *    validateAndPromoteCitations 把关（本模块不查库）。
 */

import type { SemanticReviewCheck } from '../protocol';

export interface SalvageDraftInput {
  answerDraft: string;
  limitations?: string[];
  /** 触发兜底的 material violation 清单（blockingChecksV2 的结果） */
  materialChecks: SemanticReviewCheck[];
}

export interface SalvagedDraft {
  answerDraft: string;
  /** 被移除的句子（trim 后），供 limitations 与 trace 说明 */
  removedSentences: string[];
  limitations: string[];
}

/** 空白归一 + 归一位置→原文位置映射：跨行/多空格不影响 excerpt 定位 */
function normalizeWithMap(text: string): { normalized: string; origIndex: number[] } {
  let normalized = '';
  const origIndex: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (/\s/.test(text[i])) continue;
    normalized += text[i];
    origIndex.push(i);
  }
  return { normalized, origIndex };
}

/** 按句切分为 [start, end) 原文区间，保留分隔符在句尾；换行也是边界（列表项/段落各自成句） */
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

const SALVAGE_LIMITATION_PREFIX = '以下论断未通过语义审查，已从回答中移除';

export function salvageDraftByExcerpts(input: SalvageDraftInput): SalvagedDraft | null {
  const excerpts = input.materialChecks.map(check => check.claimExcerpt?.trim() ?? '');
  // 任何一条 material check 缺 claimExcerpt → 无法定位要删什么，不抢救
  if (excerpts.some(e => e.length === 0)) return null;

  const draft = input.answerDraft;
  const { normalized, origIndex } = normalizeWithMap(draft);

  // 每条 excerpt 的全部出现位置 → 原文字符区间；任何一条定位不到（如 repair 已改写原句）→ 不抢救
  const hitRanges: Array<{ start: number; end: number }> = [];
  for (const excerpt of excerpts) {
    const normalizedExcerpt = normalizeWithMap(excerpt).normalized;
    if (normalizedExcerpt.length === 0) return null;
    let found = false;
    let from = 0;
    for (;;) {
      const at = normalized.indexOf(normalizedExcerpt, from);
      if (at < 0) break;
      found = true;
      hitRanges.push({ start: origIndex[at], end: origIndex[at + normalizedExcerpt.length - 1] + 1 });
      from = at + 1;
    }
    if (!found) return null;
  }

  // 命中区间所覆盖的整句全部移除
  const removed: string[] = [];
  const kept: string[] = [];
  for (const range of sentenceRanges(draft)) {
    const overlaps = hitRanges.some(hit => hit.start < range.end && hit.end > range.start);
    const sentence = draft.slice(range.start, range.end);
    if (overlaps && sentence.trim().length > 0) {
      removed.push(sentence.trim());
    } else {
      kept.push(sentence);
    }
  }
  if (removed.length === 0) return null;

  const body = kept.join('').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length === 0) return null;

  const note = `${SALVAGE_LIMITATION_PREFIX}：${removed
    .map(s => `“${s.length > 40 ? `${s.slice(0, 40)}…` : s}”`)
    .join('；')}`;
  return {
    answerDraft: body,
    removedSentences: removed,
    limitations: [...(input.limitations ?? []), note],
  };
}
