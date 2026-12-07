/**
 * WorkbenchHomePage.startup.test.tsx — app 启动直接停在工作台首页时，首页自己把 wiki 根读出来，
 * 索引跟着建好、待办跟着加载（以前要等进一次主题首页，由 QuestionsPage 的 useWikiTree 代劳）。
 *
 * wikiStore / wikiIndexStore / todoStore 都用真的，只把磁盘（wikiService）换成内存文件、知识库服务换成从内存盘建索引的桩，
 * 审查行（落库那部分）桩掉。待办的根照 App 的做法由 useTodoAutoComplete 跟着 wikiStore 设。
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setApiForTests } from '@/services/api';
import { fakeWikiApi } from '@/stores/__tests__/fakeWikiApi';
import { useTodoAutoComplete } from '@/hooks/useTodoAutoComplete';
import { useWikiIndexStore, __resetWikiIndexScheduling } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { __resetTodoStore } from '@/stores/todoStore';
import { WorkbenchHomePage } from '../WorkbenchHomePage';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  getWikiRoot: vi.fn(async () => '/wiki' as string | null),
}));

vi.mock('@/services/wiki/wikiService', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/wiki/wikiService')>(),
  getWikiRoot: disk.getWikiRoot,
  listTree: async () => [...disk.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async (_root: string, rel: string) => {
    const text = disk.files.get(rel);
    if (text === undefined) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
}));
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/wiki/pageAttribution')>(),
  reconcile: async () => new Map(),
}));
vi.mock('@/services/wiki/reviewEngine', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/wiki/reviewEngine')>(),
  loadReviewRows: async () => new Map(),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: [], loaded: true }),
}));

/** App 里挂着的那一份：待办跟着 wiki 根加载 */
function Harness() {
  useTodoAutoComplete();
  return <WorkbenchHomePage onOpenPage={vi.fn()} onOpenBook={vi.fn()} onOpenTopic={vi.fn()} onOpenTriage={vi.fn()} onShowFeedDay={vi.fn()} />;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  __resetTodoStore();
  __resetWikiIndexScheduling();
  useWikiStore.setState({ root: null, tree: [] });
  useWikiIndexStore.setState({ indexedRoot: null });
  __setApiForTests(fakeWikiApi('/wiki', () => disk.files));
  disk.files = new Map(Object.entries({
    'questions/在研究.md': '---\nstatus: 部分回答\nbook_ids: []\n---\n\n',
    'questions/待研究.md': '---\nstatus: 未解答\nbook_ids: []\n---\n\n',
    '待办.md': '- [ ] 搞清楚 KV cache [[在研究]]\n- [x] 写周报 ✅ 2026-09-30\n',
  }));
});

afterEach(() => {
  __setApiForTests(null);
});

describe('直接启动在工作台首页', () => {
  it('挂载即读 wiki 根，索引与待办随之就绪', async () => {
    render(<Harness />);
    await waitFor(() => expect(useWikiStore.getState().root).toBe('/wiki'));
    await waitFor(() => expect(useWikiIndexStore.getState().indexedRoot).toBe('/wiki'));
    expect(disk.getWikiRoot).toHaveBeenCalledTimes(1);
    expect(useWikiIndexStore.getState().index.byType.question).toHaveLength(2);

    const todo = within(screen.getByRole('region', { name: '待办' }));
    expect(await todo.findByText('搞清楚 KV cache')).toBeInTheDocument();
    expect(await todo.findByRole('button', { name: /在研究/ })).toHaveTextContent('研究中·在研究');
  });

  it('没设 wiki 目录：待办是「先选择 wiki 目录」空态', async () => {
    disk.getWikiRoot.mockResolvedValueOnce(null);
    render(<Harness />);
    await waitFor(() => expect(disk.getWikiRoot).toHaveBeenCalled());
    expect(within(screen.getByRole('region', { name: '待办' })).getByText('先选择 wiki 目录')).toBeInTheDocument();
  });
});
