import { describe, expect, it } from 'vitest';

import { AGENT_QUOTE_MAX, formatAttachmentBlock, formatQuoteBlock, makeQuote, type AgentAttachment } from '@reading/core/agent';

import { historyOf } from '../host.js';

describe('historyOf：老会话回放给界面', () => {
  it('用户、回复、工具（失败带原因）、页面卡片、整理分隔线；跳过附加的位置行和删除', () => {
    const messages = [
      { role: 'custom', customType: 'wenji_user_context', content: '[位置]' },
      { role: 'user', content: [{ type: 'text', text: '帮我写一页' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先看主题' },
          { type: 'text', text: '好的' },
          { type: 'toolCall', id: 't1', name: 'edit_page', arguments: { title: 'A' } },
          { type: 'toolCall', id: 't2', name: 'read', arguments: { path: 'x.md' } },
        ],
      },
      {
        role: 'toolResult', toolCallId: 't1', isError: false, content: [],
        details: { pageChanges: [{ action: 'create', path: 'a.md', title: 'A' }, { action: 'delete', path: 'b.md', title: 'B' }] },
      },
      { role: 'toolResult', toolCallId: 't2', isError: true, content: [{ type: 'text', text: '没有这个文件' }] },
      { role: 'compactionSummary', summary: '…' },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '帮我写一页' },
      { kind: 'assistant', text: '好的', thinking: '先看主题' },
      { kind: 'tool', id: 't1', tool: 'edit_page', args: { title: 'A' }, ok: true },
      { kind: 'tool', id: 't2', tool: 'read', args: { path: 'x.md' }, ok: false, error: '没有这个文件' },
      { kind: 'page', change: { action: 'create', path: 'a.md', title: 'A' } },
      { kind: 'compaction' },
    ]);
  });

  it('带附件的一句：图片还原成 data 地址，文件从末尾说明段拆出来，正文不带说明段', () => {
    const atts: AgentAttachment[] = [
      { id: '11111111-1111-4111-8111-111111111111', kind: 'image', name: '截图.png', size: 10, path: '/a/1/截图.png', mime: 'image/png' },
      { id: '22222222-2222-4222-8222-222222222222', kind: 'pdf', name: '综述.pdf', size: 20, path: '/a/2/综述.pdf', textPath: '/a/2/综述.pdf.txt' },
    ];
    const messages = [
      // 带图时 Pi 会在后面再追加一行图片说明
      { role: 'user', content: [{ type: 'text', text: `看看这两个${formatAttachmentBlock(atts)}\n\n[Image resized from 3000x2000]` }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] },
      { role: 'user', content: [{ type: 'text', text: formatAttachmentBlock([atts[1]]).trimStart() }] },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '看看这两个', images: ['data:image/png;base64,QUJD'], files: [{ id: atts[1].id, kind: 'pdf', name: '综述.pdf', size: 20, path: '/a/2/综述.pdf', textPath: '/a/2/综述.pdf.txt' }] },
      { kind: 'user', text: '', files: [{ id: atts[1].id, kind: 'pdf', name: '综述.pdf', size: 20, path: '/a/2/综述.pdf', textPath: '/a/2/综述.pdf.txt' }] },
    ]);
  });

  it('带引用（AI 伴读）的一句：引用段拆出来成 quote，和附件段一起时也拆得开', () => {
    const quote = makeQuote('  生成式分子设计最大的问题不是能不能生成。 ', { kind: 'page', title: '研究笔记', path: 'questions/AI 生物医药/研究笔记.md' })!;
    const pdf: AgentAttachment = { id: '33333333-3333-4333-8333-333333333333', kind: 'text', name: 'a.md', size: 1, path: '/a/3/a.md' };
    const messages = [
      { role: 'user', content: [{ type: 'text', text: `解释一下${formatQuoteBlock(quote)}` }] },
      { role: 'user', content: [{ type: 'text', text: `对照这个${formatQuoteBlock(quote)}${formatAttachmentBlock([pdf])}` }] },
    ];
    expect(historyOf(messages as never)).toEqual([
      { kind: 'user', text: '解释一下', quote },
      { kind: 'user', text: '对照这个', files: [pdf], quote },
    ]);
    expect(quote.text).toBe('生成式分子设计最大的问题不是能不能生成。');
  });

  it('引用最多带 AGENT_QUOTE_MAX 字，超出标 truncated；空的不成引用', () => {
    const long = makeQuote('字'.repeat(AGENT_QUOTE_MAX + 5), { kind: 'feed_item', title: 'x', short_id: 'abcd1234' })!;
    expect(Array.from(long.text)).toHaveLength(AGENT_QUOTE_MAX);
    expect(long.truncated).toBe(true);
    expect(formatQuoteBlock(long)).toContain('只带了前面一部分');
    expect(makeQuote('  \n ', { kind: 'feed_item', title: 'x', short_id: 'abcd1234' })).toBeNull();
  });
});
