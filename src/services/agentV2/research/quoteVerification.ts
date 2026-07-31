/**
 * research/quoteVerification.ts — 引用逐字验真（BEV-378 P0）
 *
 * 问题（本模块存在的唯一理由）：研究环把邻接 chunk 原文以 SearchToolResult.contextText 直接
 * 注入模型可见文本（research/tools/deliveryContext.ts），但那些文本**不登记为候选**。模型据
 * 邻接原文作答、却只能把 [[cite:src_N]] 挂在命中 chunk 上——它依据 A 说话，署名 B。此前晋升链
 * （citationPromotion.ts）只校验别名合法/citable/来源约束，没有任何文本层校验，且
 * `Evidence.quote` 恒等于 `candidate.snippet`，用户点开引用看到的和答案里说的不是同一段。
 *
 * 为什么不能拿答案正文反查：V2 答案是中文、语料多为英文，逐字匹配必然失败。所以验真的对象
 * 是**模型自己声明的逐字原文片段**（CitationQuote.quote，原文语言），不是答案句子。
 *
 * 验真语料的选取（verificationCorpusOf）：book 候选优先用 sourceFacts.text——那是整段 chunk
 * 原文（protocol/researchProcess.ts NormalizedBookResult.text），而 candidate.snippet 是被
 * TRANSCRIPT_RESULT_MAX_CHARS 截断过的。用整段而非截断段是刻意的：quote 落在截断之外但确实
 * 属于该 chunk 时，它仍然是「这段材料里真实存在的原文」，用户跳过去也确实找得到，不该拒。
 *
 * 本模块保持纯函数 + 一个可选的取句依赖（chunkSentences），不直接碰 DB——句级定位只是引用
 * 展示质量，取不到句子时降级为「验真通过、无句级定位」，不影响放行判定。
 */

import { locateQuote, verifyQuote, type ChunkSentence } from '../../citationLocator';
import type { CitationQuote, SearchCandidateRecord } from '../protocol';

/** 引文验真的失败码。与 citationPromotion 既有的 alias 类问题码并列，同样阻断晋升。 */
export type QuoteVerificationCode = 'quote_missing' | 'quote_orphan' | 'quote_unverified';

export interface QuoteVerificationIssue {
  alias: string;
  code: QuoteVerificationCode;
  message: string;
}

/** 验真通过的一条引用：逐字引文 + 句级定位串（取不到句子时为空数组） */
export interface VerifiedCitationQuote {
  alias: string;
  quote: string;
  locators: string[];
}

export interface VerifyQuotesDeps {
  /**
   * chunkId → 句子序列（含各自定位串）。缺省时跳过句级定位，只做文本验真。
   * 生产装配传 citationLocator.fetchChunkSentences；非 Tauri/测试环境天然返回空数组。
   */
  chunkSentences?: (chunkId: string) => Promise<ChunkSentence[]>;
}

/** 已按正文顺序解析并通过别名校验的引用，是本模块的输入单元 */
export interface ResolvedCitation {
  alias: string;
  candidate: SearchCandidateRecord;
}

export interface VerifyQuotesOutcome {
  ok: boolean;
  verified: VerifiedCitationQuote[];
  issues: QuoteVerificationIssue[];
}

/**
 * 取候选的验真语料：book 用整段 chunk 原文（sourceFacts.text），缺失时回落 snippet；
 * web 候选没有「整段原文」概念，只有检索摘要/读页段落，直接用 snippet。
 */
export function verificationCorpusOf(candidate: SearchCandidateRecord): string {
  if (candidate.sourceType === 'book') {
    const text = (candidate.sourceFacts as { text?: unknown }).text;
    if (typeof text === 'string' && text.length > 0) return text;
  }
  return candidate.snippet;
}

/** book 候选的 chunkId（sourceFacts 即 NormalizedBookResult）；web 候选无此概念 */
function chunkIdOf(candidate: SearchCandidateRecord): string | undefined {
  if (candidate.sourceType !== 'book') return undefined;
  const chunkId = (candidate.sourceFacts as { chunkId?: unknown }).chunkId;
  return typeof chunkId === 'string' && chunkId.length > 0 ? chunkId : undefined;
}

/**
 * 句级定位：quote 覆盖到的句子的定位串（EPUB=CFI，PDF="page:N"，Article="para:N"，
 * Transcript="time:起-止"）。定位不到或拿不到句子 → 空数组，调用方按「无句级定位」处理。
 */
async function locatorsFor(
  candidate: SearchCandidateRecord,
  quote: string,
  deps: VerifyQuotesDeps,
): Promise<string[]> {
  if (!deps.chunkSentences) return [];
  const chunkId = chunkIdOf(candidate);
  if (!chunkId) return [];
  const sentences = await deps.chunkSentences(chunkId);
  if (sentences.length === 0) return [];
  const range = locateQuote(quote, sentences);
  if (!range) return [];
  return sentences.slice(range.startIdx, range.endIdx + 1).map(s => s.cfiRange);
}

/**
 * 校验模型声明的逐字引文，并为通过的引用算出句级定位。
 *
 * 三类失败（任一出现即 ok=false，由调用方按既有「全有全无」语义整体拒绝晋升）：
 * - quote_missing：正文引用了某别名，但 citationQuotes 里没有它的引文依据（含整个字段缺失）；
 * - quote_orphan：citationQuotes 里给了某别名的引文，正文却没引用它——多半是模型在编依据；
 * - quote_unverified：引文在该别名对应的材料原文里定位不到（改写/翻译/编造，或抄自 contextText
 *   等未登记文本——这正是本模块要堵的那个洞）。
 *
 * 同一别名给了多条引文时只取第一条：Evidence 的幂等键是 candidate 粒度
 * （ev2_fnv1a(candidateRef)），一个候选只落一条 Evidence，多引文支持留待 range Evidence 设计。
 */
export async function verifyCitationQuotes(
  resolved: ResolvedCitation[],
  citationQuotes: CitationQuote[] | undefined,
  deps: VerifyQuotesDeps = {},
): Promise<VerifyQuotesOutcome> {
  const issues: QuoteVerificationIssue[] = [];
  const verified: VerifiedCitationQuote[] = [];

  const quoteByAlias = new Map<string, string>();
  for (const entry of citationQuotes ?? []) {
    if (!quoteByAlias.has(entry.alias)) quoteByAlias.set(entry.alias, entry.quote);
  }

  const citedAliases = new Set(resolved.map(r => r.alias));
  for (const alias of quoteByAlias.keys()) {
    if (citedAliases.has(alias)) continue;
    issues.push({
      alias,
      code: 'quote_orphan',
      message: `citationQuotes 里给出了别名 ${alias} 的引文依据，但正文并没有引用它。`,
    });
  }

  for (const { alias, candidate } of resolved) {
    const quote = quoteByAlias.get(alias);
    if (quote === undefined || quote.trim().length === 0) {
      issues.push({
        alias,
        code: 'quote_missing',
        message: `正文引用了 ${alias}，但没有在 citationQuotes 里给出它的逐字引文依据。`,
      });
      continue;
    }
    if (!verifyQuote(quote, verificationCorpusOf(candidate))) {
      issues.push({
        alias,
        code: 'quote_unverified',
        message:
          `别名 ${alias} 的引文依据无法在该材料原文中定位——它可能是转述、翻译，`
          + '或来自邻接上下文等未登记为证据的文本。请改用该材料中真实存在的逐字原文，'
          + '或把该论断改挂到确实包含这段原文的别名。',
      });
      continue;
    }
    verified.push({ alias, quote, locators: await locatorsFor(candidate, quote, deps) });
  }

  return { ok: issues.length === 0, verified, issues };
}
