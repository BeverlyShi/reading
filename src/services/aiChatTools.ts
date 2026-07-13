/**
 * aiChatTools.ts — 对话 Agent 的工具执行（从 aiChatService.sendMessage 拆出的闭包）。
 * 三个工具：search_books（RAG 检索）、summarize_to_canvas（落卡）、read_section（精读）。
 * 跨轮共享状态经 ToolRunState 显式传入（原闭包变量）。行为与拆分前一致。
 */

import type { LlmMessage, LlmToolCall } from './llm/types';
import { searchSimilarChunks, searchAcrossBooks, type SemanticSearchHit } from './semanticSearchService';
import { formatToolResult, formatCrossBookResult, formatNoIndexResult, formatUnindexedNote } from './prompts/chat';
import { isBookSearchable, getBookIndexState, type BookIndexState } from './bookAnalysisService';
import { executeReadSection } from './aiChatReadSection';
import { judgeWeakHit, getRerankThresholds, detectQueryLang } from './rerankService';
import { webSearch } from './webSearchService';
import { readWebpage } from './webReadService';
import type { BookContext, CitationCandidate, SendMessageCallbacks } from './aiChatService';
import * as trace from './aiChatTrace';

const MAX_CALLS_PER_ROUND = 5; // 单轮最多执行 5 个工具调用（防模型失控扫库）
const CROSS_K_PER_BOOK = 2;    // 二期跨书：每本书取的段数（成本预算）
const CROSS_TOTAL_CAP = 10;    // 二期跨书：合并后回灌的段落总数上限（成本封顶）

// BEV-328：弱命中判定已移到 rerankService 的 judgeWeakHit 函数（支持精排分数）

/** 一次提问内、跨工具轮共享的可变状态（原 sendMessage 里的闭包变量）。 */
export interface ToolRunState {
  /** 累计候选段落（index 与 [段落 N] 全局对齐） */
  sources: CitationCandidate[];
  /** 已见 chunk id（跨轮去重） */
  seenChunkIds: Set<string>;
  /** 是否已走过检索（决定回答轮是否注入引用标注规则） */
  withCitation: boolean;
  /** summarize_to_canvas 结果（同一次提问只执行一次，其余复用） */
  summarizeResult: string | null;
  /** BEV-313 D2：连续弱命中轮数（用于认怂出口触发）。弱命中 +1，强命中清零 */
  consecutiveWeakRounds: number;
  /** BEV-329：web 侧连续弱命中轮数（独立于 book 计数） */
  consecutiveWeakWebRounds?: number;
  /** BEV-313 D2：本轮是否发生过检索（用于守门观察的 searchedThisTurn 参数） */
  didSearch: boolean;
  /** BEV-313 D3：守门打回标志（同一用户消息最多打回 1 次） */
  bounced?: boolean;
  /** BEV-324 S6-③：研究环退出闸门打回标志（防止无限循环，最多打回 1 次） */
  exitBounced?: boolean;
  /** BEV-329：web 搜索调用计数（每轮上限 3） */
  webSearchCalls?: number;
  /** BEV-329：网页读取调用计数（每轮上限 2） */
  readWebpageCalls?: number;
  /** BEV-329：web 缓存（URL → { title, snippet, extractContent?, publishedAt?, fetchedAt }) */
  webCache?: Map<string, any>;
  /** BEV-329：已尝试 web 搜索的子问题 id 集合（用于升级链守门） */
  webAttemptedQIds?: Set<string>;
  /** BEV-329：web 服务不可用标志（防死锁：no_coverage 放行不再需尝试 web） */
  webUnavailable?: boolean;
}

export function newToolRunState(): ToolRunState {
  return {
    sources: [],
    seenChunkIds: new Set(),
    withCitation: false,
    summarizeResult: null,
    consecutiveWeakRounds: 0,
    consecutiveWeakWebRounds: 0,
    didSearch: false,
    webSearchCalls: 0,
    readWebpageCalls: 0,
    webCache: new Map(),
    webAttemptedQIds: new Set(),
    webUnavailable: false,
  };
}

/**
 * 执行一轮工具调用，返回 tool 角色的回灌消息。原 sendMessage 内嵌闭包，拆出后
 * 把闭包变量收进 state 显式传递；ctx/userMsg/cb 为本次提问的上下文与回调。
 */
export async function executeToolCalls(
  toolCalls: LlmToolCall[],
  ctx: BookContext,
  userMsg: string,
  cb: SendMessageCallbacks,
  state: ToolRunState,
  ledger?: any,  // BEV-324 S6-②：账本（用于 read_section 的 E 锚点精读）
  round?: number,  // BEV-317 D2-②：研究轮次编号（用于 trace action）
): Promise<LlmMessage[]> {
  const toolMsgs: LlmMessage[] = [];
  const capped = toolCalls.slice(0, MAX_CALLS_PER_ROUND);
  // 多查并行时每查取 3 段、单查取 5 段：控制回灌 token 总量
  const kPerQuery = capped.length > 1 ? 3 : 5;
  for (const tc of capped) {
    let resultText: string;
    if (tc.function?.name === 'summarize_to_canvas') {
      // 总结到画布：交回 ChatPanel/useCanvasExtract.runSummarize 执行真正的多卡提炼
      //（内部用 v4-pro）；同轮多次调用只执行一次，其余复用结果
      if (state.summarizeResult == null) {
        let scope: 'since_last' | 'all' = 'since_last';
        try {
          if (JSON.parse(tc.function?.arguments ?? '{}').scope === 'all') scope = 'all';
        } catch { /* 默认 since_last */ }
        const r = await cb.onSummarize?.({ scope });
        state.summarizeResult = r && r.count > 0
          ? `已把讨论整理成 ${r.count} 张结论卡放到画布${r.titles.length ? `（主题：${r.titles.join('、')}）` : ''}。请用一句话向用户确认这件事，并提示可在画布查看。`
          : '没有可总结的新讨论内容，请如实告知用户。';
      }
      resultText = state.summarizeResult;
    } else if (tc.function?.name === 'read_section') {
      // BEV-321 D2：精读连续原文。
      // 编号复用：已在 sources 里的段落沿用旧编号、新段落分配递增编号。
      // consecutiveWeakRounds 不变（精读无相关度分，既不累加也不清零）。
      // BEV-324 S6-②：支持 E 锚点精读（需要 ledger）
      const readSectionArgs = tc.function?.arguments ?? '{}';
      resultText = await executeReadSection(readSectionArgs, ctx, state, ledger);
      // BEV-317 D2-②：read_section 工具行动落盘
      if (round !== undefined) {
        let argsSummary = '';
        try {
          const parsed = JSON.parse(readSectionArgs);
          const parts = [];
          if (typeof parsed.evidence === 'number') {
            parts.push(`evidence=${parsed.evidence}`);
          }
          if (typeof parsed.paragraph === 'number') {
            parts.push(`paragraph=${parsed.paragraph}`);
          }
          if (typeof parsed.before === 'number') {
            parts.push(`before=${parsed.before}`);
          }
          if (typeof parsed.after === 'number') {
            parts.push(`after=${parsed.after}`);
          }
          argsSummary = parts.length > 0 ? parts.join(' ') : '无参数';
        } catch {
          argsSummary = '参数解析失败';
        }
        trace.traceAction('read_section', round, argsSummary, resultText);
      }
    } else if (tc.function?.name === 'web_search') {
      // BEV-329：联网搜索（薄钩子，实现在 webSearchService）
      const MAX_WEB_SEARCH = 3;
      if ((state.webSearchCalls ?? 0) >= MAX_WEB_SEARCH) {
        resultText = `本轮联网搜索已达上限（${MAX_WEB_SEARCH} 次），请基于已有结果回答。`;
      } else {
        try {
          const args = JSON.parse(tc.function?.arguments ?? '{}');
          const query = args.query ?? '';
          const freshness = args.freshness;
          const q_ids: string[] = args.q_ids || [];

          if (!query.trim()) {
            resultText = '搜索词不能为空。';
          } else {
            // 调用搜索
            const searchResult = await webSearch(query, { freshness });
            const { results, isWeakHit, unavailable, traceMeta } = searchResult;

            // 标记已尝试 web（升级链守门）——无论是否有结果，只要调用了 web_search
            q_ids.forEach((qid) => state.webAttemptedQIds?.add(qid));

            // 防死锁：若不可用，也当作「已尝试」
            if (unavailable) {
              state.consecutiveWeakWebRounds = 0; // 重置 web 弱命中计数（链路不可用不算弱）
              state.webUnavailable = true; // 标记 web 不可用，守门放行 no_coverage
              // 落盘升级事件
              trace.traceEscalation({
                trigger: 'web_unavailable',
                qIds: q_ids,
                round,
              });
            } else {
              // 更新 web 弱命中计数
              if (isWeakHit) {
                state.consecutiveWeakWebRounds = (state.consecutiveWeakWebRounds ?? 0) + 1;
              } else {
                state.consecutiveWeakWebRounds = 0;
              }
            }

            // 更新缓存
            results.forEach((r) => {
              state.webCache?.set(r.url, {
                title: r.title,
                snippet: r.snippet,
                siteName: r.siteName,
                publishedAt: r.publishedAt,
                fetchedAt: new Date().toISOString(),
              });
            });

            // 格式化结果
            if (unavailable) {
              resultText = '联网检索暂不可用，请稍候或依赖书内检索。';
            } else if (results.length === 0) {
              resultText = '网上未找到相关内容。';
            } else {
              resultText = results
                .map(
                  (r, i) =>
                    `[网页 ${i + 1}] ${r.title}\n站点: ${r.siteName || '未知'}\n摘录: ${r.snippet}\nURL: ${r.url}`,
                )
                .join('\n\n');
            }

            // trace
            // 不可用也要落 trace（否则排障只能靠 escalation 事件旁敲侧击）
            if (round !== undefined && traceMeta) {
              trace.traceWebSearch({
                query,
                provider: traceMeta.provider,
                fallbackTriggered: traceMeta.fallbackTriggered,
                preRerankCount: traceMeta.preRerankCount,
                afterRerankCount: traceMeta.afterRerankCount,
                filteredCount: traceMeta.filteredCount,
                isWeakHit: traceMeta.isWeakHit,
                unavailable: traceMeta.unavailable,
                freshness: traceMeta.freshness,
                retriedWithoutFreshness: traceMeta.retriedWithoutFreshness,
                round,
              });
            }

            state.webSearchCalls = (state.webSearchCalls ?? 0) + 1;
          }
        } catch (err) {
          resultText = `搜索失败: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    } else if (tc.function?.name === 'read_webpage') {
      // BEV-329：网页内容读取（薄钩子）
      const MAX_READ_PAGE = 2;
      if ((state.readWebpageCalls ?? 0) >= MAX_READ_PAGE) {
        resultText = `本轮网页读取已达上限（${MAX_READ_PAGE} 次），请基于已有结果回答。`;
      } else {
        try {
          const args = JSON.parse(tc.function?.arguments ?? '{}');
          const url = args.url ?? '';

          if (!url.trim()) {
            resultText = '网址不能为空。';
          } else {
            // 调用读取
            const result = await readWebpage(url);

            if (!result) {
              resultText = '无法读取该网页。';
            } else {
              // 更新缓存
              state.webCache?.set(url, {
                title: result.title,
                extractContent: result.content,
                fetchedAt: new Date().toISOString(),
              });

              // 格式化结果
              const truncatedNote = result.truncated ? '【内容已截断】' : '';
              resultText = `网页标题: ${result.title || '未知'}\n\n${result.content}${truncatedNote}`;

              // trace
              if (round !== undefined) {
                trace.traceWebRead({
                  url,
                  contentLength: result.content.length,
                  truncated: result.truncated,
                  round,
                });
              }
            }

            state.readWebpageCalls = (state.readWebpageCalls ?? 0) + 1;
          }
        } catch (err) {
          resultText = `读取失败: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    } else {
      // search_books：解析 query + 可选 book_ids；检索模式（单书锚点 / 指定书 / 跨书）由
      // routeSearch【一次定死】——回灌格式与候选溯源都跟随该模式，避免「结果恰好只命中单书 → 格式突变」。
      // 段落编号全局递增，与 sources.index 对齐。
      let query = userMsg;
      let bookIds: string[] | undefined;
      try {
        const parsed = JSON.parse(tc.function?.arguments ?? '{}');
        query = parsed.query ?? userMsg;
        if (Array.isArray(parsed.book_ids) && parsed.book_ids.length > 0) {
          bookIds = (parsed.book_ids as unknown[])
            .filter((id): id is string => typeof id === 'string')
            .filter(id => id.trim())
            .map(id => id.trim());
        }
      } catch { /* 解析失败则直接用用户原文、不指定书 */ }
      const route = routeSearch(ctx, bookIds);
      trace.traceRoute(ctx, bookIds, route);
      // BEV-300/BEV-301 无索引显式化：检索前查目标书索引状态，按状态分别回复。
      // 没向量的书不发起检索、回灌显式状态——把「没索引」和「有索引但 0 命中」区分开。
      const targetIds = route.targetBookIds;
      const searchableIds: string[] = [];
      const unindexedBookStates: Array<{ title: string; state: BookIndexState }> = [];
      for (const id of targetIds) {
        if (await isBookSearchable(id)) {
          searchableIds.push(id);
        } else {
          const state_ = await getBookIndexState(id);
          unindexedBookStates.push({ title: titleOf(ctx, id), state: state_ });
        }
      }
      state.withCitation = true;
      state.didSearch = true; // BEV-313 D2：本轮有检索尝试
      if (searchableIds.length === 0) {
        trace.traceRetrieval(query, [], route.crossBook, round, detectQueryLang(query));
        resultText = formatNoIndexResult(unindexedBookStates, route.crossBook);
        // BEV-313 D2：无索引也算弱命中，计数 +1
        state.consecutiveWeakRounds++;
      } else {
        // BEV-328：精排：传递 {rerank: true}
        const hits = route.crossBook
          ? capCrossHits(await searchAcrossBooks(searchableIds, query, CROSS_K_PER_BOOK, { rerank: true }))
          : await searchSimilarChunks(route.targetBookIds[0], query, kPerQuery, { rerank: true });
        const fresh = hits.filter(h => !state.seenChunkIds.has(h.chunk.id));
        fresh.forEach(h => state.seenChunkIds.add(h.chunk.id));

        // BEV-328：判定本轮是否弱命中（基于 rerank 分数，若无则降级不判）
        const hasRerankScores = hits.some(h => h.rerankScore !== undefined);
        const rerankDegraded = hits.length > 0 && !hasRerankScores;

        // 传递 trace 信息（附上 query 语言和精排降级标记）
        // BEV-328 低分过滤：移除 rerankScore < tLow 的段落
        let filteredFresh = fresh;
        let filteredCount = 0;
        if (hasRerankScores && fresh.length > 0) {
          const thresholds = await getRerankThresholds();
          const filterResult = filterLowRerank(fresh, thresholds.tLow);
          filteredFresh = filterResult.filtered;
          filteredCount = filterResult.removedCount;
          if (filteredCount > 0) {
            console.info(`[aiChatTools] 过滤低分段 ${filteredCount} 段（rerank < ${thresholds.tLow}）`);
          }
        }

        trace.traceRetrieval(
          query,
          hits,
          route.crossBook,
          round,
          detectQueryLang(query),
          rerankDegraded,
          filteredCount
        );

        // 三态：有精排分→判定；无精排但有命中→不动计数；零命中→判定
        if (hits.length === 0) {
          // 零命中：算弱命中
          state.consecutiveWeakRounds++;
        } else if (hasRerankScores) {
          // 有精排分数：使用 judgeWeakHit 双条件判定（用过滤前的 hits）
          const rerankScores = hits.map(h => h.rerankScore ?? 0).sort((a, b) => b - a);
          const thresholds = await getRerankThresholds();
          const isWeakHit = judgeWeakHit(rerankScores, thresholds);
          if (isWeakHit) {
            state.consecutiveWeakRounds++;
          } else {
            state.consecutiveWeakRounds = 0;
          }
        }
        // 降级轮（无精排分但有命中）：什么都不做，计数保持不变

        // BEV-328 低分过滤走零命中口径：情况 a（fresh.length===0）用"已给出"，
        // 情况 b（fresh.length>0 但 filteredFresh.length===0）用零命中格式，防诱导编造
        if (hits.length > 0 && filteredFresh.length === 0 && fresh.length === 0) {
          resultText = '本次检索命中的段落已在前面的检索结果中给出，请直接引用对应的 [段落 N]。';
        } else {
          const startIndex = state.sources.length;
          // BEV-328：参考分：优先使用 rerankScore，无则用 cosine score；只含过滤后的段落
          const scores = filteredFresh.map(h => h.rerankScore ?? h.score);
          resultText = route.crossBook
            ? formatCrossBookResult(filteredFresh, id => titleOf(ctx, id), startIndex, scores)
            : formatToolResult(filteredFresh, titleOf(ctx, route.targetBookIds[0]), startIndex, scores);
          // 溯源角标（bookId/bookTitle）跟随 route.crossBook——与回灌格式同一判据：只有【真跨书】这轮
          // 才逐段带书名；单本结果（单书 / 指定书 / 有 focus / 多书主题恰好只搜一本）不加，
          // 避免 CitationList 每条冒出同一个冗余「《书名》」角标。
          // BEV-328 低分过滤：只注册过滤后的段落（被过滤段落不占用编号）
          filteredFresh.forEach((h, i) => state.sources.push({
            index: startIndex + i + 1,
            chunkId: h.chunk.id,
            text: h.chunk.text,
            cfiStart: h.chunk.cfiStart ?? '',
            cfiEnd: h.chunk.cfiEnd ?? '',
            ...(route.crossBook ? { bookId: h.chunk.bookId, bookTitle: titleOf(ctx, h.chunk.bookId) } : {}),
            ...(h.chapterTitle ? { chapterTitle: h.chapterTitle } : {}),
          }));
        }
        // 跨书时部分成员书无索引：结果末尾附注，不静默漏检（BEV-301 增强：按状态显示）
        if (unindexedBookStates.length > 0) {
          resultText += formatUnindexedNote(unindexedBookStates);
        }
      }
      // BEV-311 D6b：指定书名对不上而被路由退回时，把退回去向明确前置告知模型（不再悄悄退回）
      if (route.redirectNote) resultText = route.redirectNote + '\n\n' + resultText;

      // BEV-329 升级链：book 连续弱 2 圈 → 注入升级指令（web 已确认不可用时不注入——
      // 否则指令要求「必须 web_search 且不得判 no_coverage」与防死锁放行互相矛盾，白耗轮次）
      if (state.consecutiveWeakRounds >= 2 && !state.webUnavailable) {
        resultText += '\n\n【升级提示】书内检索连续未获得高质量结果。如存在未覆盖的子问题，请调用 web_search 进行联网检索（务必包含 q_ids 参数以标记升级的子问题），不得直接判定 no_coverage。';
        // 落盘升级事件
        trace.traceEscalation({
          trigger: 'book_weak_escalate',
          qIds: ledger?.questions?.map((q: any) => q.id) || [],
          round,
        });
      }
    }
    trace.traceToolReturn(tc.function?.name ?? '', resultText);
    toolMsgs.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
  }
  // 超上限的调用也要有 tool response（缺失会 400），一律回「已达上限」
  for (const tc of toolCalls.slice(MAX_CALLS_PER_ROUND)) {
    toolMsgs.push({ role: 'tool', tool_call_id: tc.id, content: '本轮检索次数已达上限，请基于已有结果回答。' });
  }
  // BEV-155：交出累计候选段落（替换语义，index 与 [段落 N] 全局对齐）
  if (state.sources.length > 0) cb.onSources?.(state.sources.slice());
  return toolMsgs;
}

// ── 二期跨书检索：路由 + 成本封顶 ─────────────────────────────────────────────

/** 由 chunk.bookId 取书名（scope 成员书里找；找不到回退 ctx.title）。 */
function titleOf(ctx: BookContext, bookId: string | undefined): string {
  return ctx.scope?.books.find(b => b.id === bookId)?.title ?? ctx.title;
}

/**
 * 路由检索模式与目标书列表（回灌格式与候选溯源都跟随 crossBook，保证同一对话格式稳定）。
 * BEV-321 D1：书 id 直传，消灭 matchBook 模糊匹配。
 *
 * 路由规则：
 *  a) 无 scope（单书旧行为）→ crossBook=false，targetBookIds=[ctx.bookId]；
 *     模型传 book_ids 时忽略，附 redirectNote 明确告知切换到锚点书
 *  b) 有 scope 且传 book_ids → 与 scope.books 的 id 求交集：
 *     - 全部有效 → 检索这些书（1 本=单书格式 crossBook=false，多本=跨书格式 crossBook=true）
 *     - 部分无效 → 检索有效子集 + redirectNote 列出无效 id
 *     - 全部无效 → 落默认策略（有 focusBookId 用锚点书 crossBook=false；无 → 跨全主题 crossBook=true）
 *  c) 有 scope 未传 book_ids → 现状默认：focusBookId 有 → 锚点书 crossBook=false；无 → 跨全主题 crossBook=true
 */
export function routeSearch(
  ctx: BookContext,
  bookIds?: string[],
): { crossBook: boolean; targetBookIds: string[]; redirectNote?: string } {
  const scope = ctx.scope;
  const multiBook = !!scope && scope.books.length > 1;

  if (!multiBook) {
    // 无 scope 或单书主题：恒返回锚点书
    let redirectNote: string | undefined;
    if (bookIds && bookIds.length > 0) {
      redirectNote = `（提示：本书是单独内容，不支持跨书检索；已改用《${ctx.title}》检索。）`;
    }
    return { crossBook: false, targetBookIds: [ctx.bookId], redirectNote };
  }

  // 有 scope 且多书
  if (bookIds && bookIds.length > 0) {
    const scopeIds = new Set(scope!.books.map(b => b.id));
    const validIds = bookIds.filter(id => scopeIds.has(id));
    const invalidIds = bookIds.filter(id => !scopeIds.has(id));

    if (validIds.length > 0) {
      let redirectNote: string | undefined;
      if (invalidIds.length > 0) {
        redirectNote = `（提示：你指定的书 id 中 ${invalidIds.join(', ')} 不在本主题范围内，已忽略；仅搜索 ${validIds.join(', ')} 对应的书。）`;
      }
      const crossBook = validIds.length > 1;
      return { crossBook, targetBookIds: validIds, redirectNote };
    }

    // 全部无效：落默认策略（锚点书 = ctx.bookId，与改造前 routeSearch 判据一致）
    if (scope!.focusBookId) {
      const redirectNote = `（提示：你指定的书 id（${invalidIds.join(', ')}）均不在本主题范围内；已改用当前锚定的《${titleOf(ctx, ctx.bookId)}》检索。）`;
      return { crossBook: false, targetBookIds: [ctx.bookId], redirectNote };
    }
    const redirectNote = `（提示：你指定的书 id（${invalidIds.join(', ')}）均不在本主题范围内；已改为跨全部成员书检索。）`;
    return { crossBook: true, targetBookIds: scope!.books.map(b => b.id), redirectNote };
  }

  // 未传 book_ids：按现状默认（有 focus → 锚点书 ctx.bookId，与改造前行为逐字一致）
  if (scope!.focusBookId) {
    return { crossBook: false, targetBookIds: [ctx.bookId] };
  }
  return { crossBook: true, targetBookIds: scope!.books.map(b => b.id) };
}

/** BEV-328：跨书结果按 rerankScore（有）或 cosine score（无）降序；超总数上限截断（成本封顶），并打日志（不静默截断）。 */
function capCrossHits(hits: SemanticSearchHit[]): SemanticSearchHit[] {
  if (hits.length === 0) return hits;

  // 有精排分数时按精排分数排序，无则按 cosine 分数（兼容降级轮）
  const hasRerank = hits.some(h => h.rerankScore !== undefined);
  if (hasRerank) {
    hits.sort((a, b) => (b.rerankScore ?? 0) - (a.rerankScore ?? 0));
  } else {
    hits.sort((a, b) => b.score - a.score);
  }

  if (hits.length > CROSS_TOTAL_CAP) {
    console.info(`[aiChatTools] 跨书检索命中 ${hits.length} 段，按${hasRerank ? '精排' : '相似度'}分数取前 ${CROSS_TOTAL_CAP} 段（成本封顶）`);
    return hits.slice(0, CROSS_TOTAL_CAP);
  }
  return hits;
}

/**
 * BEV-328 低分段落过滤：移除 rerankScore < tLow 的段落。
 * @param hits 完整检索结果（含 rerankScore）
 * @param tLow 低分阈值
 * @returns 过滤后的段落与被过滤数量
 */
export function filterLowRerank(
  hits: SemanticSearchHit[],
  tLow: number,
): { filtered: SemanticSearchHit[]; removedCount: number } {
  const hasRerankScores = hits.some(h => h.rerankScore !== undefined);
  if (!hasRerankScores) {
    // 降级轮：无 rerankScore 不过滤
    return { filtered: hits, removedCount: 0 };
  }

  const filtered = hits.filter(h => h.rerankScore === undefined || h.rerankScore >= tLow);
  const removedCount = hits.length - filtered.length;
  return { filtered, removedCount };
}
