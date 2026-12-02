/**
 * useWikiWatcher — 文件监听只在新布局下开、只处理新布局的批次；迁移写完标记那一刻跟着开起来。
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listen } from '@/platform';
import { __resetWikiLayoutV2Cache, setWikiLayoutV2Cached } from '@/services/wiki/wikiLayoutFlag';
import { statPaths, watchWikiRoot } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';
import { handleWikiChanges, useWikiWatcher } from '../useWikiWatcher';

// 书库 store 带着各格式解析器（pdf.js 在 jsdom 里起不来），这里只要它的 getState
const books = vi.hoisted(() => ({ state: { books: [] as unknown[], loaded: true, loadBooks: async () => {}, importBooks: async () => [] } }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => books.state } }));
vi.mock('@/platform', async orig => ({
  ...(await orig<typeof import('@/platform')>()),
  listen: vi.fn(async () => () => {}),
}));
vi.mock('@/services/wiki/wikiService', async orig => ({
  ...(await orig<typeof import('@/services/wiki/wikiService')>()),
  statPaths: vi.fn(async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: null, size: null, mtimeMs: null }))),
  listFiles: vi.fn(async () => []),
  watchWikiRoot: vi.fn(async () => true),
}));

beforeEach(() => {
  vi.clearAllMocks();
  __resetWikiLayoutV2Cache();
  useWikiStore.setState({ root: '/wiki', tree: [] });
  (window as unknown as { wenji?: unknown }).wenji = {};
});

afterEach(() => {
  delete (window as unknown as { wenji?: unknown }).wenji;
});

describe('handleWikiChanges', () => {
  it('老布局（没有迁移标记）：整批丢掉，不看盘', async () => {
    setWikiLayoutV2Cached('/wiki', false);
    await handleWikiChanges('/wiki', ['AI/a.pdf']);
    expect(statPaths).not.toHaveBeenCalled();
  });

  it('根已经换了：丢掉迟到的批次', async () => {
    setWikiLayoutV2Cached('/old', true);
    await handleWikiChanges('/old', ['AI/a.pdf']);
    expect(statPaths).not.toHaveBeenCalled();
  });

  it('新布局：看盘处理', async () => {
    setWikiLayoutV2Cached('/wiki', true);
    await handleWikiChanges('/wiki', ['AI/a.pdf']);
    expect(statPaths).toHaveBeenCalledWith('/wiki', ['AI/a.pdf']);
  });
});

describe('useWikiWatcher', () => {
  it('老布局不开监听；迁移写完标记后开起来，卸载时停', async () => {
    const { unmount } = renderHook(() => useWikiWatcher());
    expect(watchWikiRoot).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();

    act(() => { setWikiLayoutV2Cached('/wiki', true); });
    expect(watchWikiRoot).toHaveBeenCalledWith('/wiki');
    expect(listen).toHaveBeenCalledWith('wiki:changed', expect.any(Function));

    unmount();
    expect(watchWikiRoot).toHaveBeenLastCalledWith(null);
  });
});
