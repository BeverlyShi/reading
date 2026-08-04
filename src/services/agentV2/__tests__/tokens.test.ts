/**
 * tokens.test.ts — 确定性 token 估算（BEV-362）
 * 估算只需稳定，不需计费级精确；验证 CJK/英文/JSON 口径与确定性。
 */
import { describe, it, expect } from 'vitest';
import {
  estimateTokens,
  estimateConversationTokens,
  estimateMessagesTokens,
  estimateRollingSummaryTokens,
  tokenEstimateSample,
  sliceByCodePoints,
  TOKEN_BUDGET,
} from '../tokens';
import { SUMMARY_SCHEMA_VERSION, type ConversationTurn, type RollingSummary } from '../protocol';

describe('estimateTokens', () => {
  it('空串为 0', () => {
    expect(estimateTokens('')).toBe(0);
  });

  it('CJK 每字约 1 token', () => {
    expect(estimateTokens('你好世界')).toBe(4);
  });

  it('英文按 ~4 字符/token', () => {
    expect(estimateTokens('hello world')).toBe(Math.ceil(11 / 4));
  });

  it('确定性：同输入多次结果一致', () => {
    const s = '混合 mixed 文本 123！';
    expect(estimateTokens(s)).toBe(estimateTokens(s));
  });

  it('增补平面（CJK 扩展 B / emoji）按每字约 1 token，不被低估 4 倍', () => {
    const extB = String.fromCodePoint(0x20000).repeat(100); // CJK 扩展 B
    const emoji = '\u{1F600}'.repeat(100);
    expect(estimateTokens(extB)).toBe(100);
    expect(estimateTokens(emoji)).toBe(100);
    // 与 BMP 汉字同口径
    expect(estimateTokens(extB)).toBe(estimateTokens('一'.repeat(100)));
  });

  it('代理对按码点计数，不因 UTF-16 长度而重复计', () => {
    expect(estimateTokens(String.fromCodePoint(0x20000))).toBe(1);
  });
});

describe('sliceByCodePoints', () => {
  it('不切开代理对：截断点落在增补平面字符中间时整体保留', () => {
    const text = `${'a'.repeat(9)}\u{1F600}b`;
    // 裸 slice 会留下孤立高位代理，这正是本函数存在的理由
    expect(/[\uD800-\uDBFF]$/.test(text.slice(0, 10))).toBe(true);
    const sliced = sliceByCodePoints(text, 10);
    expect(sliced).toBe(`${'a'.repeat(9)}\u{1F600}`);
    expect(/[\uD800-\uDBFF]$/.test(sliced)).toBe(false);
  });

  it('按码点计数，不按 UTF-16 码元', () => {
    const emoji = '\u{1F600}'.repeat(5); // 10 个码元、5 个码点
    expect(sliceByCodePoints(emoji, 3)).toBe('\u{1F600}'.repeat(3));
    expect(sliceByCodePoints(emoji, 5)).toBe(emoji);
  });

  it('max 超过码点数原样返回；max<=0 返回空串', () => {
    expect(sliceByCodePoints('你好', 99)).toBe('你好');
    expect(sliceByCodePoints('你好', 0)).toBe('');
    expect(sliceByCodePoints('你好', -1)).toBe('');
    expect(sliceByCodePoints('', 5)).toBe('');
  });
});

describe('estimateConversationTokens', () => {
  it('累加各轮内容 + 固定开销', () => {
    const turns: ConversationTurn[] = [
      { messageId: 'm1', role: 'user', content: '你好', createdAt: 'x' },
      { messageId: 'm2', role: 'assistant', content: '你好呀', createdAt: 'x' },
    ];
    expect(estimateConversationTokens(turns)).toBe((2 + 4) + (3 + 4));
  });
});

describe('estimateMessagesTokens（C1-c）', () => {
  it('逐条累加正文 + role 固定开销；空数组为 0', () => {
    expect(estimateMessagesTokens([])).toBe(0);
    expect(estimateMessagesTokens([{ content: '你好' }, { content: '你好呀' }]))
      .toBe((2 + 4) + (3 + 4));
  });

  it('content 为 null/缺省时只计 role 开销', () => {
    expect(estimateMessagesTokens([{ content: null }, {}])).toBe(4 + 4);
  });

  it('tool_calls 计入——研究环 assistant 轮正文常为空，体积全在工具参数里', () => {
    const toolCalls = [{ id: 'tu-1', type: 'function', function: { name: 'search_books', arguments: '{"query":"深度工作"}' } }];
    const withTools = estimateMessagesTokens([{ content: null, tool_calls: toolCalls }]);
    expect(withTools).toBe(estimateTokens(JSON.stringify(toolCalls)) + 4);
    expect(withTools).toBeGreaterThan(estimateMessagesTokens([{ content: null }]));
  });

  it('确定性：同输入多次结果一致', () => {
    const messages = [{ content: '混合 mixed 文本' }, { content: null, tool_calls: [{ a: 1 }] }];
    expect(estimateMessagesTokens(messages)).toBe(estimateMessagesTokens(messages));
  });
});

describe('estimateRollingSummaryTokens', () => {
  it('按 state 序列化规模估算', () => {
    const summary: RollingSummary = {
      conversationId: 'c', version: 1, schemaVersion: SUMMARY_SCHEMA_VERSION,
      summarizerVersion: 'v', status: 'current', coveredThroughMessageId: 'm', sourceHash: 'h',
      state: {
        userProvidedContext: [], constraints: [], decisions: [], referents: [],
        priorAnswers: [], openThreads: [], corrections: [],
      },
    };
    expect(estimateRollingSummaryTokens(summary)).toBeGreaterThan(0);
  });
});

describe('tokenEstimateSample', () => {
  it('differenceRatio 用真实 usage 校准', () => {
    expect(tokenEstimateSample(80, 100).differenceRatio).toBeCloseTo(0.2);
  });
  it('actual<=0 时比率为 0', () => {
    expect(tokenEstimateSample(80, 0).differenceRatio).toBe(0);
  });
});

describe('TOKEN_BUDGET', () => {
  it('触发阈值 > 回落目标', () => {
    expect(TOKEN_BUDGET.summaryTrigger).toBeGreaterThan(TOKEN_BUDGET.recentTarget);
  });
});
