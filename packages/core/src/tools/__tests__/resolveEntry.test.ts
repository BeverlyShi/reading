/**
 * resolveEntry：路径 → 短 ID → 标题模糊匹配，三步依次认。
 *
 * 覆盖：文件夹（主题、子文件夹、「待整理」及其英文别名）、页面 rel 可省 .md、资料 relPath、替身 rel、
 * 主题文件指回主题文件夹、盘上有库里没有的文件、短 ID、标题模糊匹配（只在 fuzzy 指定的几类里找）、
 * 重名候选每行带路径并让模型填回 param、列不了目录时按库里的数据认文件夹。
 */

import { describe, it, expect } from 'vitest';

import { resolveEntry, normalizePath, type EntrySources } from '../resolveEntry.js';
import { McpToolError } from '../types.js';
import { listPathEntries, pathAliases, pathBooks, pathPages } from './pathFixture.js';

const sources: EntrySources = {
  books: pathBooks,
  pages: pathPages,
  aliases: pathAliases,
  topics: ['大模型评测', 'Transformer'],
  listDir: dir => listPathEntries(dir, false),
};
const opts = { lang: 'zh' as const, param: 'path' };

describe('normalizePath', () => {
  it('反斜杠、首尾斜杠与 ./ 去掉；第一段是「待整理」的别名就换成真名', () => {
    expect(normalizePath(' /大模型评测\\论文/ ')).toBe('大模型评测/论文');
    expect(normalizePath('./大模型评测')).toBe('大模型评测');
    expect(normalizePath('To sort/待整理的那篇.md')).toBe('待整理/待整理的那篇.md');
    expect(normalizePath('未归类')).toBe('待整理');
  });
});

describe('resolveEntry · 按路径', () => {
  it('主题、子文件夹与「待整理」都是文件夹', async () => {
    expect(await resolveEntry('大模型评测', sources, opts)).toEqual({ entry: 'folder', rel: '大模型评测' });
    expect(await resolveEntry('大模型评测/论文/', sources, opts)).toEqual({ entry: 'folder', rel: '大模型评测/论文' });
    expect(await resolveEntry('待整理', sources, opts)).toEqual({ entry: 'folder', rel: '待整理' });
    expect(await resolveEntry('To sort', sources, opts)).toEqual({ entry: 'folder', rel: '待整理' });
  });

  it('主题文件代表主题本身：指到 主题.md 就是指到主题文件夹', async () => {
    expect(await resolveEntry('大模型评测/主题.md', sources, opts)).toEqual({ entry: 'folder', rel: '大模型评测' });
  });

  it('页面 rel 可省 .md；资料按 relPath；替身按它自己的 rel，带上指向的书', async () => {
    const page = await resolveEntry('大模型评测/评测方法对比', sources, opts);
    expect(page).toMatchObject({ entry: 'page', rel: '大模型评测/评测方法对比.md' });
    expect(page.page?.title).toBe('评测方法对比');

    expect(await resolveEntry('大模型评测/论文/Attention.pdf', sources, opts))
      .toMatchObject({ entry: 'book', rel: '大模型评测/论文/Attention.pdf', bookId: 'bk0001aaaa' });
    // 照片集的资料就是一个文件夹：按资料认，不按文件夹
    expect(await resolveEntry('大模型评测/相册', sources, opts)).toMatchObject({ entry: 'book', bookId: 'bk0006ffff' });

    const alias = await resolveEntry('大模型评测/旅行照片 引用', sources, opts);
    expect(alias).toMatchObject({ entry: 'alias', rel: '大模型评测/旅行照片 引用.md', bookId: 'bk0004dddd' });
    expect(alias.book?.title).toBe('旅行照片');
  });

  it('盘上有、库里没有的文件：entry=file；.md 没进索引的当页面', async () => {
    expect(await resolveEntry('大模型评测/报告.docx', sources, opts)).toEqual({ entry: 'file', rel: '大模型评测/报告.docx' });
    const loose = { ...sources, pages: [] };
    expect(await resolveEntry('大模型评测/论文/读后感', loose, opts)).toEqual({ entry: 'page', rel: '大模型评测/论文/读后感.md' });
  });

  it('列不了目录时：库里有东西落在它下面、或它是主题名，就当文件夹', async () => {
    const noDir: EntrySources = { ...sources, listDir: undefined };
    expect(await resolveEntry('大模型评测/图', noDir, opts)).toEqual({ entry: 'folder', rel: '大模型评测/图' });
    expect(await resolveEntry('Transformer', noDir, opts)).toEqual({ entry: 'folder', rel: 'Transformer' });
  });
});

describe('resolveEntry · 短 ID 与标题', () => {
  it('b_ 开头按短 ID 认', async () => {
    expect(await resolveEntry('b_bk0002', sources, opts)).toMatchObject({ entry: 'book', bookId: 'bk0002bbbb', rel: '大模型评测/评测方法综述.md' });
  });

  it('标题模糊匹配：只在 fuzzy 指定的几类里找', async () => {
    expect(await resolveEntry('评测方法综述', sources, opts)).toMatchObject({ entry: 'book', bookId: 'bk0002bbbb' });
    expect(await resolveEntry('大模型', sources, { ...opts, fuzzy: ['folder'] })).toEqual({ entry: 'folder', rel: '大模型评测' });
    await expect(resolveEntry('评测方法综述', sources, { ...opts, fuzzy: ['folder'] })).rejects.toThrow(McpToolError);
  });

  it('像路径的找不到：按最后一段去扩展名再找', async () => {
    expect(await resolveEntry('大模型评测/评测方法综述.html', sources, opts)).toMatchObject({ entry: 'book', bookId: 'bk0002bbbb' });
  });

  it('同名同类型：候选每行带路径，让模型把路径填回 param', async () => {
    const failure = await resolveEntry('Attention Is All You Need', sources, opts).catch(e => e as McpToolError);
    expect(failure).toBeInstanceOf(McpToolError);
    const message = (failure as McpToolError).message;
    expect(message).toContain('路径 大模型评测/论文/Attention.pdf');
    expect(message).toContain('路径 Transformer/Attention.pdf');
    expect(message).toContain('原样填回 path');
    // 选中的那条路径填回来就唯一了
    expect(await resolveEntry('Transformer/Attention.pdf', sources, opts)).toMatchObject({ entry: 'book', bookId: 'bk0007gggg' });
  });
});
