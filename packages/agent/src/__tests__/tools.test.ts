import { describe, expect, it } from 'vitest';

import type { DispatchPorts } from '@reading/mcp/dispatch';
import { toolDefs } from '@reading/core/tools';

import { anchorOf, pageChangesOf, toPiContent, toPiTool } from '../tools/tools.js';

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

  it('manage_files 删掉的页面出删除卡；资料、失败行不出', () => {
    expect(pageChangesOf('manage_files', { action: 'delete' }, {
      action: 'delete',
      results: [
        { input: 'a', status: '已删除', type: '页面', path: '大模型评测/评测方法对比.md' },
        { input: 'b', status: '已删除', type: '资料', path: '大模型评测/a.pdf' },
        { input: 'c', status: '失败', type: '页面', path: '大模型评测/x.md' },
      ],
    })).toEqual([{ action: 'delete', path: '大模型评测/评测方法对比.md', title: '评测方法对比' }]);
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

describe('toPiContent：工具结果带图片', () => {
  const withImage = { card: { name: '架构图' }, note: 'n', images: [{ mime: 'image/jpeg', data: 'AAA' }] };

  it('收图片的模型：文字（去掉 images）+ ImageContent', () => {
    const out = toPiContent(withImage, ['text', 'image'], 'zh');
    expect(out.content).toEqual([
      { type: 'text', text: '{"card":{"name":"架构图"},"note":"n"}' },
      { type: 'image', data: 'AAA', mimeType: 'image/jpeg' },
    ]);
    expect(out.result).toEqual({ card: { name: '架构图' }, note: 'n' });
  });

  it('不收图片的模型（V4 Pro）：丢掉图片，补一句换 V4.1 Flash', () => {
    const zh = toPiContent(withImage, ['text'], 'zh');
    expect(zh.content.map(block => block.type)).toEqual(['text', 'text']);
    expect((zh.content[1] as { text: string }).text).toMatch(/当前模型看不了图片[\s\S]*V4\.1 Flash/);
    const en = toPiContent(withImage, ['text'], 'en');
    expect((en.content[1] as { text: string }).text).toMatch(/Switch to V4\.1 Flash/);
  });

  it('不知道当前模型时照常带图；没有图片时只有一段文字，字符串结果原样', () => {
    expect(toPiContent(withImage, undefined, 'zh').content).toHaveLength(2);
    expect(toPiContent({ a: 1 }, ['text'], 'zh').content).toEqual([{ type: 'text', text: '{"a":1}' }]);
    expect(toPiContent('plain', ['text'], 'zh').content).toEqual([{ type: 'text', text: 'plain' }]);
  });

  it('toPiTool 按 ctx.model 的 input 决定带不带图，details 里不留 base64', async () => {
    const def = toolDefs('zh', { layout: 'mcp' }).find(item => item.name === 'browse_topics')!;
    const ports = {} as DispatchPorts;
    const tool = toPiTool(def, ports, async () => withImage, 'zh');
    const run = (input: string[]) =>
      (tool.execute as (...args: unknown[]) => Promise<{ content: Array<{ type: string }>; details: { result: unknown } }>)(
        'id', { action: 'read', path: 'x.png' }, undefined, undefined, { model: { input } },
      );
    const flash = await run(['text', 'image']);
    expect(flash.content.map(block => block.type)).toEqual(['text', 'image']);
    expect(flash.details.result).toEqual({ card: { name: '架构图' }, note: 'n' });
    const pro = await run(['text']);
    expect(pro.content.map(block => block.type)).toEqual(['text', 'text']);
  });
});
