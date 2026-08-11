/**
 * agentPipeline.e2e.test.ts — agent 管线端到端回归：检索作答主干（硬切 §2.9-1）
 *
 * 断言粒度是最终 AgentRunResult 与答案文本本身，不逐步核对内部调用：模型与外部 IO 之外
 * 全是生产代码（驱动器 + 工具层 + 证据登记 + 出口校验），这里验的是它们串起来之后
 * 「模型看见了什么、答案带回了什么」。护栏 / 出口打标 / 失败兜底见 e2e.guards.test.ts。
 *
 * 每个用例对应一条实测暴露的病根，见方案 §2.9-1。
 */
import { describe, it, expect } from 'vitest';

import {
  bookHit,
  createPipeline,
  toolMessagesOf,
  webHit,
} from './agentPipelineHarness';

describe('书内检索作答', () => {
  it('search_book 命中后引用书内原文作答，引用可逐字对照', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛 结局' } }] },
        { content: '福贵最后剩下的只有那头叫福贵的老牛[[cite:src_1]]。' },
      ],
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(result.kind).toBe('answer');
    expect(result.rounds).toBe(2);
    expect(result.answerText).toContain('那头叫福贵的老牛');
    expect(result.exitCheck).toEqual({
      citedAliases: ['src_1'],
      zeroCitation: false,
      invalidIds: [],
      mismatchedAliases: [],
    });

    // 证据经真实工具层登记，别名取登记簿分配的 alias_ordinal
    expect(result.evidence.map(entry => entry.alias)).toEqual(['src_1']);
    expect(result.evidence[0].sourceType).toBe('book');
    expect(result.evidence[0].sourceFacts).toMatchObject({ bookRef: 'book:b1', chapterTitle: '第十一章' });
    expect(pipeline.searchBookCalls).toHaveLength(1);
    expect(pipeline.attempts[0]).toMatchObject({ tool: 'search_books', status: 'completed' });

    // 模型确实看到了带编号的书内片段
    expect(toolMessagesOf(result)[0]).toContain('[src_1] 《《活着》 · 第十一章》');
    expect(toolMessagesOf(result)[0]).toContain('福贵最后剩下的只有那头叫福贵的老牛。');
    expect(pipeline.answerDeltas.join('')).toBe(result.answerText);
  });
});

describe('书内无果转网搜（Busy Brain 病根）', () => {
  it('search_book 落空 → search_web → fetch_url 展开原文 → 引用网页证据作答', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '量子计算 商业化' } }] },
        { toolCalls: [{ name: 'search_web', args: { query: '量子计算 商业化 2026', topic: 'news' } }] },
        // 搜索摘要给的是聚合页，模型抓的是摘要里提到的详情页（新 URL，故拿到新别名）
        { toolCalls: [{ name: 'fetch_url', args: { url: 'https://example.com/quantum/2026-report' } }] },
        { content: '量子计算在 2026 年进入了小规模商业试点[[cite:src_3]]。' },
      ],
      searchBooks: () => [],
      webSearch: () => ({
        results: [
          webHit(),
          webHit({ title: '量子计算年度报告', url: 'https://example.com/quantum/index' }),
        ],
      }),
      readWebpage: () => ({
        content: '量子计算在 2026 年进入了小规模商业试点，金融与制药是最先落地的两个行业。',
        title: '2026 量子计算年度报告',
        truncated: true,
      }),
    });
    const result = await pipeline.run();

    // 三种工具都真的执行了（转网搜不是「说要搜」而是搜了）
    expect(pipeline.searchBookCalls).toHaveLength(1);
    expect(pipeline.webSearchCalls).toHaveLength(1);
    expect(pipeline.readWebpageCalls).toEqual(['https://example.com/quantum/2026-report']);
    expect(pipeline.webSearchCalls[0].opts).toMatchObject({ topic: 'news' });

    // 别名跨工具连续分配
    expect(result.evidence.map(entry => entry.alias)).toEqual(['src_1', 'src_2', 'src_3']);
    expect(result.evidence[2].sourceFacts).toMatchObject({
      url: 'https://example.com/quantum/2026-report',
      origin: 'read_page',
    });

    const toolMessages = toolMessagesOf(result);
    expect(toolMessages[0]).toContain('未检索到相关书内片段');
    expect(toolMessages[1]).toContain('[src_1]');
    expect(toolMessages[1]).toContain('[src_2]');
    // 截断标志如实进 tool 消息：模型据此知道后半页没拿到
    expect(toolMessages[2]).toContain('页面过长，正文已截断');

    expect(result.exitCheck.citedAliases).toEqual(['src_3']);
    expect(result.exitCheck.mismatchedAliases).toEqual([]);
    expect(result.kind).toBe('answer');
  });
});

describe('时效题看发布日期（特斯拉病根）', () => {
  it('两条结果的发布日期都进 tool 消息，模型据此引用较新的一条', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_web', args: { query: '特斯拉 收盘价', topic: 'finance' } }] },
        { content: '特斯拉最新收盘价为 402.50 美元[[cite:src_2]]。' },
      ],
      packet: { resolvedQuestion: '特斯拉最新股价是多少？' },
      webSearch: () => ({
        results: [
          webHit({
            title: '特斯拉股价回顾',
            url: 'https://example.com/tsla/2025',
            snippet: '特斯拉股价当时约为 180 美元。',
            publishedAt: '2025-01-10',
          }),
          webHit({
            title: '特斯拉收盘播报',
            url: 'https://example.com/tsla/latest',
            snippet: '特斯拉最新收盘价为 402.50 美元，创下年内新高。',
            publishedAt: '2026-08-10',
          }),
        ],
      }),
    });
    const result = await pipeline.run();

    const searchMessage = toolMessagesOf(result)[0];
    expect(searchMessage).toContain('发布于 2025-01-10');
    expect(searchMessage).toContain('发布于 2026-08-10');
    // 第二轮请求里确实带着这段文本——发布日期对模型可见（旧管线 publishedAt 不可见的回归点）
    const secondRound = pipeline.model.calls[1].messages;
    expect(secondRound.some(message => message.role === 'tool' && message.content === searchMessage)).toBe(true);

    expect(result.exitCheck.citedAliases).toEqual(['src_2']);
    expect(result.exitCheck.mismatchedAliases).toEqual([]);
    expect(result.evidence[1].sourceFacts).toMatchObject({ publishedAt: '2026-08-10' });
  });
});

describe('重复调用去重', () => {
  it('相同参数第二次不真执行、回拦截文案，且不吃检索预算', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' }, id: 'c1' }] },
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' }, id: 'c2' }] },
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 家珍' }, id: 'c3' }] },
        { content: '书里只提到那头老牛。' },
      ],
      limits: { maxSearchCalls: 2 },
      searchBooks: input => [bookHit({ resultRef: `book:b1#${input.action.query}` })],
    });
    const result = await pipeline.run();

    // 桩计数为 2：中间那次被去重拦在工具层之前
    expect(pipeline.searchBookCalls).toHaveLength(2);
    expect(pipeline.attempts).toHaveLength(2);
    const dedupMessage = result.messages.find(
      message => message.role === 'tool' && message.tool_call_id === 'c2',
    );
    expect(dedupMessage?.content).toContain('已执行过，结果同 src_1');

    // 去重不耗预算：第三轮仍是 auto（若被计数，这一轮就该收口了），两次真检索之后才收口
    expect(pipeline.model.calls.map(call => call.toolChoice)).toEqual(['auto', 'auto', 'auto', 'none']);
    expect(result.guardEvents.map(event => event.kind)).toEqual(['dedup', 'budget_exhausted']);
    expect(result.answerText).toBe('书里只提到那头老牛。');
  });
});

describe('工具政策', () => {
  it('webAllowed=false 时模型只见 search_book，system prompt 也不提联网工具', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        { content: '书里说他只剩下那头老牛[[cite:src_1]]。' },
      ],
      packet: { policy: { webAllowed: false } },
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(pipeline.model.calls.map(call => call.toolNames)).toEqual([['search_book'], ['search_book']]);
    const systemPrompt = result.messages[0].content ?? '';
    expect(systemPrompt).toContain('- search_book');
    expect(systemPrompt).not.toContain('search_web');
    expect(systemPrompt).not.toContain('fetch_url');
  });

  it('模型交出非法 JSON 参数时回纠错文案，改正后照常检索', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: '{"query":' }] },
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        { content: '书里说他只剩下那头老牛[[cite:src_1]]。' },
      ],
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(toolMessagesOf(result)[0]).toContain('不是合法 JSON');
    expect(pipeline.searchBookCalls).toHaveLength(1);
    expect(result.evidence.map(entry => entry.alias)).toEqual(['src_1']);
    expect(result.kind).toBe('answer');
  });
});
