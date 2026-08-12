/**
 * toolContextCompactor.test.ts — 工具上下文压缩（上下文架构 阶段 5，方案 §4.5）
 *
 * 覆盖七条规则：阈值触发（按预计 input tokens 现算）、配对不破、最近 N 组留原文、
 * 只压已落缓存的、回执可读、unresolvedQuestions 恒空、只动工具原文不碰其余段落。
 */
import { describe, it, expect } from 'vitest';

import { compactToolContext } from '../toolContextCompactor';
import { estimateMessagesTokens } from '../../tokens';
import type { LlmMessage } from '../../../llm/types';

/** 一段够肥的工具原文：CJK 约 1 token/字，长度即 token 数 */
function bulk(tokens: number, alias: string): string {
  return `[${alias}] ${'福贵把那头老牛牵回家'.repeat(Math.ceil(tokens / 10))}`;
}

/** 一组：assistant(tool_calls) + 对应的 tool 结果 */
function group(id: string, alias: string, tokens = 4000): LlmMessage[] {
  return [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id, type: 'function', function: { name: 'search_book', arguments: '{"query":"福贵"}' } },
      ],
    },
    { role: 'tool', tool_call_id: id, content: bulk(tokens, alias) },
  ];
}

function conversation(groupCount: number, tokensEach = 4000): LlmMessage[] {
  const messages: LlmMessage[] = [
    { role: 'system', content: '你是阅读助手' },
    { role: 'user', content: '福贵最后剩下了什么？' },
  ];
  for (let i = 1; i <= groupCount; i += 1) {
    messages.push(...group(`call_${i}`, `src_${i}`, tokensEach));
  }
  return messages;
}

function allIds(count: number): Set<string> {
  return new Set(Array.from({ length: count }, (_, i) => `call_${i + 1}`));
}

/** 每条 tool 消息都得有一条在它之前、声明了同一个 tool_call_id 的 assistant */
function assertPaired(messages: LlmMessage[]): void {
  const declared = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) declared.add(call.id);
    }
    if (message.role === 'tool') {
      expect(message.tool_call_id).toBeTruthy();
      expect(declared.has(message.tool_call_id!)).toBe(true);
    }
  }
}

describe('compactToolContext 触发条件', () => {
  it('未超阈值时一个字节都不动', () => {
    const messages = conversation(6);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1_000_000,
      cached: allIds(6),
    });

    expect(result.compacted).toEqual([]);
    expect(result.messages).toEqual(messages);
    expect(result.before).toBe(result.after);
  });

  it('thresholdTokens=0 视为不压', () => {
    const messages = conversation(6);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 0,
      cached: allIds(6),
    });
    expect(result.compacted).toEqual([]);
    expect(result.messages).toEqual(messages);
  });

  it('触发依据是现算的预计 input tokens：before 与 estimateMessagesTokens 同口径', () => {
    const messages = conversation(6);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1000,
      cached: allIds(6),
    });
    expect(result.before).toBe(estimateMessagesTokens(messages));
    expect(result.after).toBe(estimateMessagesTokens(result.messages));
    expect(result.after).toBeLessThan(result.before);
  });
});

describe('compactToolContext 压缩范围', () => {
  it('最近 N 组保留原文，更早的组换回执，且不留孤立 tool 消息', () => {
    const messages = conversation(6);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1000,
      cached: allIds(6),
    });

    expect(result.compacted.map(receipt => receipt.toolCallId)).toEqual(['call_1', 'call_2', 'call_3']);
    // 消息条数一条不少：压缩只换 content，绝不删消息
    expect(result.messages).toHaveLength(messages.length);
    assertPaired(result.messages);

    const contentOf = (id: string) =>
      result.messages.find(message => message.role === 'tool' && message.tool_call_id === id)?.content ?? '';
    expect(contentOf('call_1')).toContain('已压缩的工具结果');
    for (const id of ['call_4', 'call_5', 'call_6']) {
      const original = messages.find(m => m.role === 'tool' && m.tool_call_id === id)!.content;
      expect(contentOf(id)).toBe(original);
    }
  });

  it('不在 cached 里的组不被压（缓存写失败的那轮原文照留）', () => {
    const messages = conversation(6);
    const cached = new Set(['call_1', 'call_3']);
    const result = compactToolContext(messages, { keepRecentGroups: 3, thresholdTokens: 1000, cached });

    expect(result.compacted.map(receipt => receipt.toolCallId)).toEqual(['call_1', 'call_3']);
    const call2 = result.messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_2')!;
    expect(call2.content).toBe(messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_2')!.content);
    assertPaired(result.messages);
  });

  it('一个 cached 都没有时不压，也不谎报 token 变化', () => {
    const messages = conversation(6);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1000,
      cached: new Set<string>(),
    });
    expect(result.compacted).toEqual([]);
    expect(result.messages).toEqual(messages);
    expect(result.after).toBe(result.before);
  });

  it('组数不超过 keepRecentGroups 时无可压对象', () => {
    const messages = conversation(3, 12_000);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1000,
      cached: allIds(3),
    });
    expect(result.compacted).toEqual([]);
    expect(result.messages).toEqual(messages);
  });

  it('只动工具原文：system / user / 终局 assistant 正文一律不碰', () => {
    const messages = conversation(6);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1000,
      cached: allIds(6),
    });
    expect(result.messages[0]).toEqual(messages[0]);
    expect(result.messages[1]).toEqual(messages[1]);
    const assistants = result.messages.filter(m => m.role === 'assistant');
    expect(assistants).toEqual(messages.filter(m => m.role === 'assistant'));
  });

  it('同一组里多条 tool 结果各压各的，配对仍然完整', () => {
    const messages: LlmMessage[] = [
      { role: 'user', content: '问题' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          { id: 'call_a', type: 'function', function: { name: 'search_book', arguments: '{}' } },
          { id: 'call_b', type: 'function', function: { name: 'search_web', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_a', content: bulk(9000, 'src_1') },
      { role: 'tool', tool_call_id: 'call_b', content: bulk(9000, 'src_2') },
      ...group('call_c', 'src_3', 9000),
    ];
    const result = compactToolContext(messages, {
      keepRecentGroups: 1,
      thresholdTokens: 1000,
      cached: new Set(['call_a', 'call_b', 'call_c']),
    });

    expect(result.compacted.map(receipt => receipt.toolCallId)).toEqual(['call_a', 'call_b']);
    expect(result.compacted.map(receipt => receipt.toolName)).toEqual(['search_book', 'search_web']);
    assertPaired(result.messages);
  });
});

/**
 * 二次压缩：驱动器每轮开头都压一次，而压缩对象是「除最近 N 组之外的全部组」——上一轮压出来的
 * 回执还在这个范围里。不认出来就会被再压一遍：别名解析对着回执文本跑（那里的别名没有方括号）
 * 一个都匹配不到，回执改写成「证据别名：无」，模型据以引用的 src_N ↔ 调用映射当场丢失。
 */
describe('compactToolContext 不重复压已经是回执的组', () => {
  function receiptOf(messages: LlmMessage[], id: string): string {
    return messages.find(m => m.role === 'tool' && m.tool_call_id === id)!.content!;
  }

  it('同一份 messages 连压两次：第二次不再处理同一组，回执一个字不动', () => {
    const opts = { keepRecentGroups: 3, thresholdTokens: 1000, cached: allIds(6) };
    const first = compactToolContext(conversation(6), opts);
    const second = compactToolContext(first.messages, opts);

    expect(first.compacted.map(r => r.toolCallId)).toEqual(['call_1', 'call_2', 'call_3']);
    expect(second.compacted).toEqual([]);
    expect(second.messages).toEqual(first.messages);
  });

  it('两轮之后回执里的别名与首次压缩时一致，没有变成「无」', () => {
    const opts = { keepRecentGroups: 3, thresholdTokens: 1000, cached: allIds(8) };
    const first = compactToolContext(conversation(6), opts);
    // 又跑了两轮工具：此时最旧的三组已经是回执，第 4、5 组才是新的压缩对象
    const grown = [...first.messages, ...group('call_7', 'src_7'), ...group('call_8', 'src_8')];
    const second = compactToolContext(grown, opts);

    expect(second.compacted.map(r => r.toolCallId)).toEqual(['call_4', 'call_5']);
    expect(second.compacted.map(r => r.evidenceAliases)).toEqual([['src_4'], ['src_5']]);
    expect(receiptOf(second.messages, 'call_1')).toBe(receiptOf(first.messages, 'call_1'));
    expect(receiptOf(second.messages, 'call_1')).toContain('src_1');
    expect(receiptOf(second.messages, 'call_1')).not.toContain('证据别名：无');
  });
});

describe('compactToolContext 回执内容', () => {
  it('回执带得出 toolCallId、工具名、别名与取回方式', () => {
    const messages = conversation(4);
    const result = compactToolContext(messages, {
      keepRecentGroups: 3,
      thresholdTokens: 1000,
      cached: allIds(4),
    });

    const receipt = result.compacted[0];
    expect(receipt.toolCallId).toBe('call_1');
    expect(receipt.toolName).toBe('search_book');
    expect(receipt.evidenceAliases).toEqual(['src_1']);
    expect(receipt.rehydratable).toBe(true);
    // 本期没有可靠来源，恒空（留给将来的位）
    expect(receipt.unresolvedQuestions).toEqual([]);

    const text = result.messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_1')!.content!;
    expect(text).toContain('call_1');
    expect(text).toContain('src_1');
    expect(text).toContain('read_evidence');
    // 摘要是截断后的原文，不是整段原文
    expect(text.length).toBeLessThan(messages[3].content!.length);
  });
});
