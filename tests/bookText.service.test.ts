// @vitest-environment node
/**
 * 文字版（.reading/texts/）在 app 侧的几处接线：
 *   refreshBookText：有 wiki 根才调主进程，EPUB 带上章节；只认 PDF / EPUB / 转写稿；出错只记日志
 *   removeBookText：删资料时顺手删，删不掉不报错
 *   runBookTextBackfill：跳过已有的、跑完记标记、补过的根不再扫、中途取消不记标记下次接着补
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/services/env', () => ({ isDesktop: () => true }));

const invoke = vi.fn();
vi.mock('@/platform', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

vi.mock('../src/services/api/inProcessDb', () => ({
  inProcessDb: async () => ({ execute: vi.fn(), select: vi.fn().mockResolvedValue([]) }),
}));

const epubDeepParse = vi.fn();
vi.mock('../src/services/parsers/epub', () => ({
  EpubParser: class { deepParse(...args: unknown[]) { return epubDeepParse(...args); } },
}));

import { useWikiStore } from '../src/stores/wikiStore';
import {
  refreshBookText,
  removeBookText,
  runBookTextBackfill,
  type BookTextBackfillPorts,
  type BookTextTarget,
} from '../src/services/bookTextService';

const pdf = (id: string): BookTextTarget => ({ id, format: 'pdf', filePath: `/w/${id}.pdf`, relPath: `a/${id}.pdf` });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  useWikiStore.setState({ root: '/w' });
});

describe('refreshBookText / removeBookText', () => {
  it('PDF 直接交给主进程；写成了返回 true', async () => {
    invoke.mockResolvedValue({ status: 'written' });
    expect(await refreshBookText(pdf('p1'))).toBe(true);
    expect(invoke).toHaveBeenCalledWith('book_text_refresh', { root: '/w', bookId: 'p1' });
  });

  it('EPUB 先从文件解析章节再带过去；已经有章节就不再解析', async () => {
    invoke.mockResolvedValue({ status: 'written' });
    epubDeepParse.mockResolvedValue({ totalChars: 1, chapters: [{ title: '一', text: '甲' }] });
    const epub: BookTextTarget = { id: 'e1', format: 'epub', filePath: '/w/a/e1.epub', relPath: 'a/e1.epub' };
    await refreshBookText(epub);
    expect(epubDeepParse).toHaveBeenCalledWith({ type: 'path', path: '/w/a/e1.epub' });
    expect(invoke).toHaveBeenCalledWith('book_text_refresh', { root: '/w', bookId: 'e1', chapters: [{ title: '一', text: '甲' }] });

    epubDeepParse.mockClear();
    await refreshBookText(epub, { chapters: [{ title: '二', text: '乙' }] });
    expect(epubDeepParse).not.toHaveBeenCalled();
  });

  it('网页这类格式、没有 wiki 根都不调；主进程出错只记日志', async () => {
    expect(await refreshBookText({ id: 'a1', format: 'article', filePath: 'https://x', relPath: 'a/x.md' })).toBe(false);
    useWikiStore.setState({ root: null });
    expect(await refreshBookText(pdf('p1'))).toBe(false);
    expect(invoke).not.toHaveBeenCalled();

    useWikiStore.setState({ root: '/w' });
    invoke.mockRejectedValue(new Error('disk full'));
    expect(await refreshBookText(pdf('p1'))).toBe(false);
    await expect(removeBookText('p1')).resolves.toBeUndefined();
    expect(invoke).toHaveBeenLastCalledWith('book_text_remove', { root: '/w', bookId: 'p1' });
  });
});

describe('runBookTextBackfill', () => {
  function ports(overrides: Partial<BookTextBackfillPorts> = {}) {
    const done = new Set<string>();
    const p: BookTextBackfillPorts & { done: Set<string> } = {
      done,
      isDone: async root => done.has(root),
      markDone: async root => { done.add(root); },
      listCandidates: async () => [pdf('a'), pdf('b'), pdf('c')],
      listExisting: async () => ['b'],
      refresh: vi.fn(async () => true),
      pause: async () => {},
      ...overrides,
    };
    return p;
  }

  it('已有文字版的跳过，其余一份一份补，跑完记标记；补过的根再跑什么都不做', async () => {
    const p = ports();
    const first = await runBookTextBackfill('/w', p);
    expect(first).toEqual({ written: ['a', 'c'], completed: true });
    expect((p.refresh as ReturnType<typeof vi.fn>).mock.calls.map(([book]) => (book as BookTextTarget).id)).toEqual(['a', 'c']);
    expect(p.done.has('/w')).toBe(true);

    (p.refresh as ReturnType<typeof vi.fn>).mockClear();
    expect(await runBookTextBackfill('/w', p)).toEqual({ written: [], completed: false });
    expect(p.refresh).not.toHaveBeenCalled();
  });

  it('单份生成不了（扫描版）不拦整轮', async () => {
    const p = ports({ refresh: vi.fn(async (book: BookTextTarget) => book.id !== 'a') });
    expect(await runBookTextBackfill('/w', p)).toEqual({ written: ['c'], completed: true });
  });

  it('中途取消不记标记；下次接着补，已生成的跳过', async () => {
    const written = new Set<string>(['b']);
    let cancelled = false;
    const p = ports({
      listExisting: async () => [...written],
      refresh: vi.fn(async (book: BookTextTarget) => {
        written.add(book.id);
        cancelled = true; // 补完第一份就关窗
        return true;
      }),
    });
    expect(await runBookTextBackfill('/w', p, () => cancelled)).toEqual({ written: ['a'], completed: false });
    expect(p.done.has('/w')).toBe(false);

    cancelled = false;
    (p.refresh as ReturnType<typeof vi.fn>).mockClear();
    const next = await runBookTextBackfill('/w', { ...p, refresh: vi.fn(async (book: BookTextTarget) => { written.add(book.id); return true; }) });
    expect(next).toEqual({ written: ['c'], completed: true });
    expect(p.done.has('/w')).toBe(true);
  });

  it('没有 wiki 根不跑', async () => {
    const p = ports();
    expect(await runBookTextBackfill(null, p)).toEqual({ written: [], completed: false });
    expect(p.refresh).not.toHaveBeenCalled();
  });
});
