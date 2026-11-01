import { describe, expect, it } from 'vitest';
import { topicDescriptionDoc, topicDescriptionOf } from '../topicDescription';

describe('topicDescription', () => {
  it('空段落读出来是空串，空串写回一个空段落', () => {
    expect(topicDescriptionOf({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe('');
    expect(topicDescriptionDoc('  ')).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
  });

  it('一行一段，往返不变', () => {
    const text = '想弄清楚长期记忆该存什么。\n给助手的要求：引用带出处。';
    const doc = topicDescriptionDoc(text);
    expect(doc.content).toHaveLength(2);
    expect(topicDescriptionOf(doc)).toBe(text);
  });

  it('带标记的旧正文只取文字', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '看 ' }, { type: 'text', text: 'MemGPT', marks: [{ type: 'bold' }] }] }] };
    expect(topicDescriptionOf(doc)).toBe('看 MemGPT');
  });
});
