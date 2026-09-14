/**
 * excerpts.test — 摘录条目的 markdown 口径与追加落盘（阅读器摘录 · 批 2）
 *
 * 盯三件事：条目三种形态（无译文无位置 / 有译文 / 有位置）的字面量、追加不建第二页、
 * 追加的原文段带得住块 id（listCitableBlocks 列得出、编辑器往返不丢）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiIndex } from '@/services/wiki/wikiIndex';

const state = vi.hoisted(() => ({
  files: new Map<string, string>(),
  calls: [] as string[],
  seedWiki: vi.fn(),
  createFile: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  markUserEdit: vi.fn(),
}));

vi.mock('@/services/wiki/wikiService', () => ({
  seedWiki: state.seedWiki,
  createFile: state.createFile,
  readFile: state.readFile,
  writeFile: state.writeFile,
  listTree: vi.fn(async () => []),
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));

const { buildWikiIndex } = await import('@/services/wiki/wikiIndex');
const { listCitableBlocks } = await import('../blockIds');
const { roundtripMarkdown } = await import('../markdownRoundtrip');
const { appendExcerpt, formatExcerptEntry } = await import('../excerpts');

beforeEach(() => {
  vi.clearAllMocks();
  state.files = new Map();
  state.calls = [];
  state.seedWiki.mockImplementation(async () => {});
  state.createFile.mockImplementation(async (_root: string, rel: string, content: string) => {
    state.calls.push(`create:${rel}`);
    if (state.files.has(rel)) throw new Error('文件已存在');
    state.files.set(rel, content);
  });
  state.readFile.mockImplementation(async (_root: string, rel: string) => state.files.get(rel) ?? '');
  state.writeFile.mockImplementation(async (_root: string, rel: string, content: string) => {
    state.calls.push(`write:${rel}`);
    state.files.set(rel, content);
  });
  state.markUserEdit.mockImplementation(async () => {});
});

function indexOf(files: Record<string, string>): Promise<WikiIndex> {
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
}

describe('formatExcerptEntry', () => {
  it('只有原文：一段带块 id 的正文', () => {
    expect(formatExcerptEntry({ text: '注意力就是一切', bookId: 'b1' }, 'k3f9a2'))
      .toBe('注意力就是一切 ^k3f9a2');
  });

  it('有译文：原文之后跟一段「译：…」', () => {
    expect(formatExcerptEntry({ text: 'Attention is all you need', translation: '注意力就是你要的一切', bookId: 'b1' }, 'k3f9a2'))
      .toBe('Attention is all you need ^k3f9a2\n\n译：注意力就是你要的一切');
  });

  it('有位置：末一行是回原文的书链接，位置值 URL 编码', () => {
    expect(formatExcerptEntry({ text: '正文', bookId: 'b1', position: 'epubcfi(/6/14!/4/2)' }, 'k3f9a2'))
      .toBe('正文 ^k3f9a2\n\n[[book:b1?pos=epubcfi(%2F6%2F14!%2F4%2F2)|原文位置]]');
  });

  it('跨段选区压成一段，行尾像块 id 的尾巴摘掉', () => {
    expect(formatExcerptEntry({ text: '第一段\n\n  第二段 ^abc123', bookId: 'b1' }, 'k3f9a2'))
      .toBe('第一段 第二段 ^k3f9a2');
  });
});

describe('appendExcerpt', () => {
  const args = { bookId: 'b1', bookTitle: '深度学习', takenTitles: [] as string[] };

  it('资料还没有摘录页：现建一页，条目落在页头之后', async () => {
    const index = await indexOf({ 'sources/深度学习.md': '---\nbook_id: b1\n---\n\n' });
    const { rel, blockId } = await appendExcerpt('/wiki', index, { ...args, text: '第一条', position: 'para:12' });
    expect(rel).toBe('excerpts/深度学习.md');
    expect(state.calls).toEqual(['create:excerpts/深度学习.md', 'write:excerpts/深度学习.md']);
    const text = state.files.get(rel)!;
    expect(text).toContain('book_id: b1');
    expect(text.endsWith(`第一条 ^${blockId}\n\n[[book:b1?pos=para%3A12|原文位置]]\n`)).toBe(true);
  });

  it('已有摘录页：第二条追加在末尾，不再建页', async () => {
    const files = { 'excerpts/深度学习.md': '---\nbook_id: b1\n---\n\n已有的一条 ^aaa111\n' };
    state.files.set('excerpts/深度学习.md', files['excerpts/深度学习.md']);
    const index = await indexOf(files);
    const first = await appendExcerpt('/wiki', index, { ...args, text: '第二条' });
    const second = await appendExcerpt('/wiki', index, { ...args, text: '第三条', translation: '译文' });
    expect(first.rel).toBe('excerpts/深度学习.md');
    expect(second.rel).toBe('excerpts/深度学习.md');
    expect(state.calls.filter(call => call.startsWith('create:'))).toEqual([]);
    const text = state.files.get('excerpts/深度学习.md')!;
    expect(text).toContain(`已有的一条 ^aaa111\n\n第二条 ^${first.blockId}\n\n第三条 ^${second.blockId}\n\n译：译文\n`);
  });

  it('追加的原文段可被引用，经编辑器往返后原文与位置链接都不丢', async () => {
    const index = await indexOf({});
    const { rel, blockId } = await appendExcerpt('/wiki', index, {
      ...args, text: '可被引用的一段', translation: '译文', position: 'page:3',
    });
    const body = state.files.get(rel)!.split('---\n')[2];
    expect(listCitableBlocks(state.files.get(rel)!).map(block => [block.text, block.blockId]))
      .toEqual([['可被引用的一段', blockId], ['译：译文', null], ['[[book:b1?pos=page%3A3|原文位置]]', null]]);
    expect(roundtripMarkdown(body).trim()).toBe(body.trim());
  });
});
