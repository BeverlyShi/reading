/**
 * contextAssembly.test.ts — 冻结任务包归一化 + system prompt 组装（硬切阶段 3）
 */
import { describe, it, expect } from 'vitest';

import { assembleTaskPacket } from '../contextAssembly';
import { AGENT_SYSTEM_PROMPT_TEMPLATE, buildAgentSystemPrompt, resolveAgentPrompt } from '../agentSystemPrompt';

const BASE = {
  resolvedQuestion: '  福贵最后剩下了什么？  ',
  books: [{ bookId: 'b1', title: '活着', author: '余华' }],
  researchSessionId: 'rs_1',
  conversationId: 'conv_1',
};

describe('assembleTaskPacket', () => {
  it('去重书目、补空书名、按书数派生 multiBook 与可检索范围', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [
        { bookId: 'b1', title: ' 活着 ' },
        { bookId: 'b1', title: '活着（重复）' },
        { bookId: ' ', title: '空 id' },
        { bookId: 'b2', title: '  ' },
      ],
    });
    expect(packet.searchableBookIds).toEqual(['b1', 'b2']);
    expect(packet.bookTitles.get('b2')).toBe('b2');
    expect(packet.policy.multiBook).toBe(true);
    expect(packet.resolvedQuestion).toBe('福贵最后剩下了什么？');
  });

  it('单书会话 multiBook=false，webAllowed 缺省为真', () => {
    const packet = assembleTaskPacket(BASE);
    expect(packet.policy).toEqual({ webAllowed: true, multiBook: false });
    expect(packet.recalledMemories).toEqual([]);
  });

  it('问答对任一侧为空即整体丢弃', () => {
    expect(assembleTaskPacket({ ...BASE, lastQaPair: { question: '上次问题', answer: '  ' } }).lastQaPair)
      .toBeUndefined();
    expect(assembleTaskPacket({ ...BASE, lastQaPair: { question: '上次问题', answer: '上次答案' } }).lastQaPair)
      .toEqual({ question: '上次问题', answer: '上次答案' });
  });

  it('上一轮答案过长时截断，不把全文塞进每一轮前缀', () => {
    const long = '答'.repeat(2000);
    const packet = assembleTaskPacket({ ...BASE, lastQaPair: { question: 'q', answer: long } });
    expect(packet.lastQaPair?.answer.length).toBe(1200);
  });
});

describe('buildAgentSystemPrompt', () => {
  it('单书写书名与作者，工具列表含联网工具，无软偏好行', () => {
    const prompt = buildAgentSystemPrompt(assembleTaskPacket(BASE), {
      currentDateLine: '2026-08-11（周二）',
      softBookPreference: false,
    });
    expect(prompt).toContain('2026-08-11（周二）');
    expect(prompt).toContain('用户正在读《活着》，作者 余华');
    expect(prompt).toContain('search_web');
    expect(prompt).toContain('[[cite:src_N]]');
    expect(prompt).toContain('福贵最后剩下了什么？');
    expect(prompt).not.toContain('优先在书内检索');
    expect(prompt).not.toContain('{{');
  });

  it('多书列出 bookId 供模型定向', () => {
    const packet = assembleTaskPacket({
      ...BASE,
      books: [{ bookId: 'b1', title: '活着' }, { bookId: 'b2', title: '许三观卖血记' }],
    });
    const prompt = buildAgentSystemPrompt(packet, { currentDateLine: 'D', softBookPreference: false });
    expect(prompt).toContain('本次可检索的书有 2 本');
    expect(prompt).toContain('bookId：b2');
  });

  it('软偏好 book_only 才附加优先书内一行；硬政策 book_only 不附加（工具已被裁掉）', () => {
    const soft = buildAgentSystemPrompt(assembleTaskPacket(BASE), {
      currentDateLine: 'D',
      softBookPreference: true,
    });
    expect(soft).toContain('优先在书内检索');

    const hard = buildAgentSystemPrompt(
      assembleTaskPacket({ ...BASE, policy: { webAllowed: false } }),
      { currentDateLine: 'D', softBookPreference: true },
    );
    expect(hard).not.toContain('优先在书内检索');
    expect(hard).not.toContain('search_web');
  });

  it('resolveAgentPrompt 未知占位符原样保留', () => {
    const out = resolveAgentPrompt('{{currentDate}} / {{unknown}}', {
      currentDate: 'D',
      bookContext: '',
      toolList: '',
      sourcePreference: '',
      resolvedQuestion: '',
    });
    expect(out).toBe('D / {{unknown}}');
    expect(AGENT_SYSTEM_PROMPT_TEMPLATE).toContain('{{resolvedQuestion}}');
  });
});
