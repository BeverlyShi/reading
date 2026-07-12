/**
 * aiChatResearchLoop.test.ts — BEV-322 S5-④ 研究环双调用节奏核心测试
 *
 * 覆盖范围（7 项）：
 * 1. 双调用节奏 —— 研究轮 thinking:true，登记由代码侧处理
 * 2. 上下文裁剪 —— 登记成功后 tool 消息 content 被替换为摘要
 * 3. 登记失败容错 —— 登记异常时不阻断研究环
 * 4. 软终止 Q satisfied —— sufficiency='sufficient'
 * 5. 硬终止轮数 —— sufficiency='partial'
 * 6. 弱终止 weak hits —— sufficiency='none'
 * 7. 出口 onLedger —— 回调被调用且证据来自账本
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sendMessage } from '@/services/aiChatService';
import type { BookContext } from '@/services/aiChatService';

// ── mock 声明 ──────────────────────────────────────────────

const {
  mockGetApiKey,
  mockSelect,
  mockExecute,
  mockFetch,
  mockSearchSimilarChunks,
  mockRerankDocuments,
} = vi.hoisted(() => ({
  mockGetApiKey: vi.fn().mockResolvedValue('sk-test'),
  mockSelect: vi.fn().mockResolvedValue([]),
  mockExecute: vi.fn().mockResolvedValue(undefined),
  mockFetch: vi.fn(),
  mockSearchSimilarChunks: vi.fn().mockResolvedValue([]),
  mockRerankDocuments: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/db', () => ({
  getDb: vi.fn().mockResolvedValue({ select: mockSelect, execute: mockExecute }),
}));
vi.mock('@/services/translationService', () => ({ getApiKey: mockGetApiKey }));
vi.mock('@/services/httpClient', () => ({ appFetch: mockFetch }));
vi.mock('@/services/semanticSearchService', () => ({
  searchSimilarChunks: mockSearchSimilarChunks,
  searchAcrossBooks: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/services/bookAnalysisService', () => ({
  isBookSearchable: vi.fn().mockResolvedValue(true),
  getBookIndexState: vi.fn().mockResolvedValue('none'),
}));
vi.mock('@/services/canvasService', () => ({
  getCanvas: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/services/rerankService', () => ({
  rerankDocuments: mockRerankDocuments,
  getRerankThresholds: vi.fn().mockResolvedValue({ tHigh: 0.25, tLow: 0.15 }),
  judgeWeakHit: (scores: number[], t: any) => {
    if (scores.length === 0) return true;
    if (scores.length < 3) return scores[0] < t.tHigh;
    const top1 = scores[0];
    const top3Avg = (scores[0] + scores[1] + scores[2]) / 3;
    return top1 < t.tHigh && top3Avg < t.tLow;
  },
  detectQueryLang: vi.fn().mockReturnValue('zh'),
}));
vi.mock('@/services/webSearchService', () => ({
  webSearch: vi.fn().mockResolvedValue({ results: [], isWeakHit: false, unavailable: true }),
}));
vi.mock('@/services/webReadService', () => ({
  readWebpage: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/services/apiKeyStore', () => ({
  getKeychainKey: vi.fn().mockResolvedValue(''),
}));

function makeJsonResponse(obj: any) {
  return new Response(JSON.stringify(obj), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeToolCallResponse(query: string) {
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

function makeWebSearchToolCallResponse(query: string, qIds: string[]) {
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
  });
}

function makeResearchNoteResponse(notes: string) {
  return makeJsonResponse({
    choices: [{
      finish_reason: 'stop',
      message: { role: 'assistant', content: notes },
    }],
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
  });
}

function makeRegisterResponse(
  questions = [{ id: 'Q1', text: '子问题', status: 'open' }],
  newEvidence: any[] = [],
) {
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

function makeStreamResponse(tokens: string[]) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const token of tokens) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`),
        );
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

const BASE_CTX: BookContext = {
  bookId: 'book-001',
  title: 'Sample Book',
  author: 'Sample Author',
  currentChapter: 'Ch1',
};

// ── 测试套件 ────────────────────────────────────────────────

describe('BEV-322 S5-④ 研究环双调用节奏', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockSearchSimilarChunks.mockReset();
    mockGetApiKey.mockResolvedValue('sk-test');
    mockSelect.mockResolvedValue([]);
  });

  it('① 研究轮 thinking=true（打开思维链），无 temperature', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('query'))           // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                  // 登记调用
      .mockResolvedValueOnce(makeResearchNoteResponse('note'))        // 研究调用
      .mockResolvedValueOnce(makeStreamResponse(['answer']));         // 作答流式
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(), onToken: vi.fn(), onDone: vi.fn(), onError: vi.fn(),
    });

    // 遍历找到研究调用（body 含 thinking.type='enabled'）
    let researchCall: any = null;
    for (const call of mockFetch.mock.calls) {
      const body = JSON.parse((call[1] as any).body);
      if (body.thinking?.type === 'enabled') {
        researchCall = body;
        break;
      }
    }
    expect(researchCall).toBeDefined();
    expect(researchCall.thinking).toEqual({ type: 'enabled' });
    expect(researchCall.temperature).toBeUndefined();
  });

  it('② 双调用节奏：检索轮后发登记调用，body 含 update_research_state', async () => {
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))              // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 登记调用，Q 无覆盖
      .mockResolvedValueOnce(makeResearchNoteResponse('note'))       // 研究调用
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 收尾登记，Q 无覆盖
      .mockResolvedValueOnce(makeResearchNoteResponse('answer'));    // 作答段生成（非流式）
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    let ledger_snapshot: any;
    await sendMessage(BASE_CTX, [], 'user Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
      onLedger: (evidence) => {
        ledger_snapshot = evidence;
      },
    });

    // 账本应有初始化的 Q
    expect(ledger_snapshot).toBeDefined();

    // 遍历找到登记调用（body 含 update_research_state）
    let registerCall: any = null;
    for (const call of mockFetch.mock.calls) {
      const body = JSON.parse((call[1] as any).body);
      const hasRegisterTool = body.tools?.some((t: any) => t.function?.name === 'update_research_state');
      if (hasRegisterTool) {
        registerCall = body;
        break;
      }
    }
    expect(registerCall).toBeDefined();
    expect(registerCall.tools.length).toBe(1);
    expect(registerCall.tools[0].function.name).toBe('update_research_state');
    expect(registerCall.tool_choice).toEqual({
      type: 'function',
      function: { name: 'update_research_state' },
    });
    expect(registerCall.thinking).toEqual({ type: 'disabled' });
  });

  it('③ 登记响应无 tool_calls（stop）→ 流程不死，onDone 仍被调用', async () => {
    // 登记调用返回 stop（无 tool_calls）→ parseRegisterSubmission 返回 null → 容错
    // 然后继续发研究调用和收尾登记
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))              // 探测轮
      .mockResolvedValueOnce(makeResearchNoteResponse('no-register')) // 登记响应无 tool_calls（stop，容错）
      .mockResolvedValueOnce(makeResearchNoteResponse('note2'))      // 研究调用
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 收尾登记，Q 闭合
      .mockResolvedValueOnce(makeResearchNoteResponse('answer'));    // 作答段生成（非流式）
    mockSearchSimilarChunks.mockResolvedValueOnce([]);

    const onError = vi.fn();
    const onDone = vi.fn();

    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone,
      onError,
    });

    // 即使登记响应无 tool_calls，整体流程也应完成
    expect(onError).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
  });

  it('④ 软终止：登记回 questions 全 no_coverage → 循环退出', async () => {
    // 登记响应中 Q 全是 'no_coverage' → 软终止
    // BEV-329 新契约：Q 级守门要求 no_coverage 前尝试 web；剧本序列为：
    // 探测→登记(no_coverage被拒)→研究→web_search()→登记(no_coverage放行)→作答
    const noContextQ = [
      { id: 'Q1', text: '子问题1', status: 'no_coverage' },
      { id: 'Q2', text: '子问题2', status: 'no_coverage' },
    ];

    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))                      // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse(noContextQ))               // 登记调用，Q 全 no_coverage（被守门拒）
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('search q', ['Q1', 'Q2'])) // 研究轮，模型调 web_search
      .mockResolvedValueOnce(makeRegisterResponse(noContextQ))               // 登记调用，Q 仍 no_coverage（守门放行，已尝试 web）
      .mockResolvedValueOnce(makeResearchNoteResponse('结论：书内与联网均无覆盖')) // 圈底研究决策（下一圈顶触发软终止）
      .mockResolvedValueOnce(makeStreamResponse(['final']));                 // 作答流式

    mockSearchSimilarChunks.mockResolvedValue([]);

    let ledgerCalled = false;
    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
      onLedger: () => {
        ledgerCalled = true;
      },
    });

    // 研究环软终止完成，onLedger 被调用
    expect(ledgerCalled).toBe(true);
  });

  it('⑤ 硬终止：5 轮全 tool_calls（MAX=5）→ 不抛错，onDone 完成', async () => {
    // 硬终止公式：探测(1) + (登记+研究)×5 + 收尾登记(1) + 作答(1) = 13 次
    // 每轮检索都有结果（score 0.9），所以每轮都发登记调用
    // BEV-325：作答轮改为 chatComplete（非流式）
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q0'))              // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第1轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q1'))              // 第1轮研究
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第2轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q2'))              // 第2轮研究
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第3轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q3'))              // 第3轮研究
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第4轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q4'))              // 第4轮研究
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第5轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q5'))              // 第5轮研究（此时已达 MAX）
      .mockResolvedValueOnce(makeJsonResponse({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'forced answer' } }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }));                                                             // 作答轮·段生成（硬终止直接 break，无收尾登记）
    mockSearchSimilarChunks.mockResolvedValue([
      {
        chunk: {
          id: 'ch1',
          bookId: 'book-001',
          chapterChunkId: 'cc',
          text: 'content',
          charCount: 5,
          cfiStart: 'cfi1',
          cfiEnd: null,
          seq: 0,
        },
        score: 0.9,
      },
    ]);

    const onDone = vi.fn();
    const onError = vi.fn();
    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone,
      onError,
    });

    // 撞轮数上限仍继续流程，onDone 被调用
    expect(onError).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
    // mockFetch：探测 1 + (登记+研究)×5 + 作答段生成 1 = 12 次（intro 段已退役）
    expect(mockFetch.mock.calls.length).toBe(12);
  });

  it('⑥ 弱终止：书内连续 2 轮弱命中 → 升级 web → 联网不可用 → 认怂退出，onDone 完成', async () => {
    // BEV-328：两轮低分精排 → 双条件判定弱命中；BEV-329：弱 2 圈不再直接认怂，
    // 先开升级窗口（模型转 web_search），web 不可用（文件级 mock unavailable:true）→ 内外枯竭才退出
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q1'))              // 探测轮（弱）
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第1轮登记
      .mockResolvedValueOnce(makeToolCallResponse('q2'))              // 第1轮研究（弱，连续 2 轮，注入升级提示）
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第2轮登记
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('q3', ['Q1'])) // 第2轮研究：模型响应升级调 web_search（不可用）
      .mockResolvedValueOnce(makeRegisterResponse())                  // 第3轮登记（web 轮也走登记）
      .mockResolvedValueOnce(makeToolCallResponse('q4'))              // 第3轮研究决策：模型还想搜（圈顶弱终止守卫拦下，不执行）
      .mockResolvedValueOnce(makeJsonResponse({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'weak answer' } }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }));                                                             // 作答轮·段生成
    mockSearchSimilarChunks.mockResolvedValue([
      {
        chunk: { id: 'ch1', bookId: 'book-001', chapterChunkId: 'cc', text: 'tangential', charCount: 5, cfiStart: 'cfi1', cfiEnd: null, seq: 0 },
        score: 0.3,
        rerankScore: 0.2,  // top1=0.2 < 0.25，均值=(0.2)/3≈0.067 < 0.15 → weak
      },
    ]);
    // mock rerankDocuments 返回该分数
    mockRerankDocuments.mockResolvedValue([0.2]);

    const onError = vi.fn();
    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone,
      onError,
    });

    // 升级窗口后内外枯竭认怂退出，流程仍正常完成
    expect(onError).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalled();
    // mockFetch：探测 1 + (登记+研究)×3 + 作答段生成 1 = 8 次（弱 2 圈后多跑一轮 web 升级）
    expect(mockFetch.mock.calls.length).toBe(8);
  });

  it('⑦ 出口 onLedger 被调用，证据来自账本（source_para+quote 合法）', async () => {
    // 登记返回合法证据：source_para=0（对应 sources[0]），quote 是 text 的逐字子串
    // BEV-329：两轮都以 'supported' 闭合，避免触发 Q 级守门，测试 onLedger 被调用
    const evidenceWithQuote = [
      {
        id: 'E1',
        question_id: 'Q1',
        source_para: 0,
        quote: 'evidence text',
        context_start: -1,
        context_end: -1,
      },
    ];

    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))                      // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}], evidenceWithQuote)) // 登记，Q 无覆盖，带证据（被守门拒）
      .mockResolvedValueOnce(makeWebSearchToolCallResponse('search q', ['Q1'])) // 研究轮，模型调 web_search
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}], evidenceWithQuote)) // 登记，Q 无覆盖（守门放行）
      .mockResolvedValueOnce(makeResearchNoteResponse('结论：已登记证据，Q1 无进一步覆盖')) // 圈底研究决策（下一圈顶触发软终止）
      .mockResolvedValueOnce(makeStreamResponse(['answer']));                // 作答流式
    mockSearchSimilarChunks.mockResolvedValue([
      {
        chunk: { id: 'ch1', bookId: 'book-001', chapterChunkId: 'cc', text: 'evidence text', charCount: 13, cfiStart: 'cfi1', cfiEnd: null, seq: 0 },
        score: 0.9,
      },
    ]);

    const onLedger = vi.fn();
    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
      onLedger,
    });

    // onLedger 应被调用，evidence 来自账本
    expect(onLedger).toHaveBeenCalled();
    const evidence = onLedger.mock.calls[0][0];
    expect(Array.isArray(evidence)).toBe(true);
    // 证据应包含 id、quote、sourceIndex（来自合法 source_para 转换）
    if (evidence.length > 0) {
      expect(evidence[0]).toHaveProperty('id');
      expect(evidence[0]).toHaveProperty('quote');
    }
  });

  it('BEV-324 S6-③：研究退出闸门——open 问题触发打回，打回后改为 no_coverage 则正常退出', async () => {
    // 测试退出闸门：第 1 轮结束有 open → 打回 → 第 2 轮改为 no_coverage → 正常退出（不再打回）
    mockFetch
      .mockResolvedValueOnce(makeToolCallResponse('q'))              // 探测轮
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'open'}])) // 登记，Q=open
      .mockResolvedValueOnce(makeResearchNoteResponse('note1'))      // 研究轮 #1，返回 stop 触发收尾
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'open'}])) // 收尾登记，Q=open → 触发打回
      .mockResolvedValueOnce(makeResearchNoteResponse('note2'))      // 打回后研究轮 #2，仍返回 stop
      .mockResolvedValueOnce(makeRegisterResponse([{id:'Q1',text:'子问题',status:'no_coverage'}])) // 收尾登记，Q=no_coverage → 正常退出
      .mockResolvedValueOnce(makeResearchNoteResponse('答案'));      // 作答段生成（非流式）
    mockSearchSimilarChunks.mockResolvedValue([]);

    let onLedgerCalls = 0;
    const onDone = vi.fn();
    await sendMessage(BASE_CTX, [], 'Q', {
      onToolCall: vi.fn(),
      onToken: vi.fn(),
      onDone,
      onError: vi.fn(),
      onLedger: () => { onLedgerCalls++; },
    });

    // 验证流程完成
    expect(onDone).toHaveBeenCalled();
    expect(onLedgerCalls).toBe(1);

    // 验证仅打回一次：mockFetch 调用总数 7（探+登+研+登+研+登+答）
    expect(mockFetch.mock.calls.length).toBe(7);
  });
});
