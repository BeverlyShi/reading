/**
 * stripDanglingMarkers.ts — BEV-342 过渡期兜底剥离函数
 *
 * 摘除文本中无效的 [E n]/[W n] 角标（编号不存在于对应账本集合）。
 * 仅摘角标、保留句子，同行清理残余空格，禁止跨行改动。
 */

import { evidenceMarkerRegExp, webEvidenceMarkerRegExp } from './aiChatHistory';
import type { LedgerState } from './aiChatLedger';

/**
 * 摘除文本中悬空的引用角标。
 *
 * 处理流程：
 * 1. 提取账本中有效的 E/W 编号集合（与 segmentRunner 一致）
 * 2. 逐行扫描，对每行的角标进行有效性判定
 * 3. 保留有效角标，摘除无效角标，清理残余空格（同行内）
 * 4. 原样保留换行符与段落结构
 *
 * @param text 待过滤的文本（可能含 [E n]/[W n]）
 * @param ledger 账本
 * @returns 摘除无效角标后的文本（换行结构不变，有效角标保留原位）
 */
export function stripDanglingMarkers(text: string, ledger: LedgerState): string {
  // 提取有效编号集合（BEV-297 S4-③ 标准做法）
  const ledgerEIds = new Set(ledger.evidence.filter(e => e.source !== 'web').map(e => e.id));
  const ledgerWIds = new Set(ledger.evidence.filter(e => e.source === 'web').map(e => e.id));

  // 逐行处理（保留换行）
  const lines = text.split('\n');
  const processedLines = lines.map(line => stripDanglingMarkersInLine(line, ledgerEIds, ledgerWIds));

  return processedLines.join('\n');
}

/**
 * 在单行内摘除悬空角标并清理空格。
 * 不修改换行符或行与行之间的关系。
 * 清理规则：保留原文本排版（包括作者的多空格）；仅处理行尾残余。
 */
function stripDanglingMarkersInLine(line: string, ledgerEIds: Set<number>, ledgerWIds: Set<number>): string {
  let result = line;

  // 处理 E 标记
  const reE = evidenceMarkerRegExp();
  result = result.replace(reE, (match, idStr) => {
    const id = parseInt(idStr, 10);
    return ledgerEIds.has(id) ? match : ''; // 有效保留，无效摘除
  });

  // 处理 W 标记
  const reW = webEvidenceMarkerRegExp();
  result = result.replace(reW, (match, idStr) => {
    const id = parseInt(idStr, 10);
    return ledgerWIds.has(id) ? match : ''; // 有效保留，无效摘除
  });

  // 清理残余空格：仅清理行尾多余空格（由摘除导致）
  // 其他空格排版（包括段中的多空格）保留原样，避免破坏作者排版意图
  result = result.replace(/\s+$/, '');

  return result;
}
