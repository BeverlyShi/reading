/**
 * aiChatLedgerRender.ts — 账本渲染函数（三个环节）
 */

import type { EvidenceEntry, SubQuestion, Sufficiency, LedgerState } from './aiChatLedger';

/**
 * BEV-324 S6-②：探测轮注入的紧凑账本块（可复用证据，指代消解锚点）。
 * 若账本非空，返回紧凑格式 E n｜《书》·章节｜「quote 前 80 字」；无证据返回空串。
 */
export function renderLedgerForProbe(ledger: LedgerState): string {
  if (ledger.evidence.length === 0) {
    return '';
  }
  const lines: string[] = [];
  for (const e of ledger.evidence) {
    const book = e.bookTitle ? `《${e.bookTitle}》` : '未知书籍';
    const chapter = e.chapterTitle ? `·${e.chapterTitle}` : '';
    const quotePreview = e.quote.length > 80 ? e.quote.substring(0, 80) + '…' : e.quote;
    lines.push(`E${e.id}｜${book}${chapter}｜「${quotePreview}」`);
  }
  return lines.join('\n');
}

/** 研究调用每轮注入的当前状态块 */
export function renderLedgerForResearch(ledger: LedgerState): string {
  const lines: string[] = ['【当前研究状态】'];
  if (ledger.questions.length === 0) {
    lines.push('子问题清单：（待初始化）');
  } else {
    lines.push('子问题清单：');
    for (const q of ledger.questions) {
      const statusLabel = statusToLabel(q.status);
      const missing = q.missing ? `（缺：${q.missing}）` : '';
      lines.push(`  ${q.id}｜${statusLabel}｜${q.text}${missing}`);
    }
  }
  lines.push('');
  if (ledger.evidence.length === 0) {
    lines.push('证据账本：（暂无）');
  } else {
    lines.push(`证据账本（共 ${ledger.evidence.length} 条）：`);
    for (const e of ledger.evidence) {
      const quotePreview = e.quote.length > 80 ? e.quote.substring(0, 80) + '…' : e.quote;
      const book = e.bookTitle ? `《${e.bookTitle}》` : '未知书籍';
      const supportList = e.supports.join(',');
      lines.push(`  E${e.id}｜${book}｜「${quotePreview}」｜支撑 ${supportList}`);
    }
  }
  return lines.join('\n');
}

/** 登记完成后替换原始检索结果的紧凑块 */
export function renderRegisterDigest(
  accepted: EvidenceEntry[],
  duplicates: EvidenceEntry[],
  ledger: LedgerState,
): string {
  if (accepted.length === 0 && duplicates.length === 0) {
    return `【登记结果】本轮无新证据；账本共 ${ledger.evidence.length} 条`;
  }
  const lines: string[] = ['【登记结果】'];
  for (const e of accepted) {
    const quotePreview = e.quote.length > 60 ? e.quote.substring(0, 60) + '…' : e.quote;
    const book = e.bookTitle ? `《${e.bookTitle}》` : '';
    const supportList = e.supports.join(',');
    lines.push(`  E${e.id}｜${book}｜「${quotePreview}」｜支撑 ${supportList}`);
  }
  if (duplicates.length > 0) {
    lines.push(`  [${duplicates.length} 条重复]`);
  }
  lines.push(`账本共 ${ledger.evidence.length} 条`);
  return lines.join('\n');
}

/** 作答环注入的完整账本块 */
export function renderLedgerForAnswer(ledger: LedgerState, sufficiency: Sufficiency): string {
  const lines: string[] = ['【研究账本】'];
  if (ledger.evidence.length === 0) {
    lines.push('证据：无');
  } else {
    lines.push('证据列表：');
    for (const e of ledger.evidence) {
      const book = e.bookTitle ? `《${e.bookTitle}》` : '未知书籍';
      const chapter = e.chapterTitle ? `·${e.chapterTitle}` : '';
      const supportList = e.supports.join(',');
      lines.push(`  E${e.id}｜${book}${chapter}｜「${e.quote}」｜支撑 ${supportList}`);
    }
  }
  if (ledger.conflicts.length > 0) {
    lines.push('');
    lines.push('观点冲突：');
    for (const c of ledger.conflicts) {
      const note = c.note ? `（${c.note}）` : '';
      lines.push(`  E${c.a} ↔ E${c.b}${note}`);
    }
  }
  lines.push('');
  lines.push('充分性判定：');
  lines.push(`  级别：${sufficiencyLevelLabel(sufficiency.level)}`);
  if (sufficiency.gaps.length > 0) {
    lines.push(`  未覆盖：${sufficiency.gaps.join(' | ')}`);
  } else {
    lines.push(`  覆盖完整`);
  }
  return lines.join('\n');
}

function statusToLabel(status: SubQuestion['status']): string {
  switch (status) {
    case 'open': return '待检索';
    case 'supported': return '已支撑';
    case 'partial': return '部分支撑';
    case 'no_coverage': return '书中无覆盖';
  }
}

function sufficiencyLevelLabel(level: Sufficiency['level']): string {
  switch (level) {
    case 'sufficient': return '充分';
    case 'partial': return '部分充分';
    case 'none': return '无';
  }
}
