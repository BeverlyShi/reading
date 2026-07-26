/**
 * aiChatTestKit.ts — aiChatService 测试共享夹具：BASE_CTX + 9 个 response builder。
 * 纯函数/数据，无 vi.mock 引用；由拆分后的各 aiChatService.*.test.ts 按需导入。
 * 注意：文件名不含 `.test.`，不会被 vitest 当作测试文件收集（参照 moveBookRustMock.ts）。
 */
import type { BookContext } from '@/services/aiChatService';

export const BASE_CTX: BookContext = {
  bookId: 'book-001',
  title: '人月神话',
  author: 'Frederick Brooks',
  currentChapter: '第一章 焦油坑',
};

/** 构造 SSE 流式响应 */
export function makeStreamResponse(tokens: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const token of tokens) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`,
          ),
        );
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

/** 构造普通 JSON 响应 */
export function makeJsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** 构造 tool_calls 响应 */
export function makeToolCallResponse(query: string): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_abc',
          type: 'function',
          function: { name: 'search_books', arguments: JSON.stringify({ query }) },
        }],
      },
    }],
  });
}

/** 构造 summarize_to_canvas 的 tool_calls 响应（BEV-285 阶段4） */
export function makeSummarizeToolCallResponse(scope?: string): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant', content: null,
        tool_calls: [{
          id: 'call_sum', type: 'function',
          function: { name: 'summarize_to_canvas', arguments: JSON.stringify(scope ? { scope } : {}) },
        }],
      },
    }],
  });
}

/** 构造直接回答响应（stop） */
export function makeStopResponse(content: string): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'stop',
      message: { role: 'assistant', content },
    }],
  });
}

/** 构造研究笔记响应（BEV-307 研究环，非流式 chatComplete 返回 content） */
export function makeResearchNoteResponse(notes: string): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'stop',
      message: { role: 'assistant', content: notes },
    }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  });
}

/** 构造证据摘录响应（BEV-313 D3，非流式 chatComplete 返回摘录结果） */
/** 构造带 usage 的 tool_calls 响应（BEV-322 token 累计测试） */
export function makeToolCallResponseWithUsage(query: string): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_abc',
          type: 'function',
          function: { name: 'search_books', arguments: JSON.stringify({ query }) },
        }],
      },
    }],
    usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
  });
}

/** 构造带 usage 的流式响应（BEV-322 token 累计测试） */

/** 构造登记调用响应（BEV-322 S5-④ 研究环双调用节奏） */
export function makeRegisterResponse(
  questions = [{ id: 'Q1', text: '子问题', status: 'open' }],
  newEvidence: any[] = [],
): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'reg1',
          type: 'function',
          function: {
            name: 'update_research_state',
            arguments: JSON.stringify({ new_evidence: newEvidence, questions, conflicts: [] }),
          },
        }],
      },
    }],
    usage: { prompt_tokens: 80, completion_tokens: 30, total_tokens: 110 },
  });
}

/** 构造 web_search 工具调用响应（BEV-329） */
export function makeWebSearchToolCallResponse(query: string, qIds: string[]): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'web_call',
          type: 'function',
          function: { name: 'web_search', arguments: JSON.stringify({ q_ids: qIds, query }) },
        }],
      },
    }],
    usage: { prompt_tokens: 60, completion_tokens: 20, total_tokens: 80 },
  });
}
