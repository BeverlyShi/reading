/**
 * useWikiDocument.test.ts — 一页 wiki 文档的读-改-存-审（主栏与预览栏共用）
 *
 * 非主题 Markdown 的页头与文末空白必须逐字节原样拼回；主题迁移为原生文档后，
 * 页头保留原字节，资料关联更新不能改变正文节点。
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { splitEditable, useWikiDocument } from '@/components/wiki/useWikiDocument';

const readFile = vi.fn(async () => '');
const applyDraft = vi.fn();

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
  useWikiIndex: () => ({ index: { byRel: new Map() }, updatePageSoon: () => {}, applyDraft: (...args: unknown[]) => applyDraft(...args) }), useWikiIndexStore: (select: (s: never) => unknown) => select(({ index: { byRel: new Map() }, updatePageSoon: () => {}, applyDraft: (...args: unknown[]) => applyDraft(...args) }) as never),
}));
// 审查另有自己的测试，这里只要它别真去读库
vi.mock('@/components/wiki/usePageReview', () => ({
  usePageReview: () => ({
    state: null,
    changes: [],
    busy: false,
    accept: () => {},
    revert: () => {},
    acceptAll: () => {},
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
  it('主题读完磁盘：正文迁移为原生节点，页头保持原字节', async () => {
    readFile.mockResolvedValueOnce(FILE);
    const { result } = renderHook(() => useWikiDocument('questions/甲.md'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.content).toBe(FILE);
    expect(result.current.draft).toBe('');
    const native = JSON.parse(result.current.fullText);
    expect(native).toMatchObject({
      format: 'reading-topic', version: 1, head: '---\ntitle: 甲\n---\n',
      doc: { type: 'doc', content: expect.arrayContaining([
        expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '正文第一段' }] }),
        expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '正文第二段' }] }),
      ]) },
    });
    expect(result.current.document).toEqual(native.doc);
  });

  it('非主题仍使用 Markdown draft，正文编辑保留页头与文末空白', async () => {
    readFile.mockResolvedValueOnce(FILE);
    const { result } = renderHook(() => useWikiDocument('concepts/甲.md'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.document).toBeUndefined();
    expect(result.current.draft).toBe('\n正文第一段\n\n正文第二段');
    expect(result.current.fullText).toBe(FILE);
    const { head, tail } = splitEditable(result.current.content);
    expect(head + result.current.draft + tail).toBe(FILE);
    act(() => { result.current.setDraft('用户修改的正文'); });
    expect(result.current.fullText).toBe('---\ntitle: 甲\n---\n用户修改的正文\n\n\n');
  });

  it('正文里新写了链接：不等落盘，约 100ms 后把全文交给索引；补全菜单开着时不交', async () => {
    vi.useFakeTimers();
    try {
      readFile.mockResolvedValueOnce(FILE);
      const { result } = renderHook(() => useWikiDocument('concepts/甲.md'));
      await act(async () => { await Promise.resolve(); });
      expect(result.current.loading).toBe(false);
      act(() => { result.current.setSuggesting(true); });
      applyDraft.mockClear();
      act(() => { result.current.setDraft('写到一半 [['); });
      act(() => { vi.advanceTimersByTime(300); });
      expect(applyDraft).not.toHaveBeenCalled();
      act(() => { result.current.setDraft('引用 [[乙]]'); result.current.setSuggesting(false); });
      act(() => { vi.advanceTimersByTime(99); });
      expect(applyDraft).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(1); });
      expect(applyDraft).toHaveBeenCalledTimes(1);
      expect(applyDraft).toHaveBeenCalledWith('concepts/甲.md', '---\ntitle: 甲\n---\n引用 [[乙]]\n\n\n');
    } finally {
      vi.useRealTimers();
    }
  });

  it('读不到文件就报错，不挂编辑器那一套', async () => {
    readFile.mockRejectedValueOnce(new Error('文件不存在'));
    const { result } = renderHook(() => useWikiDocument('questions/乙.md'));
    await act(async () => { await Promise.resolve(); });

    expect(result.current.error).toBe('文件不存在');
    expect(result.current.unsaved).toBe(false);
  });

  it('主题关联只改页头草稿，原生正文保持不变并进入待保存态', async () => {
    readFile.mockResolvedValueOnce(FILE);
    const { result } = renderHook(() => useWikiDocument('questions/甲.md'));
    await act(async () => { await Promise.resolve(); });
    const document = result.current.document;
    act(() => { result.current.setBookIds(['b1', 'b1', 'b2']); });
    const native = JSON.parse(result.current.fullText);
    expect(result.current.document).toBe(document);
    expect(native.doc).toEqual(document);
    expect(native.head).toBe('---\nbook_ids:\n  - b1\n  - b2\ntitle: 甲\n---\n');
    expect(result.current.content).toBe(FILE);
    expect(result.current.unsaved).toBe(true);
  });

  it('CRLF 主题迁移后修改 book_ids 保留页头换行与完整正文', async () => {
    const crlf = '---\r\nstatus: 未解答\r\n---\r\n\r\n第一段\r\n\r\n第二段\r\n\r\n';
    readFile.mockResolvedValueOnce(crlf);
    const { result } = renderHook(() => useWikiDocument('questions/丙.md'));
    await act(async () => { await Promise.resolve(); });
    const document = result.current.document;
    expect(JSON.parse(result.current.fullText).head).toBe('---\r\nstatus: 未解答\r\n---\r\n');
    act(() => { result.current.setBookIds(['b1']); });
    const native = JSON.parse(result.current.fullText);
    expect(result.current.document).toBe(document);
    expect(native.doc).toEqual(document);
    expect(native.doc.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '第一段' }] }),
      expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '第二段' }] }),
    ]));
    expect(native.head).toBe('---\r\nbook_ids:\r\n  - b1\r\nstatus: 未解答\r\n---\r\n');
  });

  it('首次读取未完成时暂存主题关联，读取完成后合并到页头', async () => {
    let resolveRead!: (text: string) => void;
    readFile.mockReturnValueOnce(new Promise<string>(resolve => { resolveRead = resolve; }));
    const { result } = renderHook(() => useWikiDocument('questions/丁.md'));
    act(() => { result.current.setBookIds(['b1']); });

    await act(async () => { resolveRead(FILE); await Promise.resolve(); });

    expect(result.current.loading).toBe(false);
    const native = JSON.parse(result.current.fullText);
    expect(native.head).toBe('---\nbook_ids:\n  - b1\ntitle: 甲\n---\n');
    expect(native.doc).toEqual(result.current.document);
    expect(native.doc.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '正文第一段' }] }),
      expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '正文第二段' }] }),
    ]));
  });
});
