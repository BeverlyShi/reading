/**
 * research/tools/queryLanguage.ts — query 与目标资源语言的机械一致性判定（P0-2）
 *
 * 只做保守的 script 级判定，不是完整的语言检测（那是 utils/languageDetect.ts 的职责，
 * 且它面向正文样本、100 字符起判，query 通常远短于此，不能直接复用）：
 *  - 目标语言为 zh：query 完全不含 CJK 字符（但含其他字母）才判不符——哪怕只出现一个汉字
 *    也放行，避免误拦夹杂专名/代码的正常 query；
 *  - 目标语言为 en：query 里 CJK 码点占「字母类字符」的比例 > 50% 才判不符。
 *
 * 混合语言、query 里没有任何字母类字符（纯数字/符号）等拿不准的情况一律返回 false（放行）——
 * 宁可漏拦不可误拦：误拦会制造新的拒绝轮，与整个检索延迟优化的初衷相悖
 * （见 docs/agent-v2-retrieval-trace-issues-20260806.md §8.2 / §9.1）。
 */

export type QueryTargetLanguage = 'zh' | 'en';

const CJK_PATTERN = /\p{Script=Han}/gu;
const LETTER_PATTERN = /\p{L}/gu;

const EN_MISMATCH_CJK_RATIO_THRESHOLD = 0.5;

export function isQueryLanguageMismatch(query: string, targetLanguage: QueryTargetLanguage): boolean {
  const trimmed = query.trim();
  if (!trimmed) return false;

  const cjkCount = trimmed.match(CJK_PATTERN)?.length ?? 0;
  const letterCount = trimmed.match(LETTER_PATTERN)?.length ?? 0;

  if (targetLanguage === 'zh') {
    return cjkCount === 0 && letterCount > 0;
  }

  if (letterCount === 0) return false;
  return cjkCount / letterCount > EN_MISMATCH_CJK_RATIO_THRESHOLD;
}
