/**
 * aiChatService.test.ts — BEV-112 验收测试（BEV-307/308/309/310 ReAct 研究环）
 *
 * 覆盖范围：
 *   1. buildSystemPrompt    — 系统提示词格式
 *   2. defineTools          — Tool 定义结构
 *   3. formatToolResult     — RAG 结果格式化
 *   4. loadHistory          — SQLite 历史读取
 *   5. saveMessage          — SQLite 消息写入
 *   6. sendMessage (no key) — 无 API key 时 onError
 *   7. sendMessage (tool)   — 三相位路径：探测轮 + 研究环 + 作答轮
 *   8. sendMessage (direct) — stop 路径：直接流式模拟（跳过研究环）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── 1. hoisted mock 声明（vitest 要求） ───────────────────────────────────────

const {
  mockGetApiKey,
  mockSelect,
  mockExecute,
  mockFetch,
  mockSearchSimilarChunks,
  mockSearchAcrossBooks,
  mockIsBookSearchable,
  mockGetBookIndexState,
  mockWebSearch,
  mockReadWebpage,
  mockGetKeychainKey,
} = vi.hoisted(() => ({
  mockGetApiKey: vi.fn().mockResolvedValue('sk-test'),
  mockSelect: vi.fn().mockResolvedValue([]),
  mockExecute: vi.fn().mockResolvedValue(undefined),
  mockFetch: vi.fn(),
  mockSearchSimilarChunks: vi.fn().mockResolvedValue([]),
  mockSearchAcrossBooks: vi.fn().mockResolvedValue([]),
  // BEV-300 无索引显式化：默认全部可检索，个别用例按需改
  mockIsBookSearchable: vi.fn().mockResolvedValue(true),
  // BEV-301 索引状态：默认未建，个别用例按需改
  mockGetBookIndexState: vi.fn().mockResolvedValue('none'),
  // BEV-329：web 搜索和网页读取
  mockWebSearch: vi.fn().mockResolvedValue({ results: [], isWeakHit: false, unavailable: false }),
  mockReadWebpage: vi.fn().mockResolvedValue(null),
  // BEV-329：Keychain key 获取
  mockGetKeychainKey: vi.fn().mockResolvedValue(''),
}));

// ── 2. 模块 mock ──────────────────────────────────────────────────────────────

vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/db', () => ({
  getDb: vi.fn().mockResolvedValue({ select: mockSelect, execute: mockExecute }),
}));
vi.mock('@/services/translationService', () => ({ getApiKey: mockGetApiKey }));
vi.mock('@/services/httpClient', () => ({ appFetch: mockFetch }));
vi.mock('@/services/semanticSearchService', () => ({
  searchSimilarChunks: mockSearchSimilarChunks,
  searchAcrossBooks: mockSearchAcrossBooks,
}));
vi.mock('@/services/bookAnalysisService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBookSearchable: mockIsBookSearchable,
  getBookIndexState: mockGetBookIndexState,
}));
vi.mock('@/services/webSearchService', () => ({
  webSearch: mockWebSearch,
}));
vi.mock('@/services/webReadService', () => ({
  readWebpage: mockReadWebpage,
}));
vi.mock('@/services/apiKeyStore', () => ({
  getKeychainKey: mockGetKeychainKey,
}));

// ── 3. 测试目标导入（mock 注册之后） ──────────────────────────────────────────

import {
  loadHistory,
  saveMessage,
  sendMessage,
  buildSystemPrompt,
  defineTools,
  formatToolResult,
  formatCrossBookResult,
  parseCitationMarkers,
  citationKey,
  type BookContext,
  type SendMessageCallbacks,
} from '@/services/aiChatService';

// ── 测试辅助 ──────────────────────────────────────────────────────────────────

/** 统一纯函数访问（直接导入） */
async function getPureFns() {
  return { buildSystemPrompt, defineTools, formatToolResult };
}

const BASE_CTX: BookContext = {
  bookId: 'book-001',
  title: '人月神话',
  author: 'Frederick Brooks',
  currentChapter: '第一章 焦油坑',
};

/** 构造 SSE 流式响应 */
function makeStreamResponse(tokens: string[]): Response {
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
function makeJsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** 构造 tool_calls 响应 */
function makeToolCallResponse(query: string): Response {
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
function makeSummarizeToolCallResponse(scope?: string): Response {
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
function makeStopResponse(content: string): Response {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'stop',
      message: { role: 'assistant', content },
    }],
  });
}

/** 构造研究笔记响应（BEV-307 研究环，非流式 chatComplete 返回 content） */
function makeResearchNoteResponse(notes: string): Response {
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
function makeToolCallResponseWithUsage(query: string): Response {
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
function makeRegisterResponse(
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
function makeWebSearchToolCallResponse(query: string, qIds: string[]): Response {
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

// ─────────────────────────────────────────────────────────────────────────────

describe('buildSystemPrompt', () => {
  it('包含书名、作者、当前章节', async () => {
    const { buildSystemPrompt } = await getPureFns();
    const prompt = buildSystemPrompt(BASE_CTX);
    expect(prompt).toContain('人月神话');
    expect(prompt).toContain('Frederick Brooks');
    expect(prompt).toContain('第一章 焦油坑');
  });

  it('author 为空时显示"未知"', async () => {
    const { buildSystemPrompt } = await getPureFns();
    const prompt = buildSystemPrompt({ ...BASE_CTX, author: '' });
    expect(prompt).toContain('未知');
  });

  it('currentChapter 为空时显示"未知"', async () => {
    const { buildSystemPrompt } = await getPureFns();
    const prompt = buildSystemPrompt({ ...BASE_CTX, currentChapter: '' });
    expect(prompt).toContain('未知');
  });

  it('包含 search_books 行为准则', async () => {
    const { buildSystemPrompt } = await getPureFns();
    const prompt = buildSystemPrompt(BASE_CTX);
    expect(prompt).toContain('search_books');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('defineTools', () => {
  it('返回 search_books、summarize_to_canvas、web_search、read_webpage、read_section 五个工具（BEV-285 + BEV-321 + BEV-329）', async () => {
    const { defineTools } = await getPureFns();
    const tools = defineTools('人月神话') as { function: { name: string } }[];
    expect(tools).toHaveLength(5);
    expect(tools.map(t => t.function.name)).toEqual(['search_books', 'summarize_to_canvas', 'web_search', 'read_webpage', 'read_section']);
  });

  it('tool name 为 search_books', async () => {
    const { defineTools } = await getPureFns();
    const [tool] = defineTools('人月神话') as { function: { name: string } }[];
    expect(tool.function.name).toBe('search_books');
  });

  it('描述中动态注入书名', async () => {
    const { defineTools } = await getPureFns();
    const [tool] = defineTools('人月神话') as { function: { description: string } }[];
    expect(tool.function.description).toContain('人月神话');
  });

  it('参数 schema 包含必填 query', async () => {
    const { defineTools } = await getPureFns();
    const [tool] = defineTools('人月神话') as {
      function: { parameters: { required: string[] } }
    }[];
    expect(tool.function.parameters.required).toContain('query');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('formatToolResult', () => {
  it('空命中 → 返回"未检索到"提示', async () => {
    const { formatToolResult } = await getPureFns();
    const result = formatToolResult([], '人月神话');
    expect(result).toContain('未在《人月神话》中检索到');
  });

  it('有命中 → 包含书名和段落内容', async () => {
    const { formatToolResult } = await getPureFns();
    const makeChunk = (text: string) => ({
      id: 'c1', bookId: 'b1', chapterChunkId: 'cc1',
      text, charCount: text.length, cfiStart: null, cfiEnd: null, seq: 0,
    });
    const hits = [
      { chunk: makeChunk('焦油坑是软件工程的核心隐喻'), score: 0.95 },
      { chunk: makeChunk('进度灾难的根本原因是乐观主义'), score: 0.88 },
    ];
    const result = formatToolResult(hits, '人月神话');
    expect(result).toContain('人月神话');
    expect(result).toContain('焦油坑是软件工程的核心隐喻');
    expect(result).toContain('进度灾难的根本原因是乐观主义');
    expect(result).toContain('段落 1');
    expect(result).toContain('段落 2');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('loadHistory', () => {
  beforeEach(() => { mockSelect.mockReset(); });

  it('返回按 created_at ASC 排序的消息', async () => {
    mockSelect.mockResolvedValueOnce([
      { id: 'id-3', role: 'assistant', content: '回答', created_at: 3000 },
      { id: 'id-2', role: 'user',      content: '问题', created_at: 2000 },
      { id: 'id-1', role: 'user',      content: '你好', created_at: 1000 },
    ]);
    const history = await loadHistory('book-001');
    expect(history[0].content).toBe('你好');
    expect(history[1].content).toBe('问题');
    expect(history[2].content).toBe('回答');
  });

  it('无记录时返回空数组', async () => {
    mockSelect.mockResolvedValueOnce([]);
    const history = await loadHistory('book-001');
    expect(history).toEqual([]);
  });

  it('正确映射 role 字段', async () => {
    // DB 以 created_at DESC 返回（新→旧），loadHistory 内部 .reverse() 后变为 ASC（旧→新）
    mockSelect.mockResolvedValueOnce([
      { id: 'a1', role: 'assistant', content: 'hello', created_at: 2 }, // 较新
      { id: 'u1', role: 'user',      content: 'hi',    created_at: 1 }, // 较旧
    ]);
    const history = await loadHistory('book-001');
    expect(history[0].role).toBe('user');      // 较旧 → index 0
    expect(history[1].role).toBe('assistant'); // 较新 → index 1
  });

  it('将 limit 参数传入 SQL 查询', async () => {
    mockSelect.mockResolvedValueOnce([]);
    await loadHistory('book-001', 5);
    expect(mockSelect).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT ?'),
      ['book-001', 5],
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('saveMessage', () => {
  beforeEach(() => { mockExecute.mockReset(); });

  it('写入 user 消息到 ai_conversations', async () => {
    await saveMessage('book-001', 'user', '这本书讲了什么？');
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ai_conversations'),
      expect.arrayContaining(['book-001', 'user', '这本书讲了什么？']),
    );
  });

  it('写入 assistant 消息到 ai_conversations', async () => {
    await saveMessage('book-001', 'assistant', '这本书主要讲...');
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ai_conversations'),
      expect.arrayContaining(['book-001', 'assistant', '这本书主要讲...']),
    );
  });

  it('写入的 id 不为空', async () => {
    await saveMessage('book-001', 'user', 'test');
    const args = mockExecute.mock.calls[0][1] as string[];
    expect(args[0]).toBeTruthy(); // id
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('sendMessage — 无 API Key', () => {
  beforeEach(() => {
    mockGetApiKey.mockResolvedValueOnce('');
    mockFetch.mockReset();
  });

  it('无 API Key 时调用 onError 且不发起网络请求', async () => {
    const onError = vi.fn();
    const callbacks: SendMessageCallbacks = {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError,
    };
    await sendMessage(BASE_CTX, [], '这本书讲了什么', callbacks);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(onError.mock.calls[0][0].message).toContain('API Key');
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('sendMessage — summarize_to_canvas 路径（BEV-285 阶段4）', () => {
  beforeEach(() => {
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
  });

  it('summarize 工具调用 → 触发 onSummarize（不走 RAG），结果喂回研究轮和作答轮', async () => {
    mockFetch
      .mockResolvedValueOnce(makeSummarizeToolCallResponse('since_last'))    // 探测轮
      .mockResolvedValueOnce(makeResearchNoteResponse('已整理完毕'))        // 研究轮
      .mockResolvedValueOnce(makeStreamResponse(['好的，已整理']));          // 作答轮
    const onSummarize = vi.fn().mockResolvedValue({ count: 2, titles: ['话题A', '话题B'] });

    await sendMessage(BASE_CTX, [], '帮我把刚才的讨论总结一下', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onSummarize,
    });

    expect(onSummarize).toHaveBeenCalledWith({ scope: 'since_last' });
    expect(mockSearchSimilarChunks).not.toHaveBeenCalled();
    const researchBody = JSON.parse((mockFetch.mock.calls[1][1] as { body: string }).body);
    const toolMsg = researchBody.messages.find((m: { role: string }) => m.role === 'tool');
    expect(toolMsg.content).toContain('2 张结论卡');
  });

  it('scope 缺省时按 since_last 传入 onSummarize', async () => {
    mockFetch
      .mockResolvedValueOnce(makeSummarizeToolCallResponse())             // 探测轮
      .mockResolvedValueOnce(makeResearchNoteResponse('ok'))              // 研究轮
      .mockResolvedValueOnce(makeStreamResponse(['ok']));                 // 作答轮
    const onSummarize = vi.fn().mockResolvedValue({ count: 1, titles: ['x'] });

    await sendMessage(BASE_CTX, [], '总结', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onSummarize,
    });
    expect(onSummarize).toHaveBeenCalledWith({ scope: 'since_last' });
  });
});

describe('sendMessage — tool_calls 路径', () => {
  beforeEach(() => {
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
  });

  it('第一次响应为 tool_calls 时触发 onToolCall（BEV-307 研究环）', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('焦油坑 含义'))          // 探测轮
      .mockResolvedValueOnce(makeResearchNoteResponse('焦油坑的相关要点')) // 研究轮
      .mockResolvedValueOnce(makeStreamResponse(['焦油坑', '比喻']));      // 作答轮
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    const onToolCall = vi.fn();
    const callbacks: SendMessageCallbacks = {
      onToolCall, onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    };
    await sendMessage(BASE_CTX, [], '焦油坑是什么意思', callbacks);
    expect(onToolCall).toHaveBeenCalledTimes(1);
  });

  it('tool_calls 路径调用 searchSimilarChunks 并传入解析的 query', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('焦油坑 软件工程'))      // 探测轮
      .mockResolvedValueOnce(makeResearchNoteResponse('要点'))           // 研究轮
      .mockResolvedValueOnce(makeStreamResponse(['答案']));              // 作答轮
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    await sendMessage(BASE_CTX, [], '焦油坑是什么意思', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    expect(mockSearchSimilarChunks).toHaveBeenCalledWith(
      'book-001', '焦油坑 软件工程', 5, { rerank: true },
    );
  });

  it('流式 token 经 onToken 回调、拼接后完整无缺', async () => {
    // dsmlGuard 流式过滤器有暂扣窗（防标记跨 token 漏出），token 边界可能合并——
    // 契约是「拼接结果完整且顺序不变」，不再承诺逐 token 边界一致。
    // BEV-325：作答轮改为 chatComplete（非流式），需为段生成提供 JSON 响应
    // BEV-329：改为 'supported' 以避免触发 Q 级守门
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('Brooks 定律'))                          // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 登记①，Q no_coverage（被守门拒回 open）
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('query', ['Q1']))              // 研究轮，模型调 web_search（标记 Q1 已试 web）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 登记②，Q no_coverage（守门放行）
      .mockResolvedValueOnce(makeResearchNoteResponse('研究结论：书内与联网均无'))          // 研究轮 note（stop）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 收尾登记
      .mockResolvedValueOnce(makeResearchNoteResponse('向落后项目增加人手'));              // 作答轮·段生成
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    const tokens: string[] = [];
    await sendMessage(BASE_CTX, [], 'Brooks 定律是什么', {
      onToolCall: vi.fn(),
      onToken: (t) => tokens.push(t),
      onDone: vi.fn(),
      onError: vi.fn(),
    });
    expect(tokens.join('')).toBe('向落后项目增加人手');
  });

  it('流式结束后 onDone 携带完整内容', async () => {
    // BEV-325：作答轮改为 chatComplete（非流式）
    // BEV-329：改为 supported + 提交格式证据（quote 为检索段落逐字子串）以合法闭合 Q
    const evidence = [{ source_para: 1, quote: 'Brooks 定律', supports: ['Q1'] }];
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('Brooks 定律'))           // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'open'}])) // 登记，Q 初始 open
      .mockResolvedValueOnce(makeResearchNoteResponse('Brooks 定律'))       // 研究轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'supported'}], evidence)) // 收尾登记，Q supported 有证据
      .mockResolvedValueOnce(makeResearchNoteResponse('Brooks 定律'));      // 作答轮·段生成
    mockSearchSimilarChunks.mockResolvedValueOnce([
      { chunk: { id: 'ch1', bookId: 'book-001', chapterChunkId: 'cc', text: 'Brooks 定律：向落后的项目增加人手只会让它更落后。', charCount: 24, cfiStart: 'cfi1', cfiEnd: null, seq: 0 }, score: 0.9 },
    ]);

    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], '...', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone, onError: vi.fn(),
    });
    expect(onDone).toHaveBeenCalledWith('Brooks 定律');
  });

  it('研究轮/作答轮 body 中携带 tool message（BEV-307 研究环）', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)（BEV-322 S5-⑤ 删证据摘录轮）
    // BEV-325：作答轮改为 chatComplete（非流式）
    // BEV-329：改为 supported 加证据以避免触发 Q 级守门
    const evidence = [{ id: 1, quote: '相关段落', supports: ['Q1'], source: 'book', bookId: 'book-001', bookTitle: 'Sample Book' }];
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('query'))                    // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                           // 1. 登记调用（中途 Q 仍 open）
      .mockResolvedValueOnce(makeResearchNoteResponse('研究笔记'))            // 2. 研究轮（包含 tool msg）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'supported'}], evidence)) // 3. 收尾登记，Q supported 有证据
      .mockResolvedValueOnce(makeResearchNoteResponse('ok'));                  // 4. 作答轮·段生成（包含 tool msg）
    mockSearchSimilarChunks.mockResolvedValueOnce([
      { chunk: { text: '相关段落内容' }, score: 0.9 },
    ]);

    await sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });

    // 检查研究轮（calls[2]）是否包含 tool message；BEV-329：用相对定位
    const calls = mockFetch.mock.calls;
    const researchBody = JSON.parse(calls[2][1].body);
    const researchRoles = researchBody.messages.map((m: { role: string }) => m.role);
    expect(researchRoles).toContain('tool');
    expect(researchBody.stream).toBeFalsy(); // 研究轮非流式

    // 检查作答轮（最后一个调用）是否包含 tool message；BEV-325：作答轮改为 chatComplete（非流式）
    const answerBody = JSON.parse(calls[calls.length - 1][1].body);
    const answerRoles = answerBody.messages.map((m: { role: string }) => m.role);
    expect(answerRoles).toContain('tool');
    expect(answerBody.stream).toBeFalsy(); // 作答轮非流式（chatComplete）
  });

  it('第一次请求失败时调用 onError', async () => {
    mockFetch.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

    const onError = vi.fn();
    await sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError,
    });
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(onError.mock.calls[0][0].message).toContain('401');
  });

  it('BEV-322：tool_calls 完整流程中 usedTokens 正确累计', async () => {
    // 五轮调用（双调用节奏，BEV-322 S5-⑤ 删证据摘录轮），各有 usage：
    // 0. 探测轮：70 tokens
    // 1. 登记调用：110 tokens
    // 2. 研究轮：150 tokens
    // 3. 收尾登记：110 tokens
    // 4. 作答轮：160 tokens
    // 预期累计：70 + 110 + 150 + 110 + 160 = 600 tokens
    // BEV-325：作答轮改为 chatComplete（非流式）
    // BEV-329：改为 supported + 提交格式证据（quote 为检索段落逐字子串）以合法闭合 Q
    const evidence = [{ source_para: 1, quote: '相关段落', supports: ['Q1'] }];
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponseWithUsage('query'))      // 0. 探测轮（70）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'open'}])) // 1. 登记（110，Q 尚 open）
      .mockResolvedValueOnce(makeResearchNoteResponse('研究笔记'))        // 2. 研究轮（150）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'supported'}], evidence)) // 3. 收尾登记（110，Q supported 有证据）
      .mockResolvedValueOnce(makeJsonResponse({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '答案' } }],
        usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
      }));                                                                  // 4. 作答轮·段生成（160）
    mockSearchSimilarChunks.mockResolvedValueOnce([
      { chunk: { text: '相关段落' }, score: 0.9 },
    ]);

    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone,
      onError: vi.fn(),
    });

    // 验证：5 次 fetch 调用都发生了（双调用节奏，删证据摘录轮后）
    expect(mockFetch).toHaveBeenCalledTimes(5);

    // 最后的 onDone 应该被调用（表示流程完成）
    expect(onDone).toHaveBeenCalledWith('答案');
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('sendMessage — stop 路径（直接回答）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('finish_reason=stop 时不触发 onToolCall 且不调用 searchSimilarChunks', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('〔检索判断：不需要检索，因为纯交互〕你好，有什么可以帮助你？'));

    const onToolCall = vi.fn();
    const promise = sendMessage(BASE_CTX, [], '你好', {
      onToolCall, onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    expect(onToolCall).not.toHaveBeenCalled();
    expect(mockSearchSimilarChunks).not.toHaveBeenCalled();
  });

  it('stop 路径的 onDone 携带完整内容', async () => {
    const content = '你好，有什么可以帮助你？';
    mockFetch.mockResolvedValueOnce(makeStopResponse('〔检索判断：不需要检索，因为纯交互〕' + content));

    const onDone = vi.fn();
    const promise = sendMessage(BASE_CTX, [], '你好', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone, onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    expect(onDone).toHaveBeenCalledWith(content); // 标记被剥离，onDone 收到干净内容
  });

  it('stop 路径 onToken 的累计内容等于完整回复', async () => {
    const content = '这是一段较长的直接回答内容，用于测试分块 token 的累计正确性。';
    mockFetch.mockResolvedValueOnce(makeStopResponse('〔检索判断：不需要检索，因为纯交互〕' + content));

    const tokens: string[] = [];
    const promise = sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(),
      onToken: (t) => tokens.push(t),
      onDone: vi.fn(),
      onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    expect(tokens.join('')).toBe(content); // 标记被剥离，token 累计也是干净内容
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('sendMessage — 对话历史携带', () => {
  beforeEach(() => {
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => { vi.useRealTimers(); });

  it('发送时携带历史消息（最近10轮）', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('ok'));

    const history = Array.from({ length: 12 }, (_, i) => ({
      id: `id-${i}`,
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `消息 ${i}`,
      createdAt: i * 1000,
    }));

    const promise = sendMessage(BASE_CTX, history, '新问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    // system + 最近20条history + user = 22，但history 12条取后20条 = 12条
    const historyMessages = body.messages.filter(
      (m: { role: string }) => m.role !== 'system',
    );
    // 最多携带 HISTORY_ROUNDS*2=20 条 + 新 userMsg 1 条
    expect(historyMessages.length).toBeLessThanOrEqual(21);
    // 第一条 system 应存在
    expect(body.messages[0].role).toBe('system');
  });

  it('BEV-324 S6-②：历史原样保留（指代消解需完整历史+E标记）', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('ok'));

    const longAnswer = '特'.repeat(400);
    const history = [
      { id: 'u1', role: 'user' as const, content: '帮我解释 [段落 9] 是什么？', createdAt: 1 },
      {
        id: 'a1', role: 'assistant' as const, createdAt: 2,
        content: 'IPO 首日上涨 19%。[段落 2："首日收盘上涨19%"]出处见[段落 3 · 《硅谷钢铁侠》]',
      },
      { id: 'u2', role: 'user' as const, content: '后来呢？', createdAt: 3 },
      { id: 'a2', role: 'assistant' as const, content: longAnswer, createdAt: 4 },
    ];

    const promise = sendMessage(BASE_CTX, history, '新问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    const msgs = body.messages as { role: string; content: string }[];
    const assistantMsgs = msgs.filter(m => m.role === 'assistant');

    // 1. 历史清洗退役：assistant 消息原样保留（含引用标记、完整文本）
    expect(assistantMsgs[0].content).toBe('IPO 首日上涨 19%。[段落 2："首日收盘上涨19%"]出处见[段落 3 · 《硅谷钢铁侠》]');
    expect(assistantMsgs[1].content).toBe(longAnswer); // 超长回答不再截断

    // 2. user 历史原样保留
    expect(msgs.find(m => m.role === 'user' && m.content.includes('[段落 9]'))).toBeDefined();

    // 3. 指代消解需要完整历史与 E 标记，复用纪律由 prompt 层接管
    // （验证：提示词中包含指代消解和复用纪律段）
    const systemMsg = msgs[0].content;
    expect(systemMsg).toContain('指代消解');
    expect(systemMsg).toContain('复用纪律');
  });

  it('system prompt 中包含当前书名', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('ok'));

    const promise = sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.messages[0].content).toContain('人月神话');
  });

  it('使用正确的模型 ID', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('ok'));

    const promise = sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.model).toBe('deepseek-v4-flash');
  });
});

// ── BEV-155 parseCitationMarkers（方案 2：抽取 [段落 N:"片段"]） ─────────────────

describe('parseCitationMarkers', () => {
  it('无 marker → 返回空', () => {
    expect(parseCitationMarkers('一段没有引用的普通回答。')).toEqual([]);
  });

  it('抽取段落编号与逐字片段', () => {
    const content = '专注是稀缺的[段落 2："attention is scarce"]。';
    expect(parseCitationMarkers(content)).toEqual([
      { chunkIndex: 2, quote: 'attention is scarce' },
    ]);
  });

  it('同段不同片段 = 两条；同段同片段去重', () => {
    const content =
      '甲[段落 4："set a goal"]。乙[段落 4："avoid caffeine"]。丙又说[段落 4："set a goal"]。';
    expect(parseCitationMarkers(content)).toEqual([
      { chunkIndex: 4, quote: 'set a goal' },
      { chunkIndex: 4, quote: 'avoid caffeine' },
    ]);
  });

  it('兼容无片段的裸标记 [段落 N]', () => {
    expect(parseCitationMarkers('文本[段落 3]')).toEqual([{ chunkIndex: 3, quote: '' }]);
  });

  it('兼容中文引号/冒号与多余空格', () => {
    expect(parseCitationMarkers('文本[段落  1：“原文片段”]')).toEqual([
      { chunkIndex: 1, quote: '原文片段' },
    ]);
  });
});

// ── BEV-155 citationKey（行内角标 → 引用映射键） ──────────────────────────────

describe('citationKey', () => {
  it('归一化空白与大小写', () => {
    expect(citationKey(2, '  Attention   IS scarce ')).toBe(citationKey(2, 'attention is scarce'));
  });
  it('段落不同 → 键不同', () => {
    expect(citationKey(1, 'x')).not.toBe(citationKey(2, 'x'));
  });
});

// ── DSML 泄漏抢救与一次提问多次查书（2026-07-05 根因修复）─────────────────────

describe('sendMessage · 多次查书与 DSML 抢救', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
    mockGetApiKey.mockResolvedValue('sk-test');
    mockSelect.mockResolvedValue([]);
  });

  const chunkOf = (id: string, text: string) => ({
    id, bookId: 'book-001', chapterChunkId: 'cc1',
    text, charCount: text.length, cfiStart: null, cfiEnd: null, seq: 0,
  });

  /** 一次响应携带多个并行 tool_calls */
  function makeParallelToolCallResponse(queries: string[]): Response {
    return new Response(JSON.stringify({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant', content: null,
          tool_calls: queries.map((q, i) => ({
            id: `call_${i + 1}`, type: 'function',
            function: { name: 'search_books', arguments: JSON.stringify({ query: q }) },
          })),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  it('并行多查：每个调用都执行检索，候选段落全局连续编号', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)（BEV-322 S5-⑤ 删证据摘录轮）
    // BEV-325：作答轮改为 chatComplete（非流式）
    // BEV-329：改为 'supported' + 提交格式证据（source_para 对齐全局编号 1/2，quote 逐字）合法闭合 Q
    const evidence = [
      { source_para: 1, quote: '第一周建立微习惯', supports: ['Q1'] },
      { source_para: 2, quote: '第二周七天睡眠挑战', supports: ['Q1'] },
    ];
    mockFetch
      .mockResolvedValueOnce(makeParallelToolCallResponse(['week 1', 'week 2']))    // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 1. 登记，Q 无覆盖
      .mockResolvedValueOnce(makeResearchNoteResponse('两周要点'))                 // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'supported'}], evidence)) // 3. 收尾登记，Q supported 有证据
      .mockResolvedValueOnce(makeResearchNoteResponse('第一周微习惯，第二周睡眠挑战。')); // 4. 作答轮·段生成
    mockSearchSimilarChunks
      .mockResolvedValueOnce([{ chunk: chunkOf('c1', '第一周建立微习惯'), score: 0.9 }])
      .mockResolvedValueOnce([{ chunk: chunkOf('c2', '第二周七天睡眠挑战'), score: 0.9 }]);

    const onSources = vi.fn();
    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], '第一到第二周做什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone, onError: vi.fn(), onSources,
    });

    // 多查时每查取 3 段
    expect(mockSearchSimilarChunks).toHaveBeenNthCalledWith(1, 'book-001', 'week 1', 3, { rerank: true });
    expect(mockSearchSimilarChunks).toHaveBeenNthCalledWith(2, 'book-001', 'week 2', 3, { rerank: true });
    // 段落编号跨调用连续（index 1、2），与 [段落 N] 对齐
    const sources = onSources.mock.calls[onSources.mock.calls.length - 1][0];
    expect(sources.map((s: { index: number }) => s.index)).toEqual([1, 2]);
    expect(sources.map((s: { chunkId: string }) => s.chunkId)).toEqual(['c1', 'c2']);
    expect(onDone).toHaveBeenCalledWith('第一周微习惯，第二周睡眠挑战。');
  });

  it('作答段生成泄漏 DSML（可抢救形态）→ 乱码被剥、产出兜底文案', async () => {
    // BEV-325：作答改 chatComplete 非流式，DSML 由 llm 层 guardResult 剥除；
    // 剥空后全篇为空 → BEV-317 产出兜底文案 → onDone，乱码绝不上屏
    // BEV-329：原意保留（no_coverage 认怂出口）——经 web 升级使 no_coverage 合法闭合
    const leaked = '<｜DSML｜tool_calls><｜DSML｜invoke name="search_books">'
      + '<｜DSML｜parameter name="query">week 2 sleep</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>';
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('week 1'))                    // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                            // 登记（中途 Q open）
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('week 1', ['Q1']))   // 研究轮，模型升级 web（标记 Q1 已试）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 登记，no_coverage 守门放行
      .mockResolvedValueOnce(makeResearchNoteResponse('第一周要点'))           // 研究轮（收尾）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 收尾登记（sufficiency='none'）
      .mockResolvedValueOnce(makeResearchNoteResponse(leaked));                 // 作答段生成泄漏 DSML
    mockSearchSimilarChunks.mockResolvedValue([]);

    const tokens: string[] = [];
    const onDone = vi.fn();
    const onError = vi.fn();
    await sendMessage(BASE_CTX, [], '第二周做什么', {
      onToolCall: vi.fn(), onToken: (t) => tokens.push(t), onDone, onError,
    });

    const output = tokens.join('');
    expect(output).not.toContain('DSML');       // 乱码绝不上屏
    expect(onError).not.toHaveBeenCalled();     // 不再报错（BEV-317 改为兜底）
    expect(onDone).toHaveBeenCalled();          // onDone 正常走，兜底文案落库
    expect(output).toContain('没有在书中找到'); // 应该是认怂出口的兜底文案
  });

  it('作答段泄漏且无法解析 → 产出兜底文案而非报错', async () => {
    // BEV-329：原意保留（no_coverage 认怂出口）——经 web 升级使 no_coverage 合法闭合
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('week 1'))                    // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                            // 登记调用（中途 Q 仍 open）
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('week 1', ['Q1']))   // 研究轮，模型升级 web（标记 Q1 已试）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 登记，no_coverage 守门放行
      .mockResolvedValueOnce(makeResearchNoteResponse('第一周要点'))           // 研究轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 收尾登记
      .mockResolvedValueOnce(makeResearchNoteResponse('</｜DSML｜tool_calls>')); // 作答段无效乱码（被剥除 → emitted 为空 → 兜底）
    mockSearchSimilarChunks.mockResolvedValue([]);

    const tokens: string[] = [];
    const onError = vi.fn();
    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], '第二周做什么', {
      onToolCall: vi.fn(), onToken: (t) => tokens.push(t), onDone, onError,
    });

    const output = tokens.join('');
    expect(output).not.toContain('DSML');       // 乱码绝不上屏
    expect(onError).not.toHaveBeenCalled();     // 不再报错（BEV-317 改为兜底）
    expect(onDone).toHaveBeenCalled();          // onDone 正常走，兜底文案落库
    expect(output).toContain('没有在书中找到'); // 应该是认怂出口的兜底文案
  });
});

// ── BEV-307/308/309 ReAct 研究环：换模（探测 flash / 研究 pro）与撞顶强制作答 ──

describe('sendMessage · ReAct 研究环换模与停止', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
    mockGetApiKey.mockResolvedValue('sk-test');
    mockSelect.mockResolvedValue([]);
  });

  it('BEV-308：探测轮用 flash、研究轮升 pro、作答轮回 flash', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究/web(2) → 登记(3) → 研究(4) → 收尾登记(5) → 作答(6)
    // BEV-329：no_coverage 经 web 升级合法闭合（守门新契约）；换模断言按角色不变
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('week 1'))        // 0. 探测轮（flash）
      .mockResolvedValueOnce(makeRegisterResponse())                // 1. 登记调用（flash，中途 Q 仍 open）
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('week 1', ['Q1'])) // 2. 研究轮（pro），升级 web
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 3. 登记（flash），守门放行
      .mockResolvedValueOnce(makeResearchNoteResponse('一周要点'))  // 4. 研究轮（pro）
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 5. 收尾登记（flash）
      .mockResolvedValueOnce(makeResearchNoteResponse('答案'));     // 6. 作答段生成（flash 非流式）
    mockSearchSimilarChunks.mockResolvedValue([]);

    const onError = vi.fn();
    await sendMessage(BASE_CTX, [], '第一周做什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError,
    });

    expect(onError).not.toHaveBeenCalled();
    // BEV-329：改为相对定位，避免硬编码索引依赖
    const calls = mockFetch.mock.calls;
    expect(JSON.parse(calls[0][1].body).model).toBe('deepseek-v4-flash'); // 探测
    expect(JSON.parse(calls[1][1].body).model).toBe('deepseek-v4-flash'); // 登记（flash）
    expect(JSON.parse(calls[2][1].body).model).toBe('deepseek-v4-pro');   // 研究
    expect(JSON.parse(calls[3][1].body).model).toBe('deepseek-v4-flash'); // 收尾登记（flash）
    expect(JSON.parse(calls[calls.length - 1][1].body).model).toBe('deepseek-v4-flash'); // 作答（最后一个）
  });

  it('BEV-309：研究轮持续请求检索、撞 MAX_RESEARCH_ROUNDS(5) 时不抛错、拿已有材料强制作答', async () => {
    // 调用序列（硬终止不发收尾登记，BEV-322 S5-⑤ 删证据摘录轮）：
    // 探测(0) → (登记+研究)×5 (1-10) → 作答(11)
    // 总计 12 次
    // BEV-325：作答轮改为 chatComplete（非流式）
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q0'))           // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())               // 1. 第1轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q1'))           // 2. 第1轮研究
      .mockResolvedValueOnce(makeRegisterResponse())               // 3. 第2轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q2'))           // 4. 第2轮研究
      .mockResolvedValueOnce(makeRegisterResponse())               // 5. 第3轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q3'))           // 6. 第3轮研究
      .mockResolvedValueOnce(makeRegisterResponse())               // 7. 第4轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q4'))           // 8. 第4轮研究
      .mockResolvedValueOnce(makeRegisterResponse())               // 9. 第5轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q5'))           // 10. 第5轮研究（此后 researchRounds=5 撞顶）
      .mockResolvedValueOnce(makeResearchNoteResponse('基于已有材料的作答')); // 11. 强制作答轮·段生成
    mockSearchSimilarChunks.mockResolvedValue([
      {
        chunk: {
          id: 'ch1',
          bookId: 'book-001',
          chapterChunkId: 'cc',
          text: '相关段落内容',
          charCount: 9,
          cfiStart: 'cfi1',
          cfiEnd: null,
          seq: 0,
        },
        score: 0.6,
      },
    ]);

    const onError = vi.fn();
    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], '反复查', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone, onError,
    });

    expect(onError).not.toHaveBeenCalled();                     // 撞顶不再报错（旧行为是 throw）
    // 撞顶后 Q1 仍为 open（无覆盖），故在答案末尾追加 gaps 尾注
    expect(onDone).toHaveBeenCalledWith('基于已有材料的作答\n\n（说明：以下方面书中未找到相关内容——子问题）');
    expect(mockFetch).toHaveBeenCalledTimes(12);                // 探测(1) + (登记+研究)×5(10) + 作答段生成(1)，intro 段已退役
    expect(JSON.parse(mockFetch.mock.calls[11][1].body).stream).toBeFalsy(); // 作答段生成为非流式（BEV-325 chatComplete）
  });
});

// ── thinking 模式回归（2026-07-05：漏传 thinking:false 导致 reasoning_content 400）──

describe('sendMessage · thinking 关闭与 reasoning_content 传回', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
    mockGetApiKey.mockResolvedValue('sk-test');
    mockSelect.mockResolvedValue([]);
    mockSearchSimilarChunks.mockResolvedValue([]);
  });

  it('两轮请求都显式关思考；首轮带回 reasoning_content 时第二轮原样传回', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    const withReasoning = new Response(JSON.stringify({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant', content: null,
          reasoning_content: '用户在问周计划，需要查书。',
          tool_calls: [{
            id: 'call_r', type: 'function',
            function: { name: 'search_books', arguments: JSON.stringify({ query: 'week plan' }) },
          }],
        },
      }],
      usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    mockFetch
      .mockResolvedValueOnce(withReasoning)                           // 0. 探测轮（含 reasoning_content）
      .mockResolvedValueOnce(makeRegisterResponse())                  // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('研究要点'))   // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                  // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['每周照计划推进。'])); // 4. 作答轮
    mockSearchSimilarChunks.mockResolvedValue([]);

    await sendMessage(BASE_CTX, [], '周计划', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });

    // 探测轮：关思考
    const firstBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(firstBody.thinking).toEqual({ type: 'disabled' });
    expect(firstBody.parallel_tool_calls).toBe(true);

    // 研究轮（calls[2]）：开启思维链
    const researchBody = JSON.parse(mockFetch.mock.calls[2][1].body);
    expect(researchBody.thinking).toEqual({ type: 'enabled' });  // 研究轮 thinking:true

    // 防 DeepSeek 400：assistant 回灌消息携带首轮思考过程
    const assistantMsg = researchBody.messages.find((m: { tool_calls?: unknown }) => m.tool_calls);
    expect(assistantMsg.reasoning_content).toBe('用户在问周计划，需要查书。');
  });
});

// ── 二期跨书检索：路由（跨书 / 指定书 / focus）+ 分书溯源候选 + 跨书格式 ──────────

describe('二期 · 跨书检索路由', () => {
  const MULTI_CTX: BookContext = {
    bookId: 'book-A',
    title: '书A',
    author: '',
    currentChapter: '',
    scope: {
      topicName: '主题X',
      books: [
        { id: 'book-A', title: '书A', author: '' },
        { id: 'book-B', title: '书B', author: '' },
      ],
      focusBookId: null,
    },
  };

  /** search_books 带 book_ids 参数的 tool_calls 响应（BEV-321：book_ids 为 ID 数组） */
  function makeToolCallWithBook(query: string, bookId: string): Response {
    return makeJsonResponse({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant', content: null,
          tool_calls: [{
            id: 'call_b', type: 'function',
            function: { name: 'search_books', arguments: JSON.stringify({ query, book_ids: [bookId] }) },
          }],
        },
      }],
    });
  }

  beforeEach(() => {
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset().mockResolvedValue([]);
    mockSearchAcrossBooks.mockReset().mockResolvedValue([]);
  });

  it('多书无 focus → 走跨书 searchAcrossBooks（全部成员书、每本 2 段），不走单书检索', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('主题概要'))
      .mockResolvedValueOnce(makeStreamResponse(['综合回答']));
    await sendMessage(MULTI_CTX, [], '这个主题讲了什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    expect(mockSearchAcrossBooks).toHaveBeenCalledWith(['book-A', 'book-B'], '主题概要', 2, { rerank: true });
    expect(mockSearchSimilarChunks).not.toHaveBeenCalled();
  });

  it('指定 book_ids 且对上成员书 → 只搜那一本（searchSimilarChunks），不跨书', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallWithBook('书B 内容', 'book-B'))
      .mockResolvedValueOnce(makeStreamResponse(['答']));
    await sendMessage(MULTI_CTX, [], '书B讲了什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    expect(mockSearchSimilarChunks).toHaveBeenCalledWith('book-B', '书B 内容', 5, { rerank: true });
    expect(mockSearchAcrossBooks).not.toHaveBeenCalled();
  });

  it('有 focus → 只搜正在读那本（ctx.bookId），不跨书', async () => {
    const focusCtx: BookContext = {
      ...MULTI_CTX,
      bookId: 'book-B',
      scope: { ...MULTI_CTX.scope!, focusBookId: 'book-B' },
    };
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))
      .mockResolvedValueOnce(makeStreamResponse(['a']));
    await sendMessage(focusCtx, [], 'x', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    expect(mockSearchSimilarChunks).toHaveBeenCalledWith('book-B', 'q', 5, { rerank: true });
    expect(mockSearchAcrossBooks).not.toHaveBeenCalled();
  });

  it('BEV-321：book_ids 中不在范围的 id → 退回锚点书，且明确告知被拒（不再悄悄退回）', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    const focusCtx: BookContext = {
      ...MULTI_CTX,
      bookId: 'book-B',
      scope: { ...MULTI_CTX.scope!, focusBookId: 'book-B' },
    };
    mockFetch
      .mockResolvedValueOnce(makeToolCallWithBook('q', 'unknown-id'))   // 0. 探测轮：指定不存在的 id
      .mockResolvedValueOnce(makeRegisterResponse())                    // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('要点'))          // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                    // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['答']));               // 4. 作答轮
    await sendMessage(focusCtx, [], 'x', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    // 仍退回锚点书 book-B 检索，不跨书
    expect(mockSearchSimilarChunks).toHaveBeenCalledWith('book-B', 'q', 5, { rerank: true });
    expect(mockSearchAcrossBooks).not.toHaveBeenCalled();
    // 研究轮（calls[2]）body 里的 tool message 带明确退回提示
    const researchBody = JSON.parse(mockFetch.mock.calls[2][1].body);
    const toolMsg = researchBody.messages.find((m: { role: string }) => m.role === 'tool');
    expect(toolMsg.content).toContain('不在本主题范围');
    expect(toolMsg.content).toContain('unknown-id');
  });

  it('跨书候选段落带 bookId/bookTitle（供点击跳回正确的书）', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))
      .mockResolvedValueOnce(makeStreamResponse(['a']));
    mockSearchAcrossBooks.mockResolvedValueOnce([
      { chunk: { id: 'x1', bookId: 'book-B', chapterChunkId: 'cc', text: '书B段落', charCount: 3, cfiStart: 'cfiB', cfiEnd: null, seq: 0 }, score: 0.9 },
    ]);
    const onSources = vi.fn();
    await sendMessage(MULTI_CTX, [], 'q', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onSources,
    });
    const sources = onSources.mock.calls[onSources.mock.calls.length - 1][0];
    expect(sources[0].bookId).toBe('book-B');
    expect(sources[0].bookTitle).toBe('书B');
  });

  it('指定 book 歧义（多本书名都含该词）→ 不任选，落到跨书兜底', async () => {
    const AMBIG_CTX: BookContext = {
      bookId: 'b1', title: '深度工作', author: '', currentChapter: '',
      scope: {
        topicName: '专注',
        books: [
          { id: 'b1', title: '深度工作', author: '' },
          { id: 'b2', title: '工作的深度', author: '' },
        ],
        focusBookId: null,
      },
    };
    mockFetch
      .mockResolvedValueOnce(makeToolCallWithBook('工作 方法', '工作'))
      .mockResolvedValueOnce(makeStreamResponse(['答']));
    await sendMessage(AMBIG_CTX, [], '工作方法', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    // 无 book_ids 参数时，多书无 focus → 跨书检索
    expect(mockSearchAcrossBooks).toHaveBeenCalledWith(['b1', 'b2'], '工作 方法', 2, { rerank: true });
    expect(mockSearchSimilarChunks).not.toHaveBeenCalled();
  });

  it('单书（无 scope）候选段落不带 bookTitle（避免 UI 冗余书名角标）', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))
      .mockResolvedValueOnce(makeStreamResponse(['a']));
    mockSearchSimilarChunks.mockResolvedValueOnce([
      { chunk: { id: 's1', bookId: 'book-001', chapterChunkId: 'cc', text: '段落', charCount: 2, cfiStart: 'cfi', cfiEnd: null, seq: 0 }, score: 0.9 },
    ]);
    const onSources = vi.fn();
    await sendMessage(BASE_CTX, [], 'q', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onSources,
    });
    const sources = onSources.mock.calls[onSources.mock.calls.length - 1][0];
    expect(sources[0].bookTitle).toBeUndefined();
    expect(sources[0].bookId).toBeUndefined();
  });

  it('多书主题 + 指定书唯一命中（单本结果）候选不带 bookTitle/bookId（角标跟随 route.crossBook 而非 multiBook）', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallWithBook('书B 内容', 'book-B'))
      .mockResolvedValueOnce(makeStreamResponse(['答']));
    mockSearchSimilarChunks.mockResolvedValueOnce([
      { chunk: { id: 'sB', bookId: 'book-B', chapterChunkId: 'cc', text: '书B段落', charCount: 3, cfiStart: 'cfiB', cfiEnd: null, seq: 0 }, score: 0.9 },
    ]);
    const onSources = vi.fn();
    await sendMessage(MULTI_CTX, [], '书B讲了什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onSources,
    });
    // 虽在多书主题里，但这轮只搜了一本（route.crossBook=false）→ 不加角标，避免 CitationList 每条冒出同一个《书B》
    expect(mockSearchSimilarChunks).toHaveBeenCalledWith('book-B', '书B 内容', 5, { rerank: true });
    const sources = onSources.mock.calls[onSources.mock.calls.length - 1][0];
    expect(sources[0].bookTitle).toBeUndefined();
    expect(sources[0].bookId).toBeUndefined();
  });
});

describe('二期 · defineTools 跨书 & formatCrossBookResult', () => {
  it('defineTools(title, true)：描述跨书、放出可选 book_ids 参数、query 仍必填', () => {
    const [tool] = defineTools('书A', true) as {
      function: { description: string; parameters: { properties: Record<string, unknown>; required: string[] } }
    }[];
    expect(tool.function.description).toContain('跨全部成员书');
    expect(tool.function.parameters.properties.book_ids).toBeDefined();
    expect(tool.function.parameters.required).toEqual(['query']);
  });

  it('defineTools(title) 单书（默认）：不含 book 参数、描述含书名（回归）', () => {
    const [tool] = defineTools('书A') as {
      function: { description: string; parameters: { properties: Record<string, unknown> } }
    }[];
    expect(tool.function.description).toContain('书A');
    expect(tool.function.parameters.properties.book).toBeUndefined();
  });

  it('formatCrossBookResult：每段带各自书名', () => {
    const mk = (id: string, bookId: string, text: string) => ({
      chunk: { id, bookId, chapterChunkId: 'cc', text, charCount: text.length, cfiStart: null, cfiEnd: null, seq: 0 },
      score: 0.9,
    });
    const out = formatCrossBookResult(
      [mk('c1', 'bA', '甲观点'), mk('c2', 'bB', '乙观点')],
      (id) => (id === 'bA' ? '书A' : '书B'),
      0,
    );
    expect(out).toContain('段落 1 · 《书A》');
    expect(out).toContain('段落 2 · 《书B》');
    expect(out).toContain('甲观点');
    expect(out).toContain('乙观点');
  });
});

// ── BEV-300 · 检索端「无索引」显式化 ─────────────────────────────────────────

describe('BEV-300 · 检索端无索引显式化', () => {
  const MULTI_CTX: BookContext = {
    bookId: 'book-A',
    title: '书A',
    author: '',
    currentChapter: '',
    scope: {
      topicName: '主题X',
      books: [
        { id: 'book-A', title: '书A', author: '' },
        { id: 'book-B', title: '书B', author: '' },
      ],
      focusBookId: null,
    },
  };
  const chunkOf = (id: string, text: string, bookId = 'book-A') =>
    ({ id, bookId, chapterChunkId: 'ch1', text, charCount: text.length, cfiStart: 'cfi(a)', cfiEnd: 'cfi(b)', seq: 0 });

  beforeEach(() => {
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset().mockResolvedValue([]);
    mockSearchAcrossBooks.mockReset().mockResolvedValue([]);
    mockIsBookSearchable.mockReset().mockResolvedValue(true);
  });

  it('单书无索引 → 不发起检索，回灌按状态分类的显式文案（BEV-301）', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    mockIsBookSearchable.mockResolvedValue(false);
    mockGetBookIndexState.mockResolvedValue('none'); // 状态：未建
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('主要观点'))                 // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 1. 登记
      .mockResolvedValueOnce(makeResearchNoteResponse('无法检索'))             // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 3. 收尾登记
      .mockResolvedValueOnce(makeResearchNoteResponse('这本书还不能原文检索。'));  // 4. 作答段生成（非流式）
    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], '这本书讲了什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone, onError: vi.fn(),
    });
    // 不发起任何检索
    expect(mockSearchSimilarChunks).not.toHaveBeenCalled();
    expect(mockSearchAcrossBooks).not.toHaveBeenCalled();
    // tool 回灌按状态显示文案（none 状态 → "尚未建立"）在研究轮（calls[2]）中
    const researchBody = JSON.parse((mockFetch.mock.calls[2][1] as { body: string }).body);
    const toolMsg = researchBody.messages.find((m: { role: string }) => m.role === 'tool');
    expect(toolMsg.content).toContain('尚未建立');
    expect(toolMsg.content).toContain('禁止假装引用原文');
    expect(onDone).toHaveBeenCalled();
  });

  it('跨书部分成员无索引 → 只搜有索引的书，结果末尾按状态附注未参与检索的书（BEV-301）', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)（BEV-322 S5-⑤ 删证据摘录轮）
    mockIsBookSearchable.mockImplementation(async (id: string) => id !== 'book-B');
    mockGetBookIndexState.mockImplementation(async (id: string) => (id === 'book-B' ? 'none' : 'ready'));
    mockSearchAcrossBooks.mockResolvedValue([
      { chunk: chunkOf('c1', '甲观点'), score: 0.9 },
    ]);
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('主题概要'))           // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                    // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('甲观点'))         // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                    // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['综合回答']));          // 4. 作答轮
    await sendMessage(MULTI_CTX, [], '这个主题讲了什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    // 只对有索引的 book-A 发起跨书检索
    expect(mockSearchAcrossBooks).toHaveBeenCalledWith(['book-A'], '主题概要', 2, { rerank: true });
    // 回灌结果末尾按 none 状态附注《书B》（含"尚未建立"）在研究轮（calls[2]）中
    const researchBody = JSON.parse((mockFetch.mock.calls[2][1] as { body: string }).body);
    const toolMsg = researchBody.messages.find((m: { role: string }) => m.role === 'tool');
    expect(toolMsg.content).toContain('甲观点');
    expect(toolMsg.content).toContain('《书B》');
    expect(toolMsg.content).toContain('尚未建立');
  });

  it('跨书全部成员无索引 → 不检索，按各自状态回灌文案（BEV-301）', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    mockIsBookSearchable.mockResolvedValue(false);
    mockGetBookIndexState.mockResolvedValue('indexing'); // 状态：在建
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('主题概要'))             // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                      // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('待索引'))           // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                      // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['都正在索引中。']));      // 4. 作答轮
    await sendMessage(MULTI_CTX, [], '这个主题讲了什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    expect(mockSearchAcrossBooks).not.toHaveBeenCalled();
    const researchBody = JSON.parse((mockFetch.mock.calls[2][1] as { body: string }).body);
    const toolMsg = researchBody.messages.find((m: { role: string }) => m.role === 'tool');
    expect(toolMsg.content).toContain('本主题的书');
    expect(toolMsg.content).toContain('正在建立语义索引'); // indexing 状态的文案
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('BEV-313：探测轮显式检索决策与温度纪律', () => {
  beforeEach(() => {
    mockGetApiKey.mockResolvedValue('sk-test');
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset(); // 防前序测试遗留的 Once 队列项污染本块检索结果
    mockIsBookSearchable.mockReset().mockResolvedValue(true); // 防 BEV-300 块遗留的"不可检索"状态污染
    vi.useFakeTimers();
  });

  afterEach(() => { vi.useRealTimers(); });

  it('探测轮 system content 包含 PROBE_PROMPT_SUFFIX 标志性片段', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('你好'));

    const promise = sendMessage(BASE_CTX, [], '你好', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const probeBody = JSON.parse((mockFetch.mock.calls[0][1] as { body: string }).body);
    const systemContent = probeBody.messages.find((m: { role: string }) => m.role === 'system')?.content || '';
    expect(systemContent).toContain('检索决策（四类直答清单）');  // BEV-322 S5-④：改写为白名单
    expect(systemContent).toContain('历史问答不算本轮证据');
  });

  it('研究轮 system content 包含 RESEARCH_PROMPT_SUFFIX 但不含 PROBE_PROMPT_SUFFIX', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('焦油坑'))         // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('笔记'))      // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['答案']));         // 4. 作答轮
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    const promise = sendMessage(BASE_CTX, [], '焦油坑是什么', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const researchBody = JSON.parse((mockFetch.mock.calls[2][1] as { body: string }).body);
    const systemContent = researchBody.messages.find((m: { role: string }) => m.role === 'system')?.content || '';
    expect(systemContent).toContain('Thought 三问');  // BEV-322 S5-④：改写为三问指导
    expect(systemContent).not.toContain('检索决策（四类直答清单）');
  });

  it('作答轮 system content 不含 PROBE_PROMPT_SUFFIX', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('Brooks 定律'))     // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                 // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('笔记'))       // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                 // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['答案']));          // 4. 作答轮
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    const promise = sendMessage(BASE_CTX, [], '什么是 Brooks 定律', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const answerBody = JSON.parse((mockFetch.mock.calls[4][1] as { body: string }).body);
    const systemContent = answerBody.messages.find((m: { role: string }) => m.role === 'system')?.content || '';
    expect(systemContent).not.toContain('检索决策（回答前先判断）');
  });

  it('探测轮温度为 0.2', async () => {
    mockFetch.mockResolvedValueOnce(makeStopResponse('ok'));

    const promise = sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const probeBody = JSON.parse((mockFetch.mock.calls[0][1] as { body: string }).body);
    expect(probeBody.temperature).toBe(0.2);
  });

  it('研究轮 thinking=true 时不传 temperature（DeepSeek 限制）', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('query'))         // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                // 1. 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('笔记'))      // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse())                // 3. 收尾登记
      .mockResolvedValueOnce(makeStreamResponse(['答案']));         // 4. 作答轮
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    const promise = sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const researchBody = JSON.parse((mockFetch.mock.calls[2][1] as { body: string }).body);
    expect(researchBody.thinking).toEqual({ type: 'enabled' });  // 打开思维链
    expect(researchBody.temperature).toBeUndefined();  // thinking=true 时不传 temperature
  });

  it('作答轮温度为 0.2', async () => {
    // 调用序列：探测(0) → 登记(1) → 研究(2) → 收尾登记(3) → 作答(4)
    // BEV-329：改为 supported + 提交格式证据（quote 为检索段落逐字子串）以合法闭合 Q
    const evidence = [{ source_para: 1, quote: '研究笔记要点', supports: ['Q1'] }];
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('query'))         // 0. 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'open'}])) // 1. 登记，Q 尚 open
      .mockResolvedValueOnce(makeResearchNoteResponse('笔记'))      // 2. 研究轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'supported'}], evidence)) // 3. 收尾登记，Q supported 有证据
      .mockResolvedValueOnce(makeStreamResponse(['答案']));         // 4. 作答轮
    mockSearchSimilarChunks.mockResolvedValueOnce([
      { chunk: { id: 'ch1', bookId: 'book-001', chapterChunkId: 'cc', text: '研究笔记要点：温度纪律相关内容。', charCount: 16, cfiStart: 'cfi1', cfiEnd: null, seq: 0 }, score: 0.9 },
    ]);

    const promise = sendMessage(BASE_CTX, [], '问题', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    // BEV-329：改为相对定位（最后一个调用应为作答轮），避免索引硬编码依赖
    const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
    const answerBody = JSON.parse((lastCall[1] as { body: string }).body);
    expect(answerBody.temperature).toBe(0.2);
  });

  it('stop 路径：模型返回检索判断标记时被剥离', async () => {
    const content = '〔检索判断：不需要检索，因为这是寒暄〕你好！有什么可以帮助你？';
    mockFetch.mockResolvedValueOnce(makeStopResponse(content));

    const tokens: string[] = [];
    const onDone = vi.fn();
    const promise = sendMessage(BASE_CTX, [], '你好', {
      onToolCall: vi.fn(),
      onToken: (t) => tokens.push(t),
      onDone,
      onError: vi.fn(),
    });
    await vi.runAllTimersAsync();
    await promise;

    const displayedContent = tokens.join('');
    expect(displayedContent).not.toContain('检索判断');
    expect(displayedContent).toContain('你好！有什么可以帮助你？');
  });
});
