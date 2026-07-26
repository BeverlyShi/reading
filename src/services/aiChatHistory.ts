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

/** BEV-329：W 编号（网页证据）标记正则。 */
export function webEvidenceMarkerRegExp(): RegExp {
  return /\[\s*W\s*(\d+)\s*\]/g;
}

/** BEV-366：Agent V2 编号标记正则（[C n]，书/网页统一按正文首次出现顺序编号）。 */
export function v2CitationMarkerRegExp(): RegExp {
  return /\[\s*C\s*(\d+)\s*\]/g;
}
