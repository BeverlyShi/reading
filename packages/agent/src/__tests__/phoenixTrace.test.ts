import { describe, expect, it } from 'vitest';
import type { SpanNode } from '@reading/mcp/eval/phoenix';

import { callInfoOf, decorateRound, userContextOf } from '../phoenixTrace.js';

const node = (name: string, children: SpanNode[] = []): SpanNode => ({
  name, kind: 'CHAIN' as SpanNode['kind'], startMs: 0, endMs: 1, attributes: {}, children,
});

describe('phoenixTrace · 给评测台那棵树补 app 侧细节', () => {
  it('assistant 消息 → 一次调用：token 含缓存命中、停在哪、说了什么、调了哪些工具', () => {
    const call = callInfoOf({
      role: 'assistant',
      usage: { input: 100, cacheRead: 900, output: 50 },
      stopReason: 'toolUse',
      content: [{ type: 'thinking', thinking: '想' }, { type: 'text', text: '先查一下' }, { type: 'toolCall', name: 'check_feeds', arguments: { action: 'list' } }],
    });
    expect(call).toEqual({
      input: 100, cacheRead: 900, output: 50, stopReason: 'toolUse', text: '先查一下',
      toolCalls: [{ name: 'check_feeds', args: { action: 'list' } }],
    });
    expect(callInfoOf({ role: 'user', content: 'x' })).toBeNull();
  });

  it('找出这一轮附给模型的「用户在哪」', () => {
    expect(userContextOf([
      { role: 'user', content: '问' },
      { role: 'custom', customType: 'wenji_user_context', content: '[用户此刻在 app 里的位置] 订阅' },
    ])).toBe('[用户此刻在 app 里的位置] 订阅');
    expect(userContextOf([{ role: 'user', content: '问' }])).toBeUndefined();
  });

  it('LLM 节点按顺序对上调用；超时的那次标 ERROR，根上 token 按调用累加', () => {
    const root = node('root', [node('turn 1', [node('llm'), node('read')]), node('turn 2', [node('llm')])]);
    decorateRound(root, [
      { input: 10, cacheRead: 90, output: 5, stopReason: 'toolUse', toolCalls: [{ name: 'read', args: { path: 'a' } }] },
      { input: 20, cacheRead: 0, output: 0, stopReason: 'error', error: 'Request timed out.', toolCalls: [] },
    ], { fullPrompt: '写速递', userContext: '[位置] 订阅' });

    const [first, second] = root.children.map(turn => turn.children[0]);
    expect(first.attributes['llm.token_count.prompt']).toBe(100);
    expect(first.attributes['llm.token_count.prompt_details.cache_read']).toBe(90);
    expect(first.attributes['llm.output_messages.0.message.tool_calls.0.tool_call.function.name']).toBe('read');
    expect(first.attributes['llm.input_messages.0.message.content']).toBe('[位置] 订阅');
    expect(first.attributes['llm.input_messages.1.message.content']).toBe('写速递');
    expect(first.error).toBeUndefined();
    expect(second.error).toBe('Request timed out.');
    expect(root.attributes['llm.token_count.prompt']).toBe(120);
    expect(root.attributes['llm.token_count.completion']).toBe(5);
    expect(root.attributes['metadata.user_context']).toBe('[位置] 订阅');
  });
});
