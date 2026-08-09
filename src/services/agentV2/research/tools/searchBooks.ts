/**
 * research/tools/searchBooks.ts — 书内语义检索适配（BEV-363）
 *
 * 薄适配层：semanticSearchService 的命中 → NormalizedSearchResult。刻意不复用 V1 的
 * aiChatTools.executeToolCalls——那条路径与 BookContext / 认怂账本 / 画布深度耦合，
 * 套进 V2 等于把旧链路的状态一起拖进来。
 *
 * 命中的 chunk 自带整段原文与 CFI，代码在这里就把它们收下（BEV-363 决策一/二）：
 * 模型全程只看到 snippet 与 resultRef，没有机会撰写或篡改引文。
 *
 * P0-3B（BEV-368 §8.4）：chunk.contextText（Contextual Retrieval 注释，见
 * contextAnnotationService.ts）随命中一并带出，截断后写入 contextNote——non-citable
 * 导航信息，只帮助模型判断"为什么命中"，不进 citationQuotes/事实主张来源（那仍是
 * evidenceText/text 原文的专属职责）。
 */

import {
  getChapterChunkIds,
  searchAcrossBooks,
  searchSimilarChunks,
  type RetrievalPipelineTrace,
  type SemanticSearchHit,
} from '../../../semanticSearchService';
import {
  bookRef,
  chapterRef,
  parseRef,
  type EvidenceGoal,
  type NormalizedSearchResult,
  type SearchAction,
} from '../../protocol';
import { traceRetrieval, traceRetrievalPipeline } from '../../../aiChatTrace';
import { BOOK_SEARCH_TOP_K, NOTE_MAX_CHARS_PER_CANDIDATE } from '../limits';
import { sliceByCodePoints } from '../../tokens';
import { bookResultRef } from './resultRef';
import { groupCoverageRefs, searchCoverageBooks, type CoverageBooksResult } from './coverageBooks';

export interface BookSearchDeps {
  searchSimilarChunks: (
    bookId: string,
    query: string,
    topK: number,
    opts?: { rerank?: boolean; chapterChunkIds?: string[]; onPipelineTrace?: (trace: RetrievalPipelineTrace) => void },
  ) => Promise<SemanticSearchHit[]>;
  searchAcrossBooks: (
    bookIds: string[], query: string, kPerBook: number,
    opts?: { rerank?: boolean; onPipelineTrace?: (trace: RetrievalPipelineTrace) => void },
  ) => Promise<SemanticSearchHit[]>;
  getChapterChunkIds: (bookId: string, href: string) => Promise<string[]>;
  searchCoverage: (
    input: { actionId: string; targetRef: string; targetRefs?: string[] },
  ) => Promise<CoverageBooksResult>;
}

export interface BookSearchInput {
  action: SearchAction;
  /** 本次可检索的书 id 全集（来自 resourceResolver.searchableBookIds） */
  searchableBookIds: string[];
  /** bookId → 书名。SemanticSearchHit 只带 bookId，而 BookEvidence 要书名 */
  bookTitles: Map<string, string>;
  evidenceGoal?: EvidenceGoal;
  /** gate 已校验并保留粒度的精确 ref。 */
  resolvedTargetRefs?: string[];
}

/**
 * 逐名次的摘录预算（下标即交付名次，超出长度按末位值兜底）。
 *
 * 改动前是全名次统一 `slice(0, 800)` 的盲切。真实事故：命中 chunk 全长 989 字，定义句在
 * 第 599 字、症状句在第 718 字，800 那一刀正好把症状句切成半句（`difficulty fal`），
 * 模型据此认定证据不完整，又空转了三轮。为省 189 字丢掉答案是纯亏——书的行文习惯是
 * 先铺垫后给结论，结论天然落在段尾，正是被切的位置。
 *
 * 名次靠前给得更多（更可能是答案所在），但靠后的**不低于改动前的 800**：真实 trace 里
 * 标准答案出现在交付第 4 名的候选里（锚点落在第 539/739 字），把尾部候选压缩成短摘要会
 * 直接切掉它。只有在模型能按需展开候选全文（尚未实现）之后，才谈得上压缩尾部。
 */
const SNIPPET_BUDGET_BY_RANK = [1400, 1000, 1000, 900, 900, 900];

/**
 * 回退到句子边界的最低保留比例。刻意设得很高（宁可切在句中，也不要为了「切得好看」
 * 丢掉整句内容）——引文验真读的是 sourceFacts.text 全文（见 quoteVerification.ts），
 * 摘录切在句中不影响引用合法性；而回退过头会丢掉真正的答案句：上面那个 989 字的
 * chunk，若回退到 800 以内的上一个句号，会把第 739 字的症状句整句切掉，比硬切更糟。
 */
const SENTENCE_BACKOFF_MIN_RATIO = 0.9;

const QUERY_STOP_WORDS = new Set([
  'about', 'according', 'author', 'book', 'does', 'from', 'have', 'into', 'that', 'the', 'their',
  'these', 'this', 'what', 'when', 'where', 'which', 'with', 'why',
]);

interface TextSpan {
  start: number;
  end: number;
}

function snippetBudgetForRank(rank: number): number {
  return SNIPPET_BUDGET_BY_RANK[Math.min(rank, SNIPPET_BUDGET_BY_RANK.length - 1)];
}

function sentenceSpans(text: string): TextSpan[] {
  const spans: TextSpan[] = [];
  const boundary = /[.!?。！？…]+["'”’\)\]]*|\n+/g;
  let start = 0;
  for (let match = boundary.exec(text); match; match = boundary.exec(text)) {
    const end = match.index + match[0].length;
    if (text.slice(start, end).trim()) spans.push({ start, end });
    start = end;
  }
  if (text.slice(start).trim()) spans.push({ start, end: text.length });
  return spans;
}

function queryTerms(query: string): string[] {
  const terms = query.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const expanded = terms.flatMap(term => {
    if (!/^\p{Script=Han}+$/u.test(term) || term.length <= 4) return [term];
    const grams: string[] = [];
    for (const width of [4, 3, 2]) {
      for (let i = 0; i <= term.length - width; i += 1) grams.push(term.slice(i, i + width));
    }
    return grams;
  });
  return [...new Set(expanded)]
    .filter(term => term.length >= 2 && !QUERY_STOP_WORDS.has(term))
    .sort((a, b) => b.length - a.length);
}

function querySentence(text: string, query: string): TextSpan | undefined {
  const normalized = text.toLocaleLowerCase();
  const terms = queryTerms(query).filter(term => normalized.includes(term));
  if (terms.length === 0) return undefined;

  let best: { span: TextSpan; score: number } | undefined;
  for (const span of sentenceSpans(text)) {
    const sentence = normalized.slice(span.start, span.end);
    const score = terms.reduce((sum, term) => sentence.includes(term) ? sum + term.length ** 2 : sum, 0);
    if (score > 0 && (!best || score > best.score)) best = { span, score };
  }
  return best?.span;
}

function excerptAroundSentence(text: string, target: TextSpan, budget: number): string {
  const spans = sentenceSpans(text);
  const targetIndex = spans.findIndex(span => span.start === target.start && span.end === target.end);
  if (targetIndex < 0) return sliceByCodePoints(text, budget);
  if (Array.from(text.slice(target.start, target.end)).length > budget) {
    return sliceByCodePoints(text.slice(target.start), budget);
  }

  let left = targetIndex;
  let right = targetIndex;
  let expanded = true;
  while (expanded) {
    expanded = false;
    if (right + 1 < spans.length
      && Array.from(text.slice(spans[left].start, spans[right + 1].end)).length <= budget) {
      right += 1;
      expanded = true;
    }
    if (left > 0
      && Array.from(text.slice(spans[left - 1].start, spans[right].end)).length <= budget) {
      left -= 1;
      expanded = true;
    }
  }
  return text.slice(spans[left].start, spans[right].end);
}

/**
 * 按名次生成候选摘录：短 chunk 整段给；超预算且 query 能在原文找到词面锚点时，优先交付
 * 命中句及其相邻完整句，避免答案句恰好落在前缀预算边界时被腰斩。没有词面锚点时维持既有
 * 保守前缀策略。纯函数，导出供单测直接驱动。
 */
export function excerptForRank(text: string, rank: number, query = ''): string {
  const budget = snippetBudgetForRank(rank);
  if (text.length <= budget) return text;
  const target = querySentence(text, query);
  if (target) return excerptAroundSentence(text, target, budget);
  const hard = sliceByCodePoints(text, budget);
  const floor = Math.floor(budget * SENTENCE_BACKOFF_MIN_RATIO);
  // 每次新建正则，避免模块级 /g 正则的 lastIndex 在调用间残留。
  const sentenceEnd = /[.!?。！？…]["'”’)\]]*/g;
  let cut = -1;
  for (let m = sentenceEnd.exec(hard); m; m = sentenceEnd.exec(hard)) {
    const end = m.index + m[0].length;
    if (end >= floor) cut = end;
  }
  return cut > 0 ? hard.slice(0, cut) : hard;
}

/**
 * action.targetRefs 把检索收窄到指定资源。章节 ref 归到所属书——语义检索的粒度是书，
 * 章节级过滤留给作答层按 CFI 定位，这里不假装能做到。
 */
function targetBookIds(input: BookSearchInput): string[] {
  const refs = input.resolvedTargetRefs ?? input.action.targetRefs ?? [];
  if (refs.length === 0) return input.searchableBookIds;
  const wanted = new Set<string>();
  for (const ref of refs) {
    const parsed = parseRef(ref);
    if (parsed && (parsed.kind === 'book' || parsed.kind === 'chapter')) wanted.add(parsed.id);
  }
  const narrowed = input.searchableBookIds.filter(id => wanted.has(id));
  // 收窄后为空说明指定资源都不可检索：返回空而非退回全集，
  // 悄悄扩大范围比搜不到更糟——那会拿别的书的内容去回答一个限定了书的问题。
  return narrowed;
}

function targetRefs(input: BookSearchInput): string[] {
  const refs = input.resolvedTargetRefs ?? input.action.targetRefs ?? [];
  return refs.length > 0 ? refs : targetBookIds(input).map(bookRef);
}

function toResult(
  hit: SemanticSearchHit,
  action: SearchAction,
  bookTitles: Map<string, string>,
  rank: number,
): NormalizedSearchResult {
  const { chunk } = hit;
  const bookTitle = bookTitles.get(chunk.bookId) ?? chunk.bookId;
  const snippet = excerptForRank(chunk.text, rank, action.query);
  const contextNote = chunk.contextText
    ? sliceByCodePoints(chunk.contextText, NOTE_MAX_CHARS_PER_CANDIDATE)
    : undefined;
  return {
    resultRef: bookResultRef(chunk.bookId, chunk.id),
    actionId: action.actionId,
    questionId: action.questionId,
    source: 'book',
    title: hit.chapterTitle ? `${bookTitle} · ${hit.chapterTitle}` : bookTitle,
    snippet,
    snippetSourceChars: chunk.text.length,
    // 缺 cfiStart 的 chunk 拼不出合法 BookEvidence.locator，只能供判断不能当证据
    citable: Boolean(chunk.cfiStart),
    book: {
      bookRef: bookRef(chunk.bookId),
      bookTitle,
      ...(hit.chapterTitle ? { chapterTitle: hit.chapterTitle } : {}),
      // 阶段 5（§3.7）：命中所属章节的稳定 ref，Coverage Policy 据此判定遍历单元状态。
      // href 未随命中带出（旧桩/无章节结构）时不设置——宁可判为「不归属任何单元」，
      // 也不用章节标题这种人类可读串充当主键。
      ...(hit.chapterHref ? { coverageUnitRef: chapterRef(chunk.bookId, hit.chapterHref) } : {}),
      chunkId: chunk.id,
      text: chunk.text,
      ...(chunk.cfiStart ? { cfiStart: chunk.cfiStart } : {}),
      ...(chunk.cfiEnd ? { cfiEnd: chunk.cfiEnd } : {}),
      // P0-3B：Contextual Retrieval 注释（BEV-368 §8.4）。截断在协议边界完成，不把裁剪
      // 责任留给下游各消费点各判一次。
      ...(contextNote ? { contextNote } : {}),
    },
    ...(chunk.contextText ? { contextNoteSourceChars: chunk.contextText.length } : {}),
    ...(hit.directRead ? { directRead: true } : {}),
    sourceCoverage: {
      sourceRef: action.targetRefs?.find(ref => {
        const parsed = parseRef(ref);
        return parsed?.id === chunk.bookId;
      }) ?? bookRef(chunk.bookId),
      coverage: hit.directRead ? 'complete' : 'partial',
      reason: hit.directRead ? 'full_text_loaded' : 'semantic_hits',
    },
  };
}

export async function searchBooks(
  input: BookSearchInput,
  deps: Partial<BookSearchDeps> = {},
): Promise<NormalizedSearchResult[]> {
  const single = deps.searchSimilarChunks ?? searchSimilarChunks;
  const across = deps.searchAcrossBooks ?? searchAcrossBooks;
  const chapterIds = deps.getChapterChunkIds ?? getChapterChunkIds;
  const coverage = deps.searchCoverage ?? searchCoverageBooks;
  const bookIds = targetBookIds(input);
  if (bookIds.length === 0) return [];

  if ((input.evidenceGoal ?? 'relevance') === 'coverage') {
    // section 多章节 bootstrap（BEV-368 后续「结构范围纠偏」）：同一本书的多个章节 ref
    // 合并成一组，走 searchCoverageBooks 的多章节分支（一次调用、共享 COVERAGE_MAX_CHARS
    // 预算），不退化成 N 次独立读取；不同书的 ref 各自单独成组，保留一书一调用行为。
    const groups = groupCoverageRefs(targetRefs(input));
    const batches = await Promise.all(groups.map(refs => coverage({
      actionId: input.action.actionId,
      targetRef: refs[0],
      ...(refs.length > 1 ? { targetRefs: refs } : {}),
    })));
    return batches.flatMap(batch => batch.results.map((result, index) => ({
      ...result,
      ...(index === 0 && batch.contextText ? { coverageContext: batch.contextText } : {}),
    })));
  }

  const exactChapter = targetRefs(input).length === 1 ? parseRef(targetRefs(input)[0]) : null;
  const chapterChunkIds = exactChapter?.kind === 'chapter' && exactChapter.extra
    ? await chapterIds(exactChapter.id, exactChapter.extra)
    : undefined;
  // 精确章节解析失败时返回空，禁止静默退化成整书。
  if (exactChapter?.kind === 'chapter' && chapterChunkIds?.length === 0) return [];

  const hits = bookIds.length === 1
    ? await single(bookIds[0], input.action.query, BOOK_SEARCH_TOP_K, {
        rerank: true,
        ...(chapterChunkIds ? { chapterChunkIds } : {}),
        onPipelineTrace: traceRetrievalPipeline,
      })
    : await across(bookIds, input.action.query, BOOK_SEARCH_TOP_K, { rerank: true, onPipelineTrace: traceRetrievalPipeline });
  // BEV-366：细粒度检索 trace（逐条命中 console + 落盘），口径与 V1 aiChatTools 一致
  traceRetrieval(input.action.query, hits, bookIds.length > 1);
  // P1-3b：检索管线紧凑候选谱系（kind='retrieval_pipeline'）——见 onPipelineTrace 回调

  // 同一 chunk 可能被跨书合并重复带回，按 resultRef 去重
  const seen = new Set<string>();
  const results: NormalizedSearchResult[] = [];
  for (const hit of hits) {
    // 名次取「去重后的交付序号」而不是 hits 下标：模型看到的是 results 的顺序，摘录预算
    // 必须按同一把尺子分配，否则跨书重复命中会让后面的候选凭空少拿额度。
    const result = toResult(hit, input.action, input.bookTitles, results.length);
    if (seen.has(result.resultRef)) continue;
    seen.add(result.resultRef);
    results.push(result);
  }
  return results;
}
