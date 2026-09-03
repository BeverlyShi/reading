/**
 * useWikiDocument.test.ts — 一页 wiki 文档的读-改-存-审（主栏与预览栏共用）
 *
 * 这只钩子最容易静默毁数据的一处是切分：编辑器只碰正文那段，页头（frontmatter）与文末空白
 * 必须逐字节原样拼回。所以这里钉两件事：读完之后 draft 就是剥干净的正文，
 * 以及 head + draft + tail 拼回来与磁盘原文一个字节不差。
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { splitEditable, useWikiDocument } from '@/components/wiki/useWikiDocument';

const readFile = vi.fn(async () => '');

vi.mock('@/services/wiki/wikiService', () => ({
  readFile: (...args: unknown[]) => readFile(...(args as [])),
  writeFile: async () => {},
  commitWiki: async () => {},
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: async () => {} }));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (s: { root: string }) => unknown) => select({ root: '/wiki' }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: { byRel: new Map() }, updatePageSoon: () => {} }),
}));
// 审查另有自己的测试，这里只要它别真去读库
vi.mock('@/components/wiki/usePageReview', () => ({
  usePageReview: () => ({
    state: null,
    changes: [],
    busy: false,
    accept: () => {},
    revert: () => {},
    markSeen: () => {},
    noteUserSave: () => {},
  }),
}));

const FILE = '---\ntitle: 甲\n---\n\n正文第一段\n\n正文第二段\n\n\n';

describe('splitEditable', () => {
  it('页头与文末空白都不算正文，拼回来一个字节不差', () => {
    const { head, body, tail } = splitEditable(FILE);
    // 页头后面那个空行归 body（splitFrontmatter 只吃到闭合栅栏那一行），照样原样拼回
    expect(head).toBe('---\ntitle: 甲\n---\n');
    expect(body).toBe('\n正文第一段\n\n正文第二段');
    expect(tail).toBe('\n\n\n');
    expect(head + body + tail).toBe(FILE);
  });

  it('没有页头时整份都是正文', () => {
    const text = '只有正文\n';
    const { head, body, tail } = splitEditable(text);
    expect(head).toBe('');
    expect(body).toBe('只有正文');
    expect(tail).toBe('\n');
  });

  it('全是空白的文件不会把空白算进正文', () => {
    const { body, head, tail } = splitEditable('\n\n');
    expect(body).toBe('');
    expect(head + tail).toBe('\n\n');
  });
});

describe('useWikiDocument', () => {
  it('读完磁盘：draft 是剥掉页头的正文，拼回去等于原文', async () => {
    readFile.mockResolvedValueOnce(FILE);
    const { result } = renderHook(() => useWikiDocument('questions/甲.md'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.content).toBe(FILE);
    expect(result.current.draft).toBe('\n正文第一段\n\n正文第二段');

    const { head, tail } = splitEditable(result.current.content);
    expect(head + result.current.draft + tail).toBe(FILE);
  });

  it('读不到文件就报错，不挂编辑器那一套', async () => {
    readFile.mockRejectedValueOnce(new Error('文件不存在'));
    const { result } = renderHook(() => useWikiDocument('questions/乙.md'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.error).toBe('文件不存在');
    expect(result.current.unsaved).toBe(false);
  });
});
