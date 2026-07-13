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
  webCache?: Map<string, any> | undefined,  // BEV-329：web 缓存
  webAttemptedQIds?: Set<string> | undefined,  // BEV-329：已尝试 web 的子问题 id
  webUnavailable?: boolean | undefined,  // BEV-329：web 服务不可用标志（防死锁）
): ApplyResult {
  const { accepted, duplicates, rejected } = processEvidenceList(submission.newEvidence, ledger, sources, webCache);
  const demoted = processQuestions(submission.questions, ledger, webAttemptedQIds, webUnavailable);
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
  webCache?: Map<string, any>,  // BEV-329：web 缓存，用于 W 证据校验
): Pick<ApplyResult, 'accepted' | 'duplicates' | 'rejected'> {
  const accepted: EvidenceEntry[] = [];
  const duplicates: EvidenceEntry[] = [];
  const rejected: Array<{ quote: string; reason: string }> = [];
  for (const ev of newEvidence) {
    const { quote, supports, source, url } = ev as any;
    const sourcePara = (ev as any).source_para;

    if (!quote || !quote.trim()) {
      rejected.push({ quote: quote || '(empty)', reason: '证据 quote 为空' });
      ledger.rejectedCount++;
      continue;
    }

    // BEV-329：W 证据处理
    if (source === 'web') {
      if (!url || !url.trim()) {
        rejected.push({ quote, reason: '网页证据缺少 url' });
        ledger.rejectedCount++;
        continue;
      }
      const cached = webCache?.get(url);
      if (!cached) {
        rejected.push({ quote, reason: `URL 未在缓存中: ${url}` });
        ledger.rejectedCount++;
        continue;
      }
      // 校验 quote 是 snippet 或 extractContent 的子串
      const fullContent = cached.extractContent || cached.snippet || '';
      if (!fullContent.includes(quote)) {
        rejected.push({ quote, reason: '网页内容校验失败（非原文子串）' });
        ledger.rejectedCount++;
        continue;
      }
      // 去重
      const normalizedQuote = normalizeQuoteForDedup(quote);
      const existing = ledger.evidence.find(
        e => e.web?.url === url && normalizeQuoteForDedup(e.quote) === normalizedQuote,
      );
      if (existing) {
        duplicates.push(existing);
        continue;
      }
      // 创建 W 证据条目（source='web' 时，book 侧字段填默认值）
      const wEntry: EvidenceEntry = {
        id: ledger.nextWebEvidenceId++,  // W 编号独立递增
        quote,
        source: 'web',
        sourceIndex: 0,             // web 侧无意义，填 0
        chunkId: '',                // web 侧无意义，填空
        cfiStart: '',               // web 侧无意义，填空
        cfiEnd: '',                 // web 侧无意义，填空
        web: {
          url,
          pageTitle: cached.title,
          publishedAt: cached.publishedAt,
          fetchedAt: cached.fetchedAt,
        },
        supports: Array.isArray(supports) ? supports : [],
      };
      accepted.push(wEntry);
      ledger.evidence.push(wEntry);
      continue;
    }

    // 书籍证据（原有逻辑）
    if (!sourcePara && sourcePara !== 0) {
      rejected.push({ quote, reason: '书籍证据缺少 source_para' });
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
      source: 'book',
      sourceIndex: sourcePara,
      chunkId: candidate.chunkId || '',
      bookId: candidate.bookId,
      bookTitle: candidate.bookTitle,
      chapterTitle: candidate.chapterTitle || '',
      cfiStart: candidate.cfiStart || '',
      cfiEnd: candidate.cfiEnd || '',
      supports: Array.isArray(supports) ? supports : [],
    };
    accepted.push(entry);
    ledger.evidence.push(entry);
  }
  return { accepted, duplicates, rejected };
}

function processQuestions(
  questions: SubQuestion[],
  ledger: LedgerState,
  webAttemptedQIds?: Set<string>,
  webUnavailable?: boolean,
): string[] {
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
    // BEV-329 Q 级守门：no_coverage 需先尝试 web（防死锁：web 不可用时放行）
    if (
      q.status === 'no_coverage'
      && !webUnavailable  // 防死锁：web 不可用时放行，无需再打回
      && webAttemptedQIds
      && !webAttemptedQIds.has(q.id)
    ) {
      q.status = 'open';
      demoted.push(q.id);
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
