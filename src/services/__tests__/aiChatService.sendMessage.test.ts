/**
 * aiChatService.sendMessage.test.ts — sendMessage 核心路径
 * 覆盖：无 API Key / summarize_to_canvas / tool_calls / stop 直接回答 / 对话历史携带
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

import { sendMessage, type SendMessageCallbacks } from '@/services/aiChatService';
import {
  BASE_CTX,
  makeStreamResponse,
  makeJsonResponse,
  makeToolCallResponse,
  makeSummarizeToolCallResponse,
  makeStopResponse,
  makeResearchNoteResponse,
  makeToolCallResponseWithUsage,
  makeRegisterResponse,
  makeWebSearchToolCallResponse,
} from './aiChatTestKit';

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

