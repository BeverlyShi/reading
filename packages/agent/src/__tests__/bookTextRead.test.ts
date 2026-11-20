/**
 * read 碰到 wiki 里的 PDF / EPUB / 音视频时改读文字版（.reading/texts/<id>.md）：
 * 已有的直接读、没有的当场生成再读、offset / limit 照常生效；生成不了的几种说法；别的文件照旧。
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import type { McpBook } from '@reading/core/tools';
import { bookTextPath, writeBookText } from '@reading/core/wiki';
import { afterAll, describe, expect, it } from 'vitest';

import { createBookTextReader, type BookTextReadDeps } from '../tools/bookTextRead.js';
import { createFsTools } from '../tools/fsTools.js';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'wenji-booktext-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));

mkdirSync(join(root, '论文'), { recursive: true });
mkdirSync(join(root, '播客'), { recursive: true });
for (const rel of ['论文/有字.pdf', '论文/现生成.pdf', '论文/扫描.pdf', '论文/小说.epub', '论文/野生.pdf', '播客/第1期.mp3']) {
  writeFileSync(join(root, rel), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]));
}
writeFileSync(join(root, '论文/笔记.md'), '普通页面');
writeFileSync(join(root, '播客/第1期.md'), '转写稿快照');

const books: McpBook[] = [
  { id: 'b-text', title: '有字', format: 'pdf', relPath: '论文/有字.pdf' },
  { id: 'b-gen', title: '现生成', format: 'pdf', relPath: '论文/现生成.pdf' },
  { id: 'b-scan', title: '扫描', format: 'pdf', relPath: '论文/扫描.pdf' },
  { id: 'b-epub', title: '小说', format: 'epub', relPath: '论文/小说.epub' },
  { id: 'b-pod', title: '第1期', format: 'transcript', relPath: '播客/第1期.md' },
];

const deps: BookTextReadDeps = {
  listBooks: async () => books,
  getBookRawText: async () => '',
  listBookPages: async id => {
    if (id === 'b-gen') return [{ page: 1, text: '第一页', hasText: true }, { page: 2, text: '', hasText: false }];
    if (id === 'b-scan') return [{ page: 1, text: '', hasText: false }];
    return [];
  },
  listBookChapters: async () => [],
  listTranscriptSegments: async () => [],
};

const lines = Array.from({ length: 10 }, (_, i) => `第 ${i + 1} 行`).join('\n');
await writeBookText(root, 'b-text', lines);

const tools = createFsTools(
  { createReadToolDefinition, createLsToolDefinition, createFindToolDefinition, createGrepToolDefinition },
  { cwd: root, readRoots: [root], withGrep: false, bookTexts: createBookTextReader({ wikiRoot: root, deps, lang: 'zh' }) },
);
const read = tools.find(tool => tool.name === 'read') as ToolDefinition;

async function readText(params: Record<string, unknown>): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await read.execute('call', params as any, undefined, undefined, undefined as any);
  return result.content.map(block => (block.type === 'text' ? block.text : '')).join('');
}

describe('read 改读文字版', () => {
  it('已有文字版：读它，开头一行说明文件在哪、可以 grep', async () => {
    const text = await readText({ path: '论文/有字.pdf' });
    expect(text.startsWith('这是《有字》的文字版，文件在 .reading/texts/b-text.md，要搜内容可以 grep 这个文件。\n\n')).toBe(true);
    expect(text).toContain('第 1 行');
    expect(text).toContain('第 10 行');
  });

  it('offset / limit 对文字版照常生效；绝对路径也认', async () => {
    const text = await readText({ path: join(root, '论文/有字.pdf'), offset: 3, limit: 2 });
    expect(text).toContain('第 3 行\n第 4 行');
    expect(text).not.toContain('第 2 行');
    expect(text).not.toContain('第 5 行\n');
    expect(text).toContain('Use offset=5 to continue');
  });

  it('还没有文字版：当场生成、写盘再读', async () => {
    expect(existsSync(bookTextPath(root, 'b-gen'))).toBe(false);
    const text = await readText({ path: '论文/现生成.pdf' });
    expect(text).toContain('.reading/texts/b-gen.md');
    expect(text).toContain('[第 1 页]\n第一页');
    expect(text).toContain('[第 2 页]\n（这一页没有文字层）');
    expect(readFileSync(bookTextPath(root, 'b-gen'), 'utf8')).toContain('路径: 论文/现生成.pdf');
  });

  it('生成不了的几种说法：扫描版、EPUB 等 app 解析、音视频还没转写、没登记的文件', async () => {
    expect(await readText({ path: '论文/扫描.pdf' })).toContain('这是扫描版 PDF');
    expect(existsSync(bookTextPath(root, 'b-scan'))).toBe(false);
    expect(await readText({ path: '论文/小说.epub' })).toContain('EPUB 要由 app 解析');
    expect(await readText({ path: '播客/第1期.mp3' })).toContain('还没转写');
    expect(await readText({ path: '论文/野生.pdf' })).toContain('不是库里登记过的资料');
  });

  it('普通页面照旧读原文件（转写稿快照 .md 也是）', async () => {
    expect(await readText({ path: '论文/笔记.md' })).toBe('普通页面');
    expect(await readText({ path: '播客/第1期.md' })).toBe('转写稿快照');
  });

  it('没给 bookTexts 就是 Pi 原来的 read', async () => {
    const plain = createFsTools(
      { createReadToolDefinition, createLsToolDefinition, createFindToolDefinition, createGrepToolDefinition },
      { cwd: root, readRoots: [root], withGrep: false },
    ).find(tool => tool.name === 'read') as ToolDefinition;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await plain.execute('call', { path: '论文/有字.pdf' } as any, undefined, undefined, undefined as any);
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('');
    expect(text).not.toContain('文字版');
  });
});
