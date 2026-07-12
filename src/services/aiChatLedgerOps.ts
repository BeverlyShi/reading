/**
 * aiChatLedgerOps.ts — BEV-322 S5-② 处理逻辑、工具定义、渲染函数
 *
 * 从 aiChatLedger.ts 拆出的处理逻辑（applyRegisterSubmission 等）、工具定义、渲染部分。
 */

import { verifyQuote } from './citationLocator';
import type {
  EvidenceEntry,
  SubQuestion,
  Sufficiency,
  LedgerState,
  RegisterSubmission,
  ApplyResult,
  ConflictPair,
} from './aiChatLedger';
import type { CitationCandidate } from './aiChatService';

// ── 处理逻辑 ────────────────────────────────────────────────────────────────────

/** 核心逻辑：落账新证据、更新问题清单、校验状态一致性 */
export function applyRegisterSubmission(
  ledger: LedgerState,
  submission: RegisterSubmission,
  sources: CitationCandidate[],
): ApplyResult {
  const { accepted, duplicates, rejected } = processEvidenceList(submission.newEvidence, ledger, sources);
  const demoted = processQuestions(submission.questions, ledger);
  ledger.conflicts = applyConflicts(submission.conflicts || [], ledger.evidence);
  return { accepted, duplicates, rejected, demoted };
}

/** 派生充分性判定 */
export function deriveSufficiency(
  ledger: LedgerState,
  opts: { hardExit: boolean; weakNoContent: boolean },
): Sufficiency {
  const { hardExit, weakNoContent } = opts;
  if (weakNoContent) {
    return { level: 'none', gaps: ['连续弱命中，书中无相关内容'] };
  }
  if (ledger.questions.length === 0) {
    return {
      level: ledger.evidence.length > 0 ? 'partial' : 'none',
      gaps: ['子问题清单缺失'],
    };
  }
  const openQs = ledger.questions.filter(q => q.status === 'open');
  const partialQs = ledger.questions.filter(q => q.status === 'partial');
  const supportedQs = ledger.questions.filter(q => q.status === 'supported');
  const noCoverageQs = ledger.questions.filter(q => q.status === 'no_coverage');
  if (openQs.length === 0 && partialQs.length === 0) {
    if (supportedQs.length === 0 && noCoverageQs.length > 0) {
      return { level: 'none', gaps: ['全部子问题书中无覆盖'] };
    }
    // 混合场景（有 supported，也有 no_coverage）：级别不变，但在 gaps 里披露未覆盖问题
    const gaps: string[] = [];
    for (const q of noCoverageQs) gaps.push(q.text);
    return { level: hardExit ? 'partial' : 'sufficient', gaps };
  }
  const gaps: string[] = [];
  for (const q of openQs) gaps.push(q.text);
  for (const q of partialQs) gaps.push(`${q.text}（缺：${q.missing || '待补充'}）`);
  // partial 分支：同时收集 open + partial + no_coverage 的缺口
  for (const q of noCoverageQs) gaps.push(q.text);
  return { level: 'partial', gaps };
}

// ── 辅助函数 ────────────────────────────────────────────────────────────────

/** Quote 规范化用于去重（折叠空白、统一引号/冒字、转小写） */
function normalizeQuoteForDedup(quote: string): string {
  return quote
    .replace(/\s+/g, '')
    .replace(/['']/g, '"')
    .replace(/[""]/g, '"')
    .replace(/[:：]/g, '：')
    .toLowerCase();
}

function processEvidenceList(
  newEvidence: RegisterSubmission['newEvidence'],
  ledger: LedgerState,
  sources: CitationCandidate[],
): Pick<ApplyResult, 'accepted' | 'duplicates' | 'rejected'> {
  const accepted: EvidenceEntry[] = [];
  const duplicates: EvidenceEntry[] = [];
  const rejected: Array<{ quote: string; reason: string }> = [];
  for (const ev of newEvidence) {
    const { source_para: sourcePara, quote, supports } = ev;
    if (!quote || !quote.trim()) {
      rejected.push({ quote: quote || '(empty)', reason: '证据 quote 为空' });
      ledger.rejectedCount++;
      continue;
    }
    const candidate = sources.find(c => c.index === sourcePara);
    if (!candidate) {
      rejected.push({ quote, reason: `段落编号 [${sourcePara}] 不存在` });
      ledger.rejectedCount++;
      continue;
    }
    if (!verifyQuote(quote, candidate.text)) {
      rejected.push({ quote, reason: '非逐字原文（校验失败）' });
      ledger.rejectedCount++;
      continue;
    }
    const normalizedQuote = normalizeQuoteForDedup(quote);
    const existing = ledger.evidence.find(
      e => e.chunkId === candidate.chunkId && normalizeQuoteForDedup(e.quote) === normalizedQuote,
    );
    if (existing) {
      duplicates.push(existing);
      continue;
    }
    const entry: EvidenceEntry = {
      id: ledger.nextEvidenceId++,
      quote,
      sourceIndex: sourcePara,
      chunkId: candidate.chunkId,
      bookId: candidate.bookId,
      bookTitle: candidate.bookTitle,
      chapterTitle: candidate.chapterTitle || '',
      cfiStart: candidate.cfiStart,
      cfiEnd: candidate.cfiEnd,
      supports: Array.isArray(supports) ? supports : [],
    };
    accepted.push(entry);
    ledger.evidence.push(entry);
  }
  return { accepted, duplicates, rejected };
}

function processQuestions(questions: SubQuestion[], ledger: LedgerState): string[] {
  const demoted: string[] = [];
  const qMap = new Map<string, SubQuestion>();
  for (const q of questions) {
    if (!qMap.has(q.id)) {
      const normalized: SubQuestion = {
        id: q.id,
        text: q.text || '',
        status: ['open', 'supported', 'partial', 'no_coverage'].includes(q.status)
          ? (q.status as SubQuestion['status'])
          : 'open',
      };
      if (q.missing) normalized.missing = q.missing;
      qMap.set(q.id, normalized);
    }
  }
  const questionList = Array.from(qMap.values()).slice(0, 4);
  for (const q of questionList) {
    if (q.status === 'supported' || q.status === 'partial') {
      const hasSupport = ledger.evidence.some(e => e.supports.includes(q.id));
      if (!hasSupport) {
        q.status = 'open';
        demoted.push(q.id);
      }
    }
  }
  ledger.questions = questionList;
  return demoted;
}

function applyConflicts(conflicts: ConflictPair[], evidence: EvidenceEntry[]): ConflictPair[] {
  const validConflicts: ConflictPair[] = [];
  const seenPairs = new Set<string>();
  for (const c of conflicts) {
    const { a, b, note } = c;
    if (typeof a !== 'number' || typeof b !== 'number' || a === b) continue;
    if (!evidence.some(e => e.id === a) || !evidence.some(e => e.id === b)) {
      console.warn(`[账本] 冲突对引用不存在的证据编号，已跳过: a=${a} b=${b}`);
      continue;
    }
    const pair = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (seenPairs.has(pair)) continue;
    seenPairs.add(pair);
    validConflicts.push({ a: Math.min(a, b), b: Math.max(a, b), note });
  }
  return validConflicts;
}

// 工具定义已搬至 aiChatRegisterToolDef.ts，此处保留 re-export
export { defineRegisterTool } from './aiChatRegisterToolDef';

// 渲染函数已搬至 aiChatLedgerRender.ts，此处保留 re-export
export {
  renderLedgerForResearch,
  renderRegisterDigest,
  renderLedgerForAnswer,
} from './aiChatLedgerRender';
