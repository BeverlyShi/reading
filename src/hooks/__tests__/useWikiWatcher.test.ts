/**
 * useWikiWatcher — 服务推来的 wikiFs 路径：只处理新布局的批次；收到那一拍记下「改动之前」的索引；
 * app 自己写的（主进程自写登记）去掉；resync 并上 app 记得的一级文件夹。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@/platform';
import { __resetWikiLayoutV2Cache, setWikiLayoutV2Cached } from '@/services/wiki/wikiLayoutFlag';
import { statPaths } from '@/services/wiki/wikiService';
import { emptyWikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { handleWikiChanges, receiveWikiPaths } from '../useWikiWatcher';

// 书库 store 带着各格式解析器（pdf.js 在 jsdom 里起不来），这里只要它的 getState
const books = vi.hoisted(() => ({ state: { books: [] as unknown[], loaded: true, loadBooks: async () => {}, importBooks: async () => [] } }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => books.state } }));
vi.mock('@/platform', async orig => ({
  ...(await orig<typeof import('@/platform')>()),
  invoke: vi.fn(async (_cmd: string, args: { paths: string[] }) => args.paths.filter(p => !p.startsWith('self/'))),
}));
vi.mock('@/services/wiki/wikiService', async orig => ({
  ...(await orig<typeof import('@/services/wiki/wikiService')>()),
  statPaths: vi.fn(async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: null, size: null, mtimeMs: null }))),
  listFiles: vi.fn(async () => []),
}));

const settle = () => new Promise(r => setTimeout(r, 0));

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

describe('receiveWikiPaths（服务推来的 wikiFs）', () => {
  it('老布局整批不理，也不问主进程', async () => {
    setWikiLayoutV2Cached('/wiki', false);
    receiveWikiPaths('/wiki', ['AI/a.pdf'], false);
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    expect(statPaths).not.toHaveBeenCalled();
  });

  it('别的根的批次丢掉', async () => {
    setWikiLayoutV2Cached('/other', true);
    receiveWikiPaths('/other', ['AI/a.pdf'], false);
    await settle();
    expect(statPaths).not.toHaveBeenCalled();
  });

  it('app 自己写的路径去掉，剩下的看盘', async () => {
    setWikiLayoutV2Cached('/wiki', true);
    receiveWikiPaths('/wiki', ['self/x.md', 'AI/a.pdf'], false);
    await vi.waitFor(() => expect(statPaths).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('wiki_external_paths', { root: '/wiki', paths: ['self/x.md', 'AI/a.pdf'] });
    expect(statPaths).toHaveBeenCalledWith('/wiki', ['AI/a.pdf']);
  });

  it('全是自己写的：不看盘', async () => {
    setWikiLayoutV2Cached('/wiki', true);
    receiveWikiPaths('/wiki', ['self/x.md'], false);
    await settle();
    await settle();
    expect(statPaths).not.toHaveBeenCalled();
  });

  it('resync：并上 app 记得的一级文件夹（按收到那一拍的盘面算）', async () => {
    setWikiLayoutV2Cached('/wiki', true);
    useWikiStore.setState({ tree: [{ relPath: '旧主题', isDir: true, name: '旧主题' } as never] });
    receiveWikiPaths('/wiki', ['新主题'], true);
    // 收到之后盘面才变：处理时仍按收到那一拍记下的
    useWikiStore.setState({ tree: [] });
    useWikiIndexStore.setState({ index: emptyWikiIndex() });
    await vi.waitFor(() => expect(statPaths).toHaveBeenCalled());
    expect((statPaths as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][1]).toEqual(expect.arrayContaining(['新主题', '旧主题']));
  });
});
