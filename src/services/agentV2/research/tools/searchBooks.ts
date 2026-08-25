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
 *
 * RAG 可引用邻接扩展（P0/P1）：命中 chunk 的前后块/同结构组兄弟块在**标准化阶段**就晋升为
 * 正式候选（见 expandStructuralNeighbors）。答案常常被分块边界切到隔壁块——此前它只能以
 * deliveryContext 的 non-citable 邻接正文出现，Gate 判不了、Compose 引不了。晋升之后它与
 * 普通命中完全同构：自己的 resultRef / chunkId / 正文 / CFI，登记链照常给它独立的 src_N。
 */

import {
  fetchNeighborChunks,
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
import { hitToSearchResult } from '@reading/core/tools';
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
  fetchNeighborChunks: (anchorChunkIds: string[]) => Promise<Map<string, SemanticSearchHit[]>>;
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
 * 结构邻接候选（origin='structural_neighbor'）的独立摘录预算：不参与上面的名次分档，
 * 也不改变任何锚点的档位——邻接块一律追加在锚点之后，走这一档低预算。
 *
 * 账本（对齐 limits.ts TRANSCRIPT_CALL_MAX_CHARS = 7000）：
 *   锚点 snippet 上界 1400+1000+1000+900+900+900 = 6100
 *   邻接 snippet      2 × 400                    =  800
 *   context_note      运行时预算清零（NOTE_TOTAL_BUDGET_CHARS = 0）
 *   合计 6900 ≤ 7000——邻接候选登记了 alias 就一定带得出正文，不会被 enforceCallBudget
 *   从末位清成「有别名没内容」的空壳。
 */
const ADJACENT_CANDIDATE_SNIPPET_CHARS = 400;

/** 只扩展 rerank 名次最靠前的这几个锚点：结构扩展是修复分块边界，不是用邻接窗口替代检索。 */
const NEIGHBOR_ANCHOR_LIMIT = 2;

/** 单次检索交付的候选总数上限（锚点 + 邻接）。超出部分丢弃排在后面的邻居，锚点永不被挤掉。 */
const MAX_CANDIDATES_WITH_NEIGHBORS = 8;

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
  return excerptWithBudget(text, snippetBudgetForRank(rank), query);
}

/**
 * 同上，但预算由调用方显式给出——结构邻接候选走独立低档预算（ADJACENT_CANDIDATE_SNIPPET_CHARS），
 * 不占名次分档。excerptForRank 只是「按名次取预算」的薄壳，两者共用同一套摘录策略。
 */
export function excerptWithBudget(text: string, budget: number, query = ''): string {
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

interface ResultOptions {
  /** 交付名次，决定摘录预算档位；邻接候选走独立低档预算，这个值对它无意义 */
  rank: number;
  origin: 'search_anchor' | 'structural_neighbor';
}

function toResult(
  hit: SemanticSearchHit,
  action: SearchAction,
  bookTitles: Map<string, string>,
  opts: ResultOptions,
): NormalizedSearchResult {
  const { chunk } = hit;
  // 与无头侧共用的那几个字段（bookRef/bookTitle/chapterTitle/chunkId/citable）一律取自共享映射，
  // 不在这里再手搬一遍——两侧各搬一份时任一侧漏字段都无声（见 core 的 hitToSearchResult.ts）
  const shared = hitToSearchResult(hit, bookTitles);
  const bookTitle = shared.book.bookTitle;
  const snippet = opts.origin === 'structural_neighbor'
    ? excerptWithBudget(chunk.text, ADJACENT_CANDIDATE_SNIPPET_CHARS, action.query)
    : excerptForRank(chunk.text, opts.rank, action.query);
  const contextNote = chunk.contextText
    ? sliceByCodePoints(chunk.contextText, NOTE_MAX_CHARS_PER_CANDIDATE)
    : undefined;
  return {
    resultRef: bookResultRef(chunk.bookId, chunk.id),
    actionId: action.actionId,
    questionId: action.questionId,
    source: 'book',
    title: shared.book.chapterTitle ? `${bookTitle} · ${shared.book.chapterTitle}` : bookTitle,
    snippet,
    snippetSourceChars: chunk.text.length,
    // 缺 cfiStart 的 chunk 拼不出合法 BookEvidence.locator，只能供判断不能当证据
    citable: shared.citable,
    book: {
      ...shared.book,
      // 阶段 5（§3.7）：命中所属章节的稳定 ref，Coverage Policy 据此判定遍历单元状态。
      // href 未随命中带出（旧桩/无章节结构）时不设置——宁可判为「不归属任何单元」，
      // 也不用章节标题这种人类可读串充当主键。
      ...(hit.chapterHref ? { coverageUnitRef: chapterRef(chunk.bookId, hit.chapterHref) } : {}),
      text: chunk.text,
      ...(chunk.cfiStart ? { cfiStart: chunk.cfiStart } : {}),
      ...(chunk.cfiEnd ? { cfiEnd: chunk.cfiEnd } : {}),
      // P0-3B：Contextual Retrieval 注释（BEV-368 §8.4）。截断在协议边界完成，不把裁剪
      // 责任留给下游各消费点各判一次。
      ...(contextNote ? { contextNote } : {}),
      origin: opts.origin,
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

/**
 * 结构邻接扩展（RAG 可引用邻接扩展 P0/P1）：把排名靠前锚点的前后块/同结构组兄弟块
 * 晋升成拥有独立 resultRef 的正式候选，登记链随后给它们各自的 src_N。
 *
 * 三条不可破的约束：
 *  1. 邻接候选**一律追加在全部锚点之后**——snippet 在登记时固化、重放只读库，邻居插到
 *     锚点前面会把真实命中永久压到低预算档；
 *  2. 与锚点共用同一个 seen 集合去重——邻居撞上锚点、或两个锚点共享同一个中间块，都只
 *     登记一次（同 chunk 两个 alias 会让模型看到同一段材料挂两个编号）；
 *  3. 总候选数封顶 MAX_CANDIDATES_WITH_NEIGHBORS，超出丢弃排在后面的邻居，锚点不受影响。
 *
 * 跳过 directRead 命中：短书整本已经进候选（且交付层还会附全文），再扩邻接纯属重复。
 */
async function expandStructuralNeighbors(
  results: NormalizedSearchResult[],
  seen: Set<string>,
  input: BookSearchInput,
  fetchNeighbors: BookSearchDeps['fetchNeighborChunks'],
): Promise<NormalizedSearchResult[]> {
  if (results.length >= MAX_CANDIDATES_WITH_NEIGHBORS) return [];
  const anchors = results
    .filter(result => result.source === 'book' && result.book && !result.directRead)
    .slice(0, NEIGHBOR_ANCHOR_LIMIT);
  if (anchors.length === 0) return [];

  const neighborsByAnchor = await fetchNeighbors(anchors.map(anchor => anchor.book!.chunkId));
  const neighbors: NormalizedSearchResult[] = [];
  for (const anchor of anchors) {
    for (const hit of neighborsByAnchor.get(anchor.book!.chunkId) ?? []) {
      if (results.length + neighbors.length >= MAX_CANDIDATES_WITH_NEIGHBORS) return neighbors;
      const result = toResult(hit, input.action, input.bookTitles, {
        rank: results.length + neighbors.length,
        origin: 'structural_neighbor',
      });
      if (seen.has(result.resultRef)) continue;
      seen.add(result.resultRef);
      neighbors.push(result);
    }
  }
  return neighbors;
}

export async function searchBooks(
  input: BookSearchInput,
  deps: Partial<BookSearchDeps> = {},
): Promise<NormalizedSearchResult[]> {
  const single = deps.searchSimilarChunks ?? searchSimilarChunks;
  const across = deps.searchAcrossBooks ?? searchAcrossBooks;
  const chapterIds = deps.getChapterChunkIds ?? getChapterChunkIds;
  const coverage = deps.searchCoverage ?? searchCoverageBooks;
  const neighbors = deps.fetchNeighborChunks ?? fetchNeighborChunks;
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
    const result = toResult(hit, input.action, input.bookTitles, {
      rank: results.length,
      origin: 'search_anchor',
    });
    if (seen.has(result.resultRef)) continue;
    seen.add(result.resultRef);
    results.push(result);
  }

  // 结构邻接扩展：答案常常落在命中块的前一块（定义）或后一块（症状清单）里，此前它们只能以
  // 无 alias 的 contextText 出现，Gate 判不了、Compose 引不了。查库失败静默降级为纯锚点结果
  // ——邻接是增强，不该让一次 DB 异常把整条检索打掉。
  try {
    results.push(...await expandStructuralNeighbors(results, seen, input, neighbors));
  } catch (e) {
    console.warn('[agentV2] 结构邻接扩展失败，本次只交付检索锚点:', e);
  }
  return results;
}
