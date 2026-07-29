/**
 * languageDetect.ts — 正文语言启发式判定（BEV-380）
 *
 * 背景：books.language 字段不可信——多本英文正文的书标着 zh，是导入时的默认值，
 * 不是真值；书名语言同样不可靠（如英文书名夹中文副标题）。语言判定必须落到正文本身。
 *
 * 用 CJK（Han 文字系统）占「字母类字符」的比例做启发式：
 *  - 占比 >30% → 中文（中文正文夹大量英文术语，汉字骨架仍占多数，仍判中文）
 *  - 占比 <5% 且含拉丁字母 → 英文
 *  - 其间，或样本过短（有效字符 <100）→ 判不准，返回 null——宁可不标，不能标错，
 *    错误标注会把跨语检索的坑从「没有信号」变成「误导信号」。
 */

export type ContentLanguage = 'zh' | 'en';

/** 去除空白/标点/数字后，有效字符（字母类，含 CJK）低于此值判定为「样本过短，不判」 */
const MIN_EFFECTIVE_CHARS = 100;

/** CJK 占比高于此值判中文 */
const ZH_RATIO_THRESHOLD = 0.3;

/** CJK 占比低于此值、且含拉丁字母时判英文 */
const EN_RATIO_THRESHOLD = 0.05;

export function detectContentLanguage(text: string): ContentLanguage | null {
  if (!text) return null;

  // \p{L}：任意文字系统的字母类字符，天然排除空白/标点/数字/符号
  const effective = text.match(/\p{L}/gu)?.length ?? 0;
  if (effective < MIN_EFFECTIVE_CHARS) return null;

  const cjkCount = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const ratio = cjkCount / effective;
  if (ratio > ZH_RATIO_THRESHOLD) return 'zh';

  const hasLatin = /\p{Script=Latin}/u.test(text);
  if (ratio < EN_RATIO_THRESHOLD && hasLatin) return 'en';

  return null;
}
