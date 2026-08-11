/**
 * AgentLabPage/citations.ts — 出口引用解析（纯函数，无 React/IO 依赖）
 *
 * 解析最终答案里的 `[[cite:src_N]]` 标记：只标记不拦截——无引用打 zeroCitation，
 * 引用了证据表里不存在的 src 打 invalidCitation，均不影响答案本身展示。
 */

import type { EvidenceEntry } from './agentLoop';

export interface CitationParseResult {
  /** 答案中出现过的 src 编号，去重后按首次出现顺序排列 */
  citedIds: string[];
  /** 答案未标注任何引用 */
  zeroCitation: boolean;
  /** 答案引用了证据表里不存在的 src 编号 */
  invalidCitation: boolean;
  /** invalidCitation 为 true 时，具体是哪些编号查无对应证据 */
  invalidIds: string[];
}

const CITE_PATTERN = /\[\[cite:(src_\d+)\]\]/g;

export function parseCitations(answer: string, evidence: EvidenceEntry[]): CitationParseResult {
  const validIds = new Set(evidence.map(e => e.id));
  const seen = new Set<string>();
  const citedIds: string[] = [];
  const invalidIds: string[] = [];

  let match: RegExpExecArray | null;
  CITE_PATTERN.lastIndex = 0;
  while ((match = CITE_PATTERN.exec(answer)) !== null) {
    const id = match[1];
    if (!seen.has(id)) {
      seen.add(id);
      citedIds.push(id);
      if (!validIds.has(id)) invalidIds.push(id);
    }
  }

  return {
    citedIds,
    zeroCitation: citedIds.length === 0,
    invalidCitation: invalidIds.length > 0,
    invalidIds,
  };
}
