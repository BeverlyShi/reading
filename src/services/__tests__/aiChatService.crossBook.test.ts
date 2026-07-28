/**
 * aiChatService.crossBook.test.ts — 跨书检索路由 / 无索引显式化 / 探测轮纪律
 * 覆盖：二期跨书检索路由 / defineTools 跨书 & formatCrossBookResult / BEV-300 / BEV-313
 * （从 aiChatService.test.ts 按主题拆出；共享夹具见 aiChatTestKit.ts）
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

import {
  sendMessage,
  defineTools,
  formatCrossBookResult,
  type BookContext,
} from '@/services/aiChatService';
import {
  BASE_CTX,
  makeStreamResponse,
  makeJsonResponse,
  makeToolCallResponse,
  makeStopResponse,
  makeResearchNoteResponse,
  makeRegisterResponse,
} from './aiChatTestKit';

describe('二期 · 跨书检索路由', () => {
  const MULTI_CTX: BookContext = {
    bookId: 'book-A',
    title: '书A',
    author: '',
    currentChapter: '',
    scope: {
      topicName: '主题X',
      projectId: 'proj-x',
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
        projectId: 'proj-x',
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
      chunk: { id, bookId, chapterChunkId: 'cc', text, charCount: text.length, cfiStart: null, cfiEnd: null, seq: 0, contextText: null },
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
      projectId: 'proj-x',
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
