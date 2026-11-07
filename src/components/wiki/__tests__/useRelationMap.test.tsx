import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBookDigests, type BookDigest } from '@/services/bookService';
import { topicMembers } from '@/services/wiki/topicRegions';
import { buildWikiIndex, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { __resetWikiIndexScheduling, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useRelationMap } from '../useRelationMap';
import { useTopicDraftIndex } from '../useTopicDraftIndex';

vi.mock('@/services/bookService', () => ({ getBookDigests: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const digest = (id: string, title = id): BookDigest => ({ id, title, topicId: null, format: 'epub' });
async function sources(bookIds: string[]): Promise<WikiIndex> {
  return buildWikiIndex({
    listTree: async () => bookIds.map((_, i) => ({ relPath: `excerpts/${i}.md`, name: `${i}.md`, isDir: false })),
    readFile: async rel => `---\nbook_id: ${bookIds[Number(rel.split('/')[1].split('.')[0])]}\n---\n内容`,
  });
}
function ready(index: WikiIndex, root = '/wiki/a') {
  useWikiStore.setState({ root });
  useWikiIndexStore.setState({ index, indexedRoot: root, error: null, loading: false });
}

beforeEach(() => {
  vi.mocked(getBookDigests).mockReset().mockResolvedValue([]);
  __resetWikiIndexScheduling();
  useWikiIndexStore.setState(useWikiIndexStore.getInitialState(), true);
  useWikiStore.setState({ root: '/wiki/a' });
});
afterEach(cleanup);

describe('useRelationMap · 数据完整性与异步书名', () => {
  it('只有完整、当前根、当前索引允许清坐标；部分读取失败始终阻止清理', () => {
    const index = emptyWikiIndex();
    ready(index);
    const { result } = renderHook(() => useRelationMap(index));
    expect(result.current.canPrune).toBe(true);
    act(() => useWikiIndexStore.setState({ loading: true }));
    expect(result.current.canPrune).toBe(false);
    act(() => useWikiIndexStore.setState({ loading: false, error: '列目录失败' }));
    expect(result.current.canPrune).toBe(false);
    expect(result.current.error).toBe('列目录失败');
    act(() => useWikiIndexStore.setState({ error: null, indexedRoot: '/wiki/another' }));
    expect(result.current.canPrune).toBe(false);
    act(() => useWikiIndexStore.setState({ indexedRoot: '/wiki/a', index: emptyWikiIndex() }));
    expect(result.current.canPrune).toBe(false);
  });

  it('主题页投影了草稿的索引也算完整、允许存坐标；草稿基于的不是当前索引就不算', async () => {
    const index = await buildWikiIndex({
      listTree: async () => [{ relPath: '甲/主题.md', name: '主题.md', isDir: false }],
      readFile: async () => '主题正文',
    });
    ready(index);
    const draft = renderHook(() => useTopicDraftIndex(index, '甲/主题.md', '改过的主题正文 [[乙]]')).result.current;
    expect(draft).not.toBe(index);
    const { result } = renderHook(() => useRelationMap(draft));
    expect(result.current.canPrune).toBe(true);
    act(() => useWikiIndexStore.setState({ index: emptyWikiIndex() }));
    expect(result.current.canPrune).toBe(false);
  });

  it('部分页失败显示不完整提示且不允许清坐标', () => {
    const index = emptyWikiIndex();
    index.readFailures = ['excerpts/暂不可读.md'];
    ready(index);
    const { result } = renderHook(() => useRelationMap(index));
    expect(result.current.error).toContain('部分知识页读取失败');
    expect(result.current.canPrune).toBe(false);
  });

  it('无来源书时不请求书库，完整空库允许清理坐标', () => {
    const index = emptyWikiIndex();
    ready(index);
    const { result } = renderHook(() => useRelationMap(index));
    expect(getBookDigests).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    expect(result.current.canPrune).toBe(true);
  });

  it('批量去重书 ID，一书多来源关系保留，读完确认书库里没有的书不画', async () => {
    const index = await sources(['b', 'a', 'b', 'missing']);
    const request = deferred<BookDigest[]>();
    vi.mocked(getBookDigests).mockReturnValue(request.promise);
    ready(index);
    const { result } = renderHook(() => useRelationMap(index));
    expect(getBookDigests).toHaveBeenCalledWith(['a', 'b', 'missing']);
    expect(result.current.loading).toBe(true);
    expect(result.current.canPrune).toBe(false);
    await act(async () => request.resolve([digest('a', '甲'), digest('b', '乙')]));
    expect(result.current.graph.nodes.filter(node => node.type === 'book')).toHaveLength(2);
    expect(result.current.graph.edges.filter(edge => edge.relations.some(relation => relation.target === 'book:b'))).toHaveLength(2);
    expect(result.current.graph.nodes.find(node => node.id === 'book:missing')).toBeUndefined();
    expect(result.current.graph.edges.some(edge => edge.relations.some(relation => relation.target === 'book:missing'))).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.canPrune).toBe(true);
  });

  it('书库读取失败显示错误且不允许清理，重新挂载可重试', async () => {
    const index = await sources(['b']);
    vi.mocked(getBookDigests).mockRejectedValueOnce(new Error('数据库忙')).mockResolvedValueOnce([digest('b', '已恢复')]);
    ready(index);
    const first = renderHook(() => useRelationMap(index));
    await waitFor(() => expect(first.result.current.error).toContain('原书信息读取失败'));
    expect(first.result.current.canPrune).toBe(false);
    expect(first.result.current.loading).toBe(false);
    first.unmount();
    const second = renderHook(() => useRelationMap(index));
    await waitFor(() => expect(second.result.current.canPrune).toBe(true));
    expect(second.result.current.graph.nodes.find(node => node.id === 'book:b')?.title).toBe('已恢复');
  });

  it('切换来源书后忽略旧查询的迟到结果', async () => {
    const firstIndex = await sources(['old']);
    const secondIndex = await sources(['new', 'new']);
    const oldRequest = deferred<BookDigest[]>();
    const newRequest = deferred<BookDigest[]>();
    vi.mocked(getBookDigests).mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    ready(firstIndex);
    const { result, rerender } = renderHook(({ index }) => useRelationMap(index), { initialProps: { index: firstIndex } });
    act(() => ready(secondIndex));
    rerender({ index: secondIndex });
    expect(result.current.canPrune).toBe(false);
    await act(async () => newRequest.resolve([digest('new', '新书')]));
    expect(result.current.graph.nodes.find(node => node.id === 'book:new')?.title).toBe('新书');
    await act(async () => oldRequest.resolve([digest('old', '旧书')]));
    expect(result.current.graph.nodes.some(node => node.id === 'book:old')).toBe(false);
    expect(result.current.graph.nodes.find(node => node.id === 'book:new')?.title).toBe('新书');
    expect(result.current.canPrune).toBe(true);
  });

  it('相同书 ID 切根时仍重新请求，旧根迟到失败不会污染新根', async () => {
    const index = await sources(['same']);
    const oldRequest = deferred<BookDigest[]>();
    const newRequest = deferred<BookDigest[]>();
    vi.mocked(getBookDigests).mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    ready(index);
    const { result } = renderHook(() => useRelationMap(index));
    act(() => ready(index, '/wiki/b'));
    expect(result.current.loading).toBe(true);
    expect(result.current.canPrune).toBe(false);
    await act(async () => newRequest.resolve([digest('same', '新根书名')]));
    await act(async () => oldRequest.reject(new Error('旧根失败')));
    expect(result.current.root).toBe('/wiki/b');
    expect(result.current.error).toBeNull();
    expect(result.current.graph.nodes.find(node => node.id === 'book:same')?.title).toBe('新根书名');
    expect(result.current.canPrune).toBe(true);
  });
  it('只被概念 / 实体正文引用、只挂在摘录页头上的书也会取书名，不会误显示为原书不可用', async () => {
    const files: Record<string, string> = {
      'concepts/你好.md': '---\n---\n[[book:B1]]\n\n概念正文',
      'entities/某人.md': '---\n---\n[[book:B2]]\n\n实体正文',
      'excerpts/摘录.md': '---\nbook_id: B3\n---\n角标已被删掉的摘录',
    };
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/')[1], isDir: false })),
      readFile: async rel => files[rel],
    });
    vi.mocked(getBookDigests).mockResolvedValue([digest('B1', '书一'), digest('B2', '书二'), digest('B3', '书三')]);
    ready(index);
    const { result } = renderHook(() => useRelationMap(index));
    expect(getBookDigests).toHaveBeenCalledWith(['B1', 'B2', 'B3']);
    await waitFor(() => expect(result.current.loading).toBe(false));
    const books = result.current.graph.nodes.filter(node => node.type === 'book');
    expect(books.map(node => [node.title, node.available])).toEqual([['书一', true], ['书二', true], ['书三', true]]);
  });

  it('原文放进另一个主题（索引刷新出新的 book_ids）：图跟着重建，两个主题区域都收下这本书', async () => {
    const topics = (second: string[]) => buildWikiIndex({
      listTree: async () => ['questions/甲.md', 'questions/乙.md'].map(relPath => ({ relPath, name: relPath.split('/')[1], isDir: false })),
      readFile: async rel => (rel === 'questions/甲.md'
        ? '---\nstatus: 未解答\nbook_ids: [b1]\n---\n'
        : `---\nstatus: 未解答\nbook_ids: [${second.join(', ')}]\n---\n`),
    });
    vi.mocked(getBookDigests).mockResolvedValue([digest('b1', '书一')]);
    ready(await topics([]));
    // 与 WikiPage → WikiPageShell 同一条链：图吃的是索引 store 里的那份索引
    const { result } = renderHook(() => useRelationMap(useWikiIndexStore(s => s.index)));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const bookEdge = () => result.current.graph.edges.some(edge => edge.relations.some(relation =>
      relation.kind === 'includes' && relation.source === 'page:questions/乙.md' && relation.target === 'book:b1'));
    expect(bookEdge()).toBe(false);
    expect(topicMembers(result.current.graph).get('page:questions/乙.md')?.has('book:b1')).toBe(false);

    const next = await topics(['b1']);
    act(() => ready(next));
    expect(bookEdge()).toBe(true);
    const members = topicMembers(result.current.graph);
    expect(members.get('page:questions/甲.md')?.has('book:b1')).toBe(true);
    expect(members.get('page:questions/乙.md')?.has('book:b1')).toBe(true);
  });
});
