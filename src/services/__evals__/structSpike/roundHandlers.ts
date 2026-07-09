/**
 * roundHandlers.ts — 轮次处理逻辑（从 runQuestionRound 拆出）
 */

import type { LlmMessage } from '../../llm/types';
import type { BookContext } from '../../aiChatService';
import type { ToolRunState } from '../../aiChatTools';
import { buildUpdateStateToolDef, type SpikeState } from './structSpikeProtocol';
import { executeSearch } from './runQuestionRound';

/**
 * 处理单轮对话（state/search/invalid）。
 */
export async function handleRound(
  roundType: 'state' | 'search' | 'invalid',
  state: SpikeState | null,
  result: any,
  convo: LlmMessage[],
  ctx: BookContext,
  questionText: string,
  toolState: ToolRunState,
  seenIds: Set<string>,
): Promise<{
  endReason: 'done' | 'abort' | null;
  maxSeenIdNum: number;
}> {
  let endReason: 'done' | 'abort' | null = null;
  let maxSeenIdNum = 0;

  if (roundType === 'state' && state) {
    for (const ev of state.new_evidence) {
      seenIds.add(ev.id);
      const match = ev.id.match(/^E(\d+)$/);
      if (match) {
        maxSeenIdNum = Math.max(maxSeenIdNum, parseInt(match[1], 10));
      }
    }

    convo.push({
      role: 'assistant',
      content: result.content || null,
      tool_calls: result.toolCalls,
      reasoning_content: (result as any).reasoningContent,
    });

    const toolMessages = await executeSearch(result.toolCalls, ctx, questionText, toolState);
    convo.push(...toolMessages);

    if (state.done && !result.toolCalls?.some((tc: any) => tc.function?.name === 'search_book_content')) {
      endReason = 'done';
    }
  } else if (roundType === 'search') {
    convo.push({
      role: 'assistant',
      content: result.content || null,
      tool_calls: result.toolCalls,
      reasoning_content: (result as any).reasoningContent,
    });

    const toolMessages = await executeSearch(result.toolCalls, ctx, questionText, toolState);
    convo.push(...toolMessages);
    convo.push({
      role: 'user',
      content: '（提醒：检索结果就绪后，需按系统提示提交完整研究状态）',
    });
  } else {
    if (result.toolCalls?.length) {
      convo.push({
        role: 'assistant',
        content: result.content || null,
        tool_calls: result.toolCalls,
        reasoning_content: (result as any).reasoningContent,
      });
      const toolMessages = await executeSearch(result.toolCalls, ctx, questionText, toolState);
      convo.push(...toolMessages);
    } else {
      convo.push({
        role: 'assistant',
        content: result.content || '（状态输出无法解析）',
      });
    }

    convo.push({
      role: 'user',
      content: '你上一轮没有输出可解析的研究状态。本轮必须补交完整状态 JSON（含对已检索结果的登记），可同时继续检索。',
    });
  }

  // 连败计数由调用方在轮次分型处维护（此处不再返回，避免覆盖累计值）
  return { endReason, maxSeenIdNum };
}

/**
 * 构建工具定义数组（search + 通道B的 update_research_state）。
 */
export function buildToolDefs(channel: 'text' | 'tool', bookTitle: string): object[] {
  const toolDefs: object[] = [
    {
      type: 'function',
      function: {
        name: 'search_book_content',
        description: `在《${bookTitle}》中进行语义检索`,
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    },
  ];

  if (channel === 'tool') {
    toolDefs.push(buildUpdateStateToolDef());
  }

  return toolDefs;
}
