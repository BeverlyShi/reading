/**
 * agentPipeline.e2e.guards.test.ts — agent 管线端到端回归：护栏收口 / 出口打标 / 失败兜底
 * （硬切 §2.9-1）
 *
 * 与 e2e.test.ts 同一套 harness（只 mock 模型与外部 IO），这里的脚本专门把循环逼到边界上：
 * 预算见底、读页见底、引用缺失或对不上、模型 API 挂掉。共同的验收口径是「答案照常交付、
 * 问题只打标」——旧管线那套硬闸让用户拿不到答案，正是硬切要消掉的东西。
 */
import { describe, it, expect } from 'vitest';

import {
  bookHit,
  createPipeline,
  toolMessagesOf,
  userMessagesOf,
  webHit,
} from './agentPipelineHarness';

describe('检索预算耗尽强制收口', () => {
  it('注入收口指令 + toolChoice 转 none，模型最后一轮的文本就是答案', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        { toolCalls: [{ name: 'search_web', args: { query: '活着 结局' } }] },
        { content: '只能基于已经查到的这些材料回答。' },
      ],
      limits: { maxSearchCalls: 2 },
      searchBooks: () => [bookHit()],
      webSearch: () => ({ results: [webHit()] }),
    });
    const result = await pipeline.run();

    expect(pipeline.model.calls.map(call => call.toolChoice)).toEqual(['auto', 'auto', 'none']);
    const injected = userMessagesOf(result).pop();
    expect(injected).toContain('检索次数已用尽（2/2）');
    expect(injected).toContain('请基于现有证据作答');
    expect(result.guardEvents.map(event => event.kind)).toEqual(['budget_exhausted']);
    expect(result.rounds).toBe(3);
    expect(result.kind).toBe('answer');
    expect(result.answerText).toBe('只能基于已经查到的这些材料回答。');
  });

  it('收口轮模型仍发工具调用也照样终止，那一轮的工具不执行', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: 'a' } }] },
        {
          toolCalls: [{ name: 'search_book', args: { query: 'b' } }],
          content: '资料不足，只能说到这里。',
        },
      ],
      limits: { maxSearchCalls: 1 },
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(pipeline.searchBookCalls).toHaveLength(1);
    expect(result.rounds).toBe(2);
    expect(result.answerText).toBe('资料不足，只能说到这里。');
  });
});

describe('读页预算独立耗尽', () => {
  it('pageReads 打满即收口，检索池未满不受影响', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'fetch_url', args: { url: 'https://example.com/a' } }] },
        { toolCalls: [{ name: 'fetch_url', args: { url: 'https://example.com/b' } }] },
        { content: '基于抓到的两篇网页作答。' },
      ],
      limits: { maxPageReads: 2, maxSearchCalls: 12 },
      readWebpage: url => ({ content: `${url} 的正文内容。`, title: '页面', truncated: false }),
    });
    const result = await pipeline.run();

    expect(pipeline.readWebpageCalls).toHaveLength(2);
    expect(pipeline.webSearchCalls).toHaveLength(0);
    expect(result.guardEvents.map(event => event.kind)).toEqual(['page_reads_exhausted']);
    expect(userMessagesOf(result).pop()).toContain('网页读取次数已用尽（2/2）');
    expect(pipeline.model.calls.map(call => call.toolChoice)).toEqual(['auto', 'auto', 'none']);
  });
});

describe('出口软校验只打标不拦截', () => {
  it('零引用：答案照常返回，只标 zeroCitation', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        { content: '大概是说他最后什么都没剩下吧。' },
      ],
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(result.kind).toBe('answer');
    expect(result.answerText).toBe('大概是说他最后什么都没剩下吧。');
    expect(result.exitCheck.zeroCitation).toBe(true);
    expect(result.exitCheck.citedAliases).toEqual([]);
    // 打标不影响证据交付
    expect(result.evidence.map(entry => entry.alias)).toEqual(['src_1']);
  });

  it('引用对不上语料：mismatch 打标，答案原样交付', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        { content: '这本书真正想讲的是命运与偶然之间的哲学命题[[cite:src_1]]。' },
      ],
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(result.exitCheck.citedAliases).toEqual(['src_1']);
    expect(result.exitCheck.mismatchedAliases).toEqual(['src_1']);
    expect(result.exitCheck.invalidIds).toEqual([]);
    expect(result.answerText).toBe('这本书真正想讲的是命运与偶然之间的哲学命题[[cite:src_1]]。');
    expect(result.kind).toBe('answer');
  });

  it('引用了不存在的别名：invalidIds 打标，答案原样交付', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        { content: '福贵最后剩下的只有那头叫福贵的老牛[[cite:src_1]]，家珍早就走了[[cite:src_9]]。' },
      ],
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(result.exitCheck.citedAliases).toEqual(['src_1', 'src_9']);
    expect(result.exitCheck.invalidIds).toEqual(['src_9']);
    expect(result.exitCheck.mismatchedAliases).toEqual([]);
    expect(result.answerText).toContain('[[cite:src_9]]');
  });
});

describe('模型 API 失败兜底', () => {
  it('第二轮模型调用抛错：返回 error 形状并保留已登记的证据', async () => {
    const pipeline = createPipeline({
      script: [
        { toolCalls: [{ name: 'search_book', args: { query: '福贵 老牛' } }] },
        new Error('DeepSeek 500: upstream error'),
      ],
      searchBooks: () => [bookHit()],
    });
    const result = await pipeline.run();

    expect(result.kind).toBe('error');
    expect(result.answerText).toBe('');
    expect(result.message).toContain('检索中断');
    expect(result.message).toContain('DeepSeek 500');
    // 中断前登记的证据不丢：调用方要拿它呈现「已经查到的资料」
    expect(result.evidence.map(entry => entry.alias)).toEqual(['src_1']);
    expect(toolMessagesOf(result)[0]).toContain('[src_1]');
    expect(result.rounds).toBe(2);
    expect(pipeline.events[pipeline.events.length - 1]).toMatchObject({ type: 'final', kind: 'error' });
  });

  it('用户中止原样上抛，不当成失败作答', async () => {
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const pipeline = createPipeline({ script: [abort] });
    await expect(pipeline.run()).rejects.toBe(abort);
  });
});
