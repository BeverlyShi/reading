import { describe, expect, it } from 'vitest';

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
});
