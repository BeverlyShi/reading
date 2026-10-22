import { describe, expect, it } from 'vitest';

import { anchorOf, pageChangesOf } from '../tools/tools.js';

describe('pageChangesOf：从工具结果认出页面变化（给页面卡片用）', () => {
  it('edit_page 新建 / 修改 / 删除', () => {
    expect(pageChangesOf('edit_page', { action: 'create', kind: '概念' }, {
      action: 'create', page: '注意力机制', kind: '概念', path: 'topics/ai/注意力机制.md',
    })).toEqual([{ action: 'create', path: 'topics/ai/注意力机制.md', title: '注意力机制', kind: '概念' }]);

    expect(pageChangesOf('edit_page', { action: 'edit', title: '研究笔记', old_text: 'a', new_text: '## 三条路径\n内容' }, {
      action: 'edit', page: '研究笔记', kind: '总结', path: 'topics/bio/研究笔记.md',
    })).toEqual([{ action: 'edit', path: 'topics/bio/研究笔记.md', title: '研究笔记', kind: '总结', anchor: '三条路径' }]);

    expect(pageChangesOf('edit_page', { action: 'delete', title: 'x' }, {
      action: 'delete', page: 'x', kind: '实体', path: 'topics/x.md',
    })).toEqual([{ action: 'delete', path: 'topics/x.md', title: 'x', kind: '实体' }]);
  });

  it('写速递：结果只有日期和路径', () => {
    expect(pageChangesOf('edit_page', { action: 'create', kind: '速递' }, {
      date: '2026-10-17', path: 'digests/2026-10-17.md', overwritten: false,
    })).toEqual([{ action: 'create', path: 'digests/2026-10-17.md', title: '2026-10-17', kind: '速递' }]);
    expect(pageChangesOf('edit_page', { action: 'create', kind: '速递' }, {
      date: '2026-10-17', path: 'digests/2026-10-17.md', overwritten: true,
    })[0].action).toBe('edit');
  });

  it('manage_topics 新建一个 / 一次建几个（失败的不出卡）', () => {
    expect(pageChangesOf('manage_topics', { action: 'create' }, { action: 'create', topic: 'AI 生物医药', path: 'topics/AI 生物医药.md' }))
      .toEqual([{ action: 'create', path: 'topics/AI 生物医药.md', title: 'AI 生物医药', kind: '主题' }]);
    expect(pageChangesOf('manage_topics', { action: 'create' }, {
      action: 'create',
      results: [
        { topic: 'A', status: 'created', path: 'topics/A.md' },
        { topic: 'B', status: 'failed', reason: '重名' },
      ],
    })).toEqual([{ action: 'create', path: 'topics/A.md', title: 'A', kind: '主题' }]);
  });

  it('读工具、没有路径的结果不出卡', () => {
    expect(pageChangesOf('check_feeds', {}, { items: [] })).toEqual([]);
    expect(pageChangesOf('edit_page', { action: 'edit' }, { error: 'x' })).toEqual([]);
    expect(pageChangesOf('manage_topics', { action: 'move' }, { action: 'move', path: 'x' })).toEqual([]);
  });
});

describe('anchorOf：改动位置', () => {
  it('取新文字第一行、去掉 Markdown 记号和块 id', () => {
    expect(anchorOf({ new_text: '\n- **重点**：药物发现 ^ab12\n第二行' })).toBe('重点：药物发现');
  });
  it('整页重写、改模块没有定位', () => {
    expect(anchorOf({ new_text: 'x', rewrite: true })).toBeUndefined();
    expect(anchorOf({ module: 'm1', code: '<div/>' })).toBeUndefined();
    expect(anchorOf({ new_text: '' })).toBeUndefined();
  });
});
