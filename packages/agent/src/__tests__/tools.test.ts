import { describe, expect, it } from 'vitest';

import type { DispatchPorts } from '@reading/mcp/dispatch';
import { agentToolDefs } from '@reading/core/tools';

import { anchorOf, pageChangesOf, toPiContent, toPiTool } from '../tools/tools.js';

describe('pageChangesOf：import_file 新建的主题和存成页面的速递出卡片', () => {
  it('created_topic 出主题卡片，created_page 的行出速递卡片，导入的资料不出', () => {
    const result = {
      action: 'import',
      to: '信息速递',
      created_topic: true,
      results: [
        { input: '速递 2026-11-09', status: '已导入', title: '2026-11-09 速递', path: '信息速递/2026-11-09 速递.md', created_page: true },
        { input: 'https://a.test/1', status: '已导入', title: '一篇文章', path: '信息速递/一篇文章.md' },
      ],
    };
    expect(pageChangesOf('import_file', {}, result)).toEqual([
      { action: 'create', path: '信息速递/主题.md', title: '信息速递', kind: '主题' },
      { action: 'create', path: '信息速递/2026-11-09 速递.md', title: '2026-11-09 速递', kind: '速递' },
    ]);
  });

  it('导进已有主题的子文件夹、没有新页面：不出卡片', () => {
    expect(pageChangesOf('import_file', {}, { to: '学习/论文', results: [{ status: '已导入', path: '学习/论文/a.md' }] })).toEqual([]);
  });
});

describe('pageChangesOf：write / edit 写 wiki 页面时出卡片', () => {
  it('write 新文件 = 新建，已有 = 修改；速递的 kind 是「速递」', () => {
    expect(pageChangesOf('write', { path: 'x' }, { path: '大模型评测/评测方法.md', created: true }))
      .toEqual([{ action: 'create', path: '大模型评测/评测方法.md', title: '评测方法' }]);
    expect(pageChangesOf('write', { path: 'x' }, { path: '大模型评测/评测方法.md', created: false })[0].action).toBe('edit');
    expect(pageChangesOf('write', {}, { path: 'digests/2026-10-17.md', created: true }))
      .toEqual([{ action: 'create', path: 'digests/2026-10-17.md', title: '2026-10-17', kind: '速递' }]);
  });

  it('edit：定位取第一处新文字的第一行', () => {
    expect(pageChangesOf('edit', { path: 'a', edits: [{ oldText: 'a', newText: '## 三条路径\n内容' }] }, { path: '主题/研究笔记.md', created: false }))
      .toEqual([{ action: 'edit', path: '主题/研究笔记.md', title: '研究笔记', anchor: '三条路径' }]);
  });

  it('隐藏目录、非 .md、别的工具不出卡', () => {
    expect(pageChangesOf('write', {}, { path: '.reading/components/timeline.md', created: true })).toEqual([]);
    expect(pageChangesOf('write', {}, { path: '主题/a.pdf', created: true })).toEqual([]);
    expect(pageChangesOf('write', {}, { path: '', created: true })).toEqual([]);
    expect(pageChangesOf('bash', { command: 'rm a.md' }, {})).toEqual([]);
    expect(pageChangesOf('check_feeds', {}, { items: [] })).toEqual([]);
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
    const def = agentToolDefs('zh').find(item => item.name === 'check_maps')!;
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
