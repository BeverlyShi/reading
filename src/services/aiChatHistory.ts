/**
 * aiChatHistory.ts — 对话历史处理
 *
 * BEV-324 S6-②：历史清洗退役。指代消解需要完整历史与 E 标记锚点，
 * 复用纪律由 prompt 层接管（PROBE_PROMPT_SUFFIX），accounting 由 ledger 接管。
 * 本模块仅保留引用标记 regexp（渲染/解析仍需）。
 */

/**
 * BEV-155：引用标记正则（单一事实源，aiChatService re-export 保持既有导入面）。
 * 匹配 [段落 N] 或 [段落 N："片段"]（中英文引号/冒号均可）。
 */
export function citationMarkerRegExp(): RegExp {
  return /\[段落\s*(\d+)(?:\s*[:：]\s*["“]([^"”\n]*)["”])?\s*\]/g;
}

/** BEV-322 S5-③：E 编号标记正则。 */
export function evidenceMarkerRegExp(): RegExp {
  return /\[\s*E\s*(\d+)\s*\]/g;
}

/**
 * 宽松兜底：跨书 [段落 N · 《书名》] 及其它同方括号变体（严格正则只认标准两形态）。
 * 不跨行（历史里跨行的残缺标记本就解析不出引用，无伪装能力，留着无害）。
 */
const LOOSE_CITATION_RE = /\[段落\s*\d+[^\]\n]*\]/g;

const LOOSE_EVIDENCE_RE = /\[\s*E[^\]\n]*\]/g;

/** 剥掉文本里的引用标记（严格形态 + 宽松兜底），并归并剥除后残留的连续空格。 */
export function stripCitationMarkers(text: string): { text: string; count: number } {
  let count = 0;
  const strip = (s: string, re: RegExp): string =>
    s.replace(re, () => {
      count++;
      return '';
    });
  let out = strip(text, citationMarkerRegExp());
  out = strip(out, LOOSE_CITATION_RE);
  out = strip(out, evidenceMarkerRegExp());
  out = strip(out, LOOSE_EVIDENCE_RE);
  // 标记常缀在句尾标点后，剥除后可能留下成串空格；只归并空格/制表符，不动换行结构
  out = out.replace(/[ \t]{2,}/g, ' ');
  return { text: out, count };
}