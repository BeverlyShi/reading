import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { TopicMapDrawer, TopicMapList } from '../TopicMapDrawer';

const store = vi.hoisted(() => ({ books: [] as Array<{ id: string; title: string; format: 'epub' | 'pdf' | 'article'; createdAt: number }> }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (state: { books: typeof store.books }) => unknown) => selector({ books: store.books }),
}));

const TOPIC = 'questions/美债.md';
const NOTE = '输出/入门笔记.md';
const SGOV = '输出/SGOV 操作.md';

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

/** 主题收了 b1 b2 b3；入门笔记引 b1，SGOV 操作引 b2（页头 book_ids）——b3 谁都没引 */
async function topicIndex(): Promise<WikiIndex> {
  return buildWikiIndex(memoryPorts({
    [TOPIC]: '---\nstatus: 部分回答\nbook_ids: [b1, b2, b3]\n---\n\n正文\n',
    [NOTE]: '---\nrelations:\n  parent: [美债]\n---\n\n正文引 [[book:b1]]\n',
    [SGOV]: '---\nbook_ids: [b2]\nrelations:\n  parent: [美债]\n---\n\n操作\n',
  }));
}

beforeEach(() => {
  store.books = [
    { id: 'b1', title: '收益率推文', format: 'article', createdAt: 1 },
    { id: 'b2', title: 'SGOV 说明书', format: 'pdf', createdAt: 1 },
    { id: 'b3', title: '财政赤字', format: 'article', createdAt: 1 },
  ];
});

function renderList(index: WikiIndex, focusedRel: string | null, extra: Partial<React.ComponentProps<typeof TopicMapList>> = {}) {
  const handlers = {
    onOpenPage: vi.fn(), onAddExisting: vi.fn(), onImport: vi.fn(), onOpenMaterialFullScreen: vi.fn(),
    onRemoveBook: vi.fn(), onNewSummary: vi.fn(), onNewKnowledge: vi.fn(),
  };
  render(<TopicMapList topic={index.byRel.get(TOPIC)!} index={index} focusedRel={focusedRel} {...handlers} {...extra} />);
  return handlers;
}

const rowTitles = (section: HTMLElement) => within(section).queryAllByRole('button', { name: /^资料：/ }).map(row => row.getAttribute('title'));

describe('TopicMapDrawer', () => {
  it('头部只有「地图」、放大和关闭；焦点在抽屉里按 Esc 关', () => {
    const onClose = vi.fn();
    const onExpand = vi.fn();
    render(<TopicMapDrawer open onClose={onClose} onExpand={onExpand} graph={<div data-testid="graph" />}><button>里面</button></TopicMapDrawer>);
    const drawer = screen.getByRole('dialog', { name: '地图' });
    expect(within(drawer).getByRole('heading', { name: '地图' })).toBeInTheDocument();
    expect(within(drawer).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual(['在全库地图中查看', '关闭地图', '里面']);
    fireEvent.click(screen.getByRole('button', { name: '在全库地图中查看' }));
    expect(onExpand).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('button', { name: '里面' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '关闭地图' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('TopicMapList', () => {
  it('停在概览：列本主题全部资料；「还没引用的资料」默认收起，展开只剩哪篇总结都没引用的，外加添加 / 导入', async () => {
    const index = await topicIndex();
    const handlers = renderList(index, null);
    expect(rowTitles(screen.getByRole('region', { name: '本主题的资料' }))).toEqual(['收益率推文', 'SGOV 说明书', '财政赤字']);
    const uncited = screen.getByRole('region', { name: '还没引用的资料' });
    const toggle = within(uncited).getByRole('button', { name: '还没引用的资料' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(rowTitles(uncited)).toEqual([]);
    fireEvent.click(toggle);
    expect(rowTitles(uncited)).toEqual(['财政赤字']);
    fireEvent.click(within(uncited).getByRole('button', { name: '添加资料' }));
    fireEvent.click(within(uncited).getByRole('button', { name: '导入' }));
    expect(handlers.onAddExisting).toHaveBeenCalledOnce();
    expect(handlers.onImport).toHaveBeenCalledOnce();
  });

  it('焦点是总结：「本篇引用的资料」只列这篇引的；点行在标签里开原文', async () => {
    const index = await topicIndex();
    const handlers = renderList(index, NOTE);
    const section = screen.getByRole('region', { name: '本篇引用的资料' });
    expect(rowTitles(section)).toEqual(['收益率推文']);
    fireEvent.click(within(section).getByRole('button', { name: '资料：收益率推文' }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith('book:b1');
  });

  it('资料都被总结引用过：「还没引用的资料」整块不出', async () => {
    const index = await buildWikiIndex(memoryPorts({
      [TOPIC]: '---\nbook_ids: [b1]\n---\n\n正文\n',
      [NOTE]: '---\nbook_ids: [b1]\nrelations:\n  parent: [美债]\n---\n\n引了 b1\n',
    }));
    renderList(index, null);
    expect(screen.getByRole('region', { name: '本主题的资料' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '还没引用的资料' })).toBeNull();
  });

  it('焦点是没引资料的页：「本篇引用的资料」整块不出', async () => {
    const index = await buildWikiIndex(memoryPorts({
      [TOPIC]: '---\nbook_ids: [b1]\n---\n\n正文\n',
      [NOTE]: '---\nrelations:\n  parent: [美债]\n---\n\n还没引\n',
    }));
    renderList(index, NOTE);
    expect(screen.queryByRole('region', { name: '本篇引用的资料' })).toBeNull();
  });

  it('焦点是原文标签：「引用了它的总结」列本主题里引了这本书的总结，点了开那篇', async () => {
    const index = await topicIndex();
    const handlers = renderList(index, 'book:b2');
    const section = screen.getByRole('region', { name: '引用了它的总结' });
    expect(within(section).getAllByRole('button').map(button => button.getAttribute('title'))).toEqual(['SGOV 操作']);
    fireEvent.click(within(section).getByRole('button', { name: /SGOV 操作/ }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith(SGOV);
    cleanup();
    renderList(index, 'book:b3');
    // 没有总结引用它：整块不出
    expect(screen.queryByRole('region', { name: '引用了它的总结' })).toBeNull();
  });

  it('资料行「⋯」：打开原文、整屏阅读、写内容总结、新建概念 / 实体、从本主题移出各走各的回调', async () => {
    const index = await topicIndex();
    const handlers = renderList(index, null);
    const open = async () => {
      fireEvent.click(screen.getByRole('button', { name: '资料操作：财政赤字' }));
      return screen.findByRole('menu');
    };
    let menu = await open();
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['打开原文', '整屏阅读', '写内容总结', '新建概念…', '新建实体…', '从本主题移出']);
    const pick = async (name: string) => {
      fireEvent.click(within(menu).getByRole('menuitem', { name }));
      menu = await open();
    };
    await pick('打开原文');
    await pick('整屏阅读');
    await pick('写内容总结');
    await pick('新建概念…');
    await pick('新建实体…');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '从本主题移出' }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith('book:b3');
    expect(handlers.onOpenMaterialFullScreen).toHaveBeenCalledWith('b3');
    expect(handlers.onNewSummary).toHaveBeenCalledWith('b3');
    expect(handlers.onNewKnowledge).toHaveBeenCalledWith('concept', 'b3');
    expect(handlers.onNewKnowledge).toHaveBeenCalledWith('entity', 'b3');
    expect(handlers.onRemoveBook).toHaveBeenCalledWith('b3');
  });

  it('总结引了、但不在本主题里的资料：没有「从本主题移出」', async () => {
    const index = await buildWikiIndex(memoryPorts({
      [TOPIC]: '---\nbook_ids: [b1]\n---\n\n正文\n',
      [NOTE]: '---\nrelations:\n  parent: [美债]\n---\n\n引了外面的 [[book:b2]]\n',
    }));
    renderList(index, NOTE);
    fireEvent.click(screen.getByRole('button', { name: '资料操作：SGOV 说明书' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: '从本主题移出' })).toBeNull();
  });
});
