/**
 * aiChatService.research.test.ts — ReAct 研究环 / DSML 抢救 / thinking 纪律
 * 覆盖：多次查书与 DSML 抢救 / ReAct 研究环换模与停止 / thinking 关闭与 reasoning_content 传回
 * （从 aiChatService.test.ts 按主题拆出；共享夹具见 aiChatTestKit.ts）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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

import { sendMessage } from '@/services/aiChatService';
import {
  BASE_CTX,
  makeStreamResponse,
  makeToolCallResponse,
  makeResearchNoteResponse,
  makeRegisterResponse,
  makeWebSearchToolCallResponse,
} from './aiChatTestKit';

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

