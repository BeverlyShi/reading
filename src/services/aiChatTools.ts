/**
 * aiChatTools.ts — 对话 Agent 的工具执行（从 aiChatService.sendMessage 拆出的闭包）。
 * 两个工具：search_book_content（RAG 检索、段落全局编号、chunk 去重）与
 * summarize_to_canvas（转交 ChatPanel 落卡）。跨轮共享状态经 ToolRunState 显式传入
 * （原闭包变量：sources / seenChunkIds / withCitation / summarizeResult）。行为与拆分前一致。
 */

import type { LlmMessage, LlmToolCall } from './llm/types';
import { searchSimilarChunks } from './semanticSearchService';
import { formatToolResult } from './prompts/chat';
import type { BookContext, CitationCandidate, SendMessageCallbacks } from './aiChatService';

const MAX_CALLS_PER_ROUND = 5; // 单轮最多执行 5 个工具调用（防模型失控扫库）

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
      // search_book_content（默认）：RAG 检索；段落编号全局递增，与 sources.index 对齐
      let query = userMsg;
      try {
        query = JSON.parse(tc.function?.arguments ?? '{}').query ?? userMsg;
      } catch { /* 解析失败则直接用用户原文 */ }
      const hits = await searchSimilarChunks(ctx.bookId, query, kPerQuery);
      const fresh = hits.filter(h => !state.seenChunkIds.has(h.chunk.id));
      fresh.forEach(h => state.seenChunkIds.add(h.chunk.id));
      state.withCitation = true;
      if (hits.length > 0 && fresh.length === 0) {
        resultText = '本次检索命中的段落已在前面的检索结果中给出，请直接引用对应的 [段落 N]。';
      } else {
        const startIndex = state.sources.length;
        resultText = formatToolResult(fresh, ctx.title, startIndex);
        fresh.forEach((h, i) => state.sources.push({
          index: startIndex + i + 1,
          chunkId: h.chunk.id,
          text: h.chunk.text,
          cfiStart: h.chunk.cfiStart ?? '',
          cfiEnd: h.chunk.cfiEnd ?? '',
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
