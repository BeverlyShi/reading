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
 * 摘要用的片段长度。督导不止判相关性，还要判问题是否已解决——200 字曾把关键句切在
 * chunk 中段截掉，导致督导永远看不到能回答问题的那句话、逐轮换措辞重搜也无济于事
 * （见「研究环督导空转与证据边界直出」方案）。800 覆盖绝大多数段落 chunk（chunk 上限
 * 1500 字），且单轮 payload 上界可控：6 命中 × 800 字 ≈ 5k token/动作。
 */
const SNIPPET_CHARS = 800;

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
): NormalizedSearchResult {
  const { chunk } = hit;
  const bookTitle = bookTitles.get(chunk.bookId) ?? chunk.bookId;
  return {
    resultRef: bookResultRef(chunk.bookId, chunk.id),
    actionId: action.actionId,
    questionId: action.questionId,
    source: 'book',
    title: hit.chapterTitle ? `${bookTitle} · ${hit.chapterTitle}` : bookTitle,
    snippet: chunk.text.slice(0, SNIPPET_CHARS),
    // 缺 cfiStart 的 chunk 拼不出合法 BookEvidence.locator，只能供判断不能当证据
    citable: Boolean(chunk.cfiStart),
    book: {
      bookRef: bookRef(chunk.bookId),
      bookTitle,
      ...(hit.chapterTitle ? { chapterTitle: hit.chapterTitle } : {}),
      chunkId: chunk.id,
      text: chunk.text,
      ...(chunk.cfiStart ? { cfiStart: chunk.cfiStart } : {}),
      ...(chunk.cfiEnd ? { cfiEnd: chunk.cfiEnd } : {}),
      // P0-3B：Contextual Retrieval 注释（BEV-368 §8.4）。截断在协议边界完成，不把裁剪
      // 责任留给下游各消费点各判一次。
      ...(chunk.contextText
        ? { contextNote: sliceByCodePoints(chunk.contextText, NOTE_MAX_CHARS_PER_CANDIDATE) }
        : {}),
    },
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
    const result = toResult(hit, input.action, input.bookTitles);
    if (seen.has(result.resultRef)) continue;
    seen.add(result.resultRef);
    results.push(result);
  }
  return results;
}
