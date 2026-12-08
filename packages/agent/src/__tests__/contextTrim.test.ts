import { describe, expect, it } from 'vitest';

import { CONTEXT_LINE_KEEP, TOOL_RESULT_KEEP, trimContext, type Msg } from '../extensions/contextTrim.js';
import { USER_CONTEXT_TYPE } from '../extensions/userContext.js';

type Part = { type: string; [k: string]: unknown };
const user = (text: string): Msg => ({ role: 'user', content: text });
const where = (text: string): Msg => ({ role: 'custom', customType: USER_CONTEXT_TYPE, content: text, display: false });
const result = (text: string, extra: Part[] = []): Msg => ({ role: 'toolResult', toolName: 'read', content: [{ type: 'text', text }, ...extra] });
const reply = (text: string): Msg => ({ role: 'assistant', content: [{ type: 'text', text }] });

describe('trimContext：发给模型前给历史瘦身', () => {
  it('不到两轮、或旧的都不大时原样返回（同一个数组）', () => {
    const one = [where('x'.repeat(5000)), user('a'), result('y'.repeat(9000))];
    expect(trimContext(one, 'zh')).toBe(one);
    const small = [where('在这'), user('a'), result('短'), reply('好'), user('b')];
    expect(trimContext(small, 'zh')).toBe(small);
  });

  it('最近两轮原样；更早的长位置行缩到开头、大工具结果只留开头并说明原长，图换成一句', () => {
    const longLine = `[位置] 选中了：「${'甲'.repeat(1000)}」`;
    const big = '乙'.repeat(9000);
    const img = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const msgs = [
      where(longLine), user('第一句'), result(big, [img]), reply('读完了'),
      where(longLine), user('第二句'), result(big), reply('好'),
      where(longLine), user('第三句'), result(big),
    ];
    const out = trimContext(msgs, 'zh');
    expect(out).not.toBe(msgs);
    // 第一轮被瘦身
    expect(Array.from(out[0].content as string)).toHaveLength(CONTEXT_LINE_KEEP + '…（较早的位置行，已缩短）'.length);
    expect(out[0].content).toMatch(/较早的位置行，已缩短/);
    const first = out[2].content as Array<{ type: string; text?: string }>;
    expect(first.map(p => p.type)).toEqual(['text', 'text']);
    expect(first[0].text!.startsWith('乙'.repeat(TOOL_RESULT_KEEP))).toBe(true);
    expect(first[0].text).toMatch(/原有 9000 字/);
    expect(first[1].text).toMatch(/1 张图，已省略/);
    expect(out[1]).toBe(msgs[1]);
    expect(out[3]).toBe(msgs[3]);
    // 倒数两轮（从「第二句」起）原样
    for (let i = 5; i < msgs.length; i++) expect(out[i]).toBe(msgs[i]);
    expect(out[4]).not.toBe(msgs[4]);
    // 原数组没被改
    expect(msgs[0].content).toBe(longLine);
  });

  it('同一条消息每轮缩成的样子一样（模型服务的前缀缓存靠它）', () => {
    const msgs = [where('甲'.repeat(800)), user('1'), result('乙'.repeat(5000)), user('2'), user('3')];
    const a = trimContext(msgs, 'zh');
    const b = trimContext([...msgs, user('4')], 'zh');
    expect(b[0]).toEqual(a[0]);
    expect(b[2]).toEqual(a[2]);
  });

  it('英文说明', () => {
    const out = trimContext([result('x'.repeat(5000)), user('1'), user('2')], 'en');
    expect((out[0].content as Array<{ text: string }>)[0].text).toMatch(/Earlier tool result: 5000 characters/);
  });
});
