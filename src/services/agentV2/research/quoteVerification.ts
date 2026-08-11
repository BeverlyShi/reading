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
import { sliceByCodePoints } from '../tokens';

/** 引文验真的失败码。与 citationPromotion 既有的 alias 类问题码并列，同样阻断晋升。 */
export type QuoteVerificationCode =
  | 'quote_missing'
  | 'quote_orphan'
  | 'quote_too_short'
  | 'quote_unverified';

/**
 * 引文的最小有效长度（按验真口径归一化后计，即去掉全部空白）。
 *
 * 为什么必须有下限：验真是「归一化后的子串判定」，去空白 + 转小写之后，一个 3~5 字符的通用
 * 片段（"the"、"and"、"因此"）对几乎任何材料都成立。没有下限就等于给了一条绕过通道——模型
 * 随便给个短词就能把任意论断挂到任意别名上，而且这个短词还会成为 Evidence.quote 展示给用户，
 * 比改动前展示整段 snippet 更糟。
 *
 * 取 16：英文约 3 个词、中文约 16 字，都够构成一个有指向性的短句；而提示词本就要求 1~3 句，
 * 正常产出远超此值，这条闸只拦退化输出。
 */
export const MIN_VERIFIABLE_QUOTE_CHARS = 16;

/**
 * 与 citationLocator.verifyQuote 的归一化口径一致：去掉全部空白后计长。
 *
 * 导出供上游「自己造引文」的路径（research/loopDriver.ts systemForcedSubmit）预判：与其把
 * 归一化后不足 MIN_VERIFIABLE_QUOTE_CHARS 的引文送进来白挨一次 quote_too_short + repair，
 * 不如在拼装时就用同一把尺子滤掉。判定口径必须与本模块同源，故从这里导出。
 */
export function normalizedLengthOf(quote: string): number {
  return quote.replace(/\s+/g, '').length;
}

/**
 * P0-2：两条「代码直接拿候选 snippet 当引文」路径的共同准入口径——research/loopDriver.ts
 * systemForcedSubmit（系统代提交草稿）与 answer/fallbackSummaryV2.ts 的候选登记簿兜底摘要。
 * 两处此前各写各的过滤，兜底那侧干脆漏了：coverage 骨架条目 `snippet: ''`（见
 * tools/coverageBooks.ts chapterSkeletonEntry）却 citable=true、alias_ordinal 又最小，
 * 按 ordinal 取前 8 条正好全命中，用户拿到 8 行「（无可展示引文）」占位。
 *
 * 两条门槛：
 *  - 结构占位样本（sourceFacts.structuralSample，reason='skeleton_first_paragraph'）只是章节
 *    标题 + 随机首段，不是能支撑事实性主张的正文证据。不含 resultsFromRead 的
 *    reason='structural_sample'——那类 snippet 是实打实的章节正文，仍可用。
 *  - 截断后仍够得上验真下限：引文依据就是截断后的 snippet，归一化长度不足
 *    MIN_VERIFIABLE_QUOTE_CHARS 的候选既过不了 answerGate，也不值得展示给用户。
 *
 * snippetMaxChars 由调用方传入自己的截断上限（两处取值同为 200，但常量各自归属其所在环节）。
 */
export function isQuotableCandidate(candidate: SearchCandidateRecord, snippetMaxChars: number): boolean {
  if (candidate.sourceFacts.structuralSample) return false;
  return normalizedLengthOf(sliceByCodePoints(candidate.snippet, snippetMaxChars))
    >= MIN_VERIFIABLE_QUOTE_CHARS;
}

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

  // 复核定位结果：locateQuote 在精确子串失败时会退化为「与引文公共子串最长的单句」，阈值只要
  // max(8, 引文一半)，可能选中一句并不包含该引文的句子。而 fetchChunkSentences 会滤掉
  // cfi_range 为空的行，句子序列本就未必能完整还原 chunk 原文，精确匹配失败并不罕见。
  // 命中区间的正文若装不下这段引文，就当作「没有句级定位」——回落段级 CFI 至少落点是对的整段，
  // 比自信地跳到错误的一句强。
  const covered = sentences.slice(range.startIdx, range.endIdx + 1);
  if (!verifyQuote(quote, covered.map(s => s.text).join(' '))) return [];
  return covered.map(s => s.cfiRange);
}

/**
 * 校验模型声明的逐字引文，并为通过的引用算出句级定位。
 *
 * 四类失败（任一出现即 ok=false，由调用方按既有「全有全无」语义整体拒绝晋升）：
 * - quote_missing：正文引用了某别名，但 citationQuotes 里没有它的引文依据（含整个字段缺失）；
 * - quote_orphan：citationQuotes 里给了某别名的引文，正文却没引用它——多半是模型在编依据；
 * - quote_too_short：引文短到对任何材料都成立，验真形同虚设（见 MIN_VERIFIABLE_QUOTE_CHARS）；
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
    if (normalizedLengthOf(quote) < MIN_VERIFIABLE_QUOTE_CHARS) {
      issues.push({
        alias,
        code: 'quote_too_short',
        message:
          `别名 ${alias} 的引文依据太短，无法据此核对（去掉空白后需至少 ${MIN_VERIFIABLE_QUOTE_CHARS} 个字符）。`
          + '请从该材料原文里完整复制一到三句话，而不是只给一个词或短语。',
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
