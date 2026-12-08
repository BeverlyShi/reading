import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
import { useTopicMaterialsViewStore } from '@/stores/topicMaterialsViewStore';
import type { TopicMaterialItem } from '../topicMaterials';
import { TopicMaterialsTable } from '../TopicMaterialsTable';

const fixture = vi.hoisted(() => ({ items: [] as TopicMaterialItem[] }));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (state: { books: unknown[] }) => unknown) => selector({ books: [] }),
}));
// 成员口径另有 topicMaterials 的专属用例：这里直接给一份表格要展示的条目
vi.mock('../topicMaterials', async importOriginal => ({
  ...await importOriginal<typeof import('../topicMaterials')>(),
  topicMaterialItems: () => fixture.items,
}));
vi.mock('@/components/materials/DeleteMaterialDialog', () => ({
  DeleteMaterialDialog: () => null,
}));

const TOPIC = 'questions/京都之旅.md';
const topic = { rel: TOPIC, title: '京都之旅', type: 'question' } as WikiPage;
const index = { byType: { question: [topic] } } as unknown as WikiIndex;
const graph: RelationMap = { nodes: [], edges: [] };

const DAY = 24 * 3600 * 1000;
function page(rel: string, title: string, type: 'output' | 'excerpt', editedAt: number): TopicMaterialItem {
  return { id: `page:${rel}`, category: type === 'output' ? 'summary' : 'parts', type, title, rel, editedAt, addedAt: editedAt };
}
function book(id: string, title: string, format: 'epub' | 'photos' | 'transcript', editedAt: number): TopicMaterialItem {
  const category = format === 'photos' ? 'photos' : format === 'transcript' ? 'media' : 'doc';
  return {
    id: `book:${id}`, category, type: 'book', title, bookId: id,
    book: { id, title, format, createdAt: editedAt } as TopicMaterialItem['book'],
    editedAt, addedAt: editedAt,
  };
}

const BASE = Date.UTC(2026, 9, 1);
const SAMPLE = [
  page('summaries/行程总结.md', 'B 行程总结', 'output', BASE + 5 * DAY),
  book('a1', 'C 京都照片', 'photos', BASE + 4 * DAY),
  book('d1', 'A 京都指南', 'epub', BASE + 3 * DAY),
  page('concepts/町屋.md', 'D 町屋', 'excerpt', BASE + 2 * DAY),
  book('v1', 'E 祇园祭录像', 'transcript', BASE + 1 * DAY),
];

/** 表格里各行的名称，从上到下 */
const rowTitles = () => screen.queryAllByRole('row').filter(row => row.hasAttribute('data-material-row'))
  .map(row => row.querySelector('[title]')?.getAttribute('title'));

const observers: Array<{ callback: IntersectionObserverCallback; target?: Element }> = [];
class FakeIntersectionObserver {
  private entry: { callback: IntersectionObserverCallback; target?: Element };
  constructor(callback: IntersectionObserverCallback) {
    this.entry = { callback };
    observers.push(this.entry);
  }
  observe(target: Element) { this.entry.target = target; }
  disconnect() { observers.splice(observers.indexOf(this.entry), 1); }
  unobserve() {}
  takeRecords() { return []; }
}
/** 让底部哨兵进视口 */
function scrollToBottom() {
  const live = observers[observers.length - 1];
  if (!live?.target) throw new Error('没有在观察哨兵');
  act(() => live.callback([{ isIntersecting: true, target: live.target } as IntersectionObserverEntry], {} as IntersectionObserver));
}

function renderTable(props: Partial<React.ComponentProps<typeof TopicMaterialsTable>> = {}) {
  const onOpen = vi.fn();
  render(<TopicMaterialsTable topic={topic} graph={graph} index={index} onOpen={onOpen} {...props} />);
  return { onOpen };
}

beforeEach(() => {
  fixture.items = SAMPLE;
  useTopicMaterialsViewStore.setState({ filterByTopic: {}, queryByTopic: {}, sortByTopic: {} });
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  observers.length = 0;
});

describe('TopicMaterialsTable', () => {
  it('默认全部、编辑时间新的在前；点行开那一项的标签', () => {
    const { onOpen } = renderTable();
    expect(rowTitles()).toEqual(['B 行程总结', 'C 京都照片', 'A 京都指南', 'D 町屋', 'E 祇园祭录像']);
    fireEvent.click(screen.getByText('A 京都指南'));
    expect(onOpen).toHaveBeenLastCalledWith('book:d1');
    fireEvent.click(screen.getByText('D 町屋'));
    expect(onOpen).toHaveBeenLastCalledWith('concepts/町屋.md');
  });

  it('首页卡片预设的筛选生效；分段筛选切到别的类', () => {
    useTopicMaterialsViewStore.getState().setFilter(TOPIC, 'photos');
    renderTable();
    expect(rowTitles()).toEqual(['C 京都照片']);
    const filters = within(screen.getByRole('group', { name: '按类型筛选' }));
    expect(filters.getByRole('button', { name: '照片集' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(filters.getByRole('button', { name: '文档' }));
    expect(rowTitles()).toEqual(['A 京都指南']);
    expect(useTopicMaterialsViewStore.getState().filterByTopic[TOPIC]).toBe('doc');
    // 再点一下已选中的不会变成什么都没选
    fireEvent.click(filters.getByRole('button', { name: '文档' }));
    expect(rowTitles()).toEqual(['A 京都指南']);
    fireEvent.click(filters.getByRole('button', { name: '摘录' }));
    expect(rowTitles()).toEqual(['D 町屋']);
  });

  it('搜索按标题包含匹配，没有结果时说没有匹配；空分类有自己的空态', () => {
    renderTable();
    const search = screen.getByRole('textbox', { name: '搜索本主题的资料' });
    fireEvent.change(search, { target: { value: '京都' } });
    expect(rowTitles()).toEqual(['C 京都照片', 'A 京都指南']);
    fireEvent.change(search, { target: { value: '大阪' } });
    expect(rowTitles()).toEqual([]);
    expect(screen.getByText('没有匹配的资料')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });
    fixture.items = SAMPLE.filter(item => item.category !== 'media');
    cleanup();
    useTopicMaterialsViewStore.getState().setFilter(TOPIC, 'media');
    renderTable();
    expect(screen.getByText('这个分类还没有资料')).toBeInTheDocument();
  });

  it('点「名称」按名称 A→Z，再点 Z→A；点「添加时间」新的在前', () => {
    renderTable();
    fireEvent.click(screen.getByRole('button', { name: '名称' }));
    expect(rowTitles()).toEqual(['A 京都指南', 'B 行程总结', 'C 京都照片', 'D 町屋', 'E 祇园祭录像']);
    expect(screen.getByRole('columnheader', { name: /名称/ })).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(screen.getByRole('button', { name: '名称' }));
    expect(rowTitles()).toEqual(['E 祇园祭录像', 'D 町屋', 'C 京都照片', 'B 行程总结', 'A 京都指南']);
    fireEvent.click(screen.getByRole('button', { name: '添加时间' }));
    expect(rowTitles()[0]).toBe('B 行程总结');
    expect(screen.getByRole('columnheader', { name: /添加时间/ })).toHaveAttribute('aria-sort', 'descending');
  });

  it('超过 40 条先出 40 行，滚到底接着加载，出完说没有更多了', () => {
    fixture.items = Array.from({ length: 90 }, (_, i) => page(`excerpts/c${i}.md`, `摘录 ${String(i).padStart(2, '0')}`, 'excerpt', BASE - i * DAY));
    renderTable();
    expect(rowTitles()).toHaveLength(40);
    expect(screen.queryByText('没有更多了')).not.toBeInTheDocument();
    scrollToBottom();
    expect(rowTitles()).toHaveLength(80);
    scrollToBottom();
    expect(rowTitles()).toHaveLength(90);
    expect(screen.getByText('没有更多了')).toBeInTheDocument();
    expect(screen.queryByTestId('topic-table-sentinel')).not.toBeInTheDocument();
  });

  it('不到 40 条不出「没有更多了」', () => {
    renderTable();
    expect(screen.queryByText('没有更多了')).not.toBeInTheDocument();
  });

  it('勾选出浮条（不说选了几项）；取消选择与 Esc 都清空', async () => {
    renderTable({ onMoveBook: vi.fn(), onMovePage: vi.fn(), onDeletePage: vi.fn(), onDetachBook: vi.fn() });
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：D 町屋' }));
    const bar = screen.getByRole('toolbar', { name: '批量操作' });
    expect(bar).toHaveClass('absolute', 'bottom-6', 'bg-background');
    expect(within(bar).getByRole('button', { name: '移到其他主题' })).toBeInTheDocument();
    expect(bar.textContent).not.toMatch(/\d/);
    fireEvent.click(within(bar).getByRole('button', { name: '取消选择' }));
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('checkbox', { name: '全选已加载的行' }));
    expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(SAMPLE.length + 1);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument());
  });

  it('批量删除只有页面：逐个交给 onDeletePage，删完清空选择', async () => {
    const onDeletePage = vi.fn(async () => {});
    const onDetachBook = vi.fn();
    renderTable({ onDeletePage, onDetachBook });
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：B 行程总结' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：D 町屋' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: '删除' }));
    await waitFor(() => expect(onDeletePage).toHaveBeenCalledTimes(2));
    expect(onDeletePage.mock.calls.map(call => (call as unknown[])[0])).toEqual(['summaries/行程总结.md', 'concepts/町屋.md']);
    expect(onDetachBook).not.toHaveBeenCalled();
    // 浮条有 200ms 退场，播完才卸
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument());
  });
});
