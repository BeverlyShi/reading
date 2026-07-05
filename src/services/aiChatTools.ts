/**
 * aiChatTools.ts — 对话 Agent 的工具执行（从 aiChatService.sendMessage 拆出的闭包）。
 * 两个工具：search_book_content（RAG 检索、段落全局编号、chunk 去重）与
 * summarize_to_canvas（转交 ChatPanel 落卡）。跨轮共享状态经 ToolRunState 显式传入
 * （原闭包变量：sources / seenChunkIds / withCitation / summarizeResult）。行为与拆分前一致。
 */

import type { LlmMessage, LlmToolCall } from './llm/types';
import { searchSimilarChunks, searchAcrossBooks, type SemanticSearchHit } from './semanticSearchService';
import { formatToolResult, formatCrossBookResult } from './prompts/chat';
import type { BookContext, CitationCandidate, SendMessageCallbacks } from './aiChatService';

const MAX_CALLS_PER_ROUND = 5; // 单轮最多执行 5 个工具调用（防模型失控扫库）
const CROSS_K_PER_BOOK = 2;    // 二期跨书：每本书取的段数（成本预算）
const CROSS_TOTAL_CAP = 10;    // 二期跨书：合并后回灌的段落总数上限（成本封顶）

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
}

export function newToolRunState(): ToolRunState {
  return { sources: [], seenChunkIds: new Set(), withCitation: false, summarizeResult: null };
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
    } else {
      // search_book_content：解析 query + 可选 book（多书主题时指定检索哪本）；检索模式见 retrieveHits。
      // 段落编号全局递增，与 sources.index 对齐；候选带 bookId/bookTitle 供跨书溯源。
      let query = userMsg;
      let bookArg: string | undefined;
      try {
        const parsed = JSON.parse(tc.function?.arguments ?? '{}');
        query = parsed.query ?? userMsg;
        if (typeof parsed.book === 'string' && parsed.book.trim()) bookArg = parsed.book.trim();
      } catch { /* 解析失败则直接用用户原文、不指定书 */ }
      const hits = await retrieveHits(ctx, query, bookArg, kPerQuery);
      const fresh = hits.filter(h => !state.seenChunkIds.has(h.chunk.id));
      fresh.forEach(h => state.seenChunkIds.add(h.chunk.id));
      state.withCitation = true;
      if (hits.length > 0 && fresh.length === 0) {
        resultText = '本次检索命中的段落已在前面的检索结果中给出，请直接引用对应的 [段落 N]。';
      } else {
        const startIndex = state.sources.length;
        resultText = formatHits(fresh, ctx, startIndex);
        fresh.forEach((h, i) => state.sources.push({
          index: startIndex + i + 1,
          chunkId: h.chunk.id,
          text: h.chunk.text,
          cfiStart: h.chunk.cfiStart ?? '',
          cfiEnd: h.chunk.cfiEnd ?? '',
          bookId: h.chunk.bookId,
          bookTitle: titleOf(ctx, h.chunk.bookId),
        }));
      }
    }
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

// ── 二期跨书检索：路由 + 结果格式 ─────────────────────────────────────────────

/** 由 chunk.bookId 取书名（scope 成员书里找；找不到回退 ctx.title）。 */
function titleOf(ctx: BookContext, bookId: string | undefined): string {
  return ctx.scope?.books.find(b => b.id === bookId)?.title ?? ctx.title;
}

/** 把 book 参数（书名）模糊对到主题成员书（全等/互相包含，大小写不敏感）。 */
function matchBook(
  books: { id: string; title: string }[],
  arg: string,
): { id: string; title: string } | undefined {
  const a = arg.trim().toLowerCase();
  return books.find(b => {
    const t = b.title.toLowerCase();
    return t === a || t.includes(a) || a.includes(t);
  });
}

/**
 * 决定检索模式并取回 hits：
 *  - 指定 book 且能对上成员书 → 只搜那一本
 *  - 多书主题且没有 focus → 跨全主题检索（每本 CROSS_K_PER_BOOK 段、总数封顶 CROSS_TOTAL_CAP）
 *  - 其余（单书 / 有 focus / 无 scope）→ 锚点书 ctx.bookId（与拆分前逐字一致）
 */
async function retrieveHits(
  ctx: BookContext,
  query: string,
  bookArg: string | undefined,
  kPerQuery: number,
): Promise<SemanticSearchHit[]> {
  const scope = ctx.scope;
  const multiBook = !!scope && scope.books.length > 1;

  if (bookArg && multiBook) {
    const matched = matchBook(scope!.books, bookArg);
    if (matched) return searchSimilarChunks(matched.id, query, kPerQuery);
    // 书名对不上就不硬失败，落到下面的跨书兜底
  }
  if (multiBook && !scope!.focusBookId) {
    const hits = await searchAcrossBooks(scope!.books.map(b => b.id), query, CROSS_K_PER_BOOK);
    if (hits.length > CROSS_TOTAL_CAP) {
      console.info(`[aiChatTools] 跨书检索命中 ${hits.length} 段，按 score 取前 ${CROSS_TOTAL_CAP} 段（成本封顶）`);
      return hits.slice(0, CROSS_TOTAL_CAP);
    }
    return hits;
  }
  return searchSimilarChunks(ctx.bookId, query, kPerQuery);
}

/** 选择回灌格式：命中跨多本书 → 每段带书名；否则单书格式（书名取命中那本、回退 ctx.title）。 */
function formatHits(fresh: SemanticSearchHit[], ctx: BookContext, startIndex: number): string {
  const distinctBooks = new Set(fresh.map(h => h.chunk.bookId));
  if (distinctBooks.size > 1) {
    return formatCrossBookResult(fresh, (id) => titleOf(ctx, id), startIndex);
  }
  const title = fresh.length ? titleOf(ctx, fresh[0].chunk.bookId) : ctx.title;
  return formatToolResult(fresh, title, startIndex);
}
