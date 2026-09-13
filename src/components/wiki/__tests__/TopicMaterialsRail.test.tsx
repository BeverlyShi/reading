import { useState } from 'react';
import { EMPTY_TOPIC_MATERIALS, type TopicMaterials } from '@/services/wiki/topicMaterials';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { emptyRelations } from '@/services/wiki/frontmatter';
import { emptyWikiIndex, type WikiIndex, type WikiPage } from '@/services/wiki/wikiIndex';
import { TopicMaterialsRail } from '../TopicMaterialsRail';

const state = vi.hoisted(() => ({ books: [] as Book[] }));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: { books: Book[] }) => unknown) => selector({ books: state.books }),
}));

function page(rel: string, type: WikiPage['type'], title: string, overrides: Partial<WikiPage> = {}): WikiPage {
  return {
    rel, type, title, status: '未解答', createdAt: null, mtimeMs: null, mergedFrom: [],
    relations: emptyRelations(), bookId: null, bookIds: [], summary: '', outLinks: [],
    danglingLinks: [], linkNames: [], parseWarnings: [], ...overrides,
  };
}

function indexWith(pages: WikiPage[], sources: Record<string, string[]> = {}): WikiIndex {
  const index = emptyWikiIndex();
  for (const current of pages) {
    index.byRel.set(current.rel, current);
    index.byType[current.type].push(current);
  }
  for (const [bookId, rels] of Object.entries(sources)) {
    index.bookIdToSources.set(bookId, rels);
    if (rels[0]) index.bookIdToSource.set(bookId, rels[0]);
  }
  return index;
}

function book(id: string, title: string): Book {
  return { id, filePath: `/${id}.epub`, title, author: '作者', language: 'zh', format: 'epub', createdAt: 1 };
}

const baseProps = (currentPage: WikiPage, index: WikiIndex, callbacks: {
  onChangeBookIds?: (ids: string[]) => void;
  onOpenBook?: (id: string) => void;
  onOpenPage?: (rel: string) => void;
  onInsertLink?: (title: string) => void;
  focusedRel?: string | null;
}) => ({
  page: currentPage,
  index,
  onChangeBookIds: callbacks.onChangeBookIds ?? vi.fn(),
  onOpenBook: callbacks.onOpenBook ?? vi.fn(),
  onOpenPage: callbacks.onOpenPage ?? vi.fn(),
  onInsertLink: callbacks.onInsertLink,
  focusedRel: callbacks.focusedRel,
});

beforeEach(() => {
  state.books = [book('book-1', '第一本'), book('book-2', '第二本')];
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

async function selectAction(title: string, name: string, row = 0) {
  fireEvent.click(screen.getAllByRole('button', { name: `资料操作：${title}` })[row]);
  fireEvent.click(await screen.findByRole('menuitem', { name }));
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
}

describe('TopicMaterialsRail', () => {
  it('只引用概念时只显示该书文件夹与概念，重复引用去重；删除引用后归组消失', () => {
    const concept = page('concepts/共享概念.md', 'concept', '共享概念');
    const source = page('sources/来源.md', 'source', '未引用来源', { bookId: 'book-1', outLinks: [concept.rel] });
    const currentPage = page('questions/topic.md', 'question', '主题', {
      outLinks: [concept.rel, concept.rel], referenceBooks: { [concept.rel]: 'book-1' },
    });
    const index = indexWith([currentPage, source, concept], { 'book-1': [source.rel] });
    const { rerender } = render(<TopicMaterialsRail {...baseProps(currentPage, index, {})} />);
    const group = screen.getByRole('button', { name: '书籍文件夹：第一本' }).closest('li')!;
    expect(within(group).getAllByText('共享概念')).toHaveLength(1);
    expect(screen.getByLabelText('1 项资料')).toBeInTheDocument();
    expect(screen.queryByText('原书')).not.toBeInTheDocument();
    expect(screen.queryByText('未引用来源')).not.toBeInTheDocument();
    rerender(<TopicMaterialsRail {...baseProps({ ...currentPage, outLinks: [], referenceBooks: {} }, index, {})} />);
    expect(screen.queryByRole('button', { name: '书籍文件夹：第一本' })).not.toBeInTheDocument();
  });

  it('原书正文引用只显示原书，不自动收录来源或反向链接', () => {
    const source = page('sources/来源.md', 'source', '未引用来源', { bookId: 'book-1' });
    const otherTopic = page('questions/另一个主题.md', 'question', '反向主题');
    const currentPage = page('questions/topic.md', 'question', '主题', { linkNames: ['book:book-1', 'book:book-1'] });
    const index = indexWith([currentPage, source, otherTopic], { 'book-1': [source.rel] });
    index.backlinks.set(currentPage.rel, [otherTopic.rel]);
    render(<TopicMaterialsRail {...baseProps(currentPage, index, {})} />);
    expect(screen.getByRole('button', { name: '书籍文件夹：第一本' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '阅读《第一本》' })).toBeInTheDocument();
    expect(screen.getByLabelText('1 项资料')).toBeInTheDocument();
    expect(screen.queryByText('未引用来源')).not.toBeInTheDocument();
    expect(screen.queryByText('反向主题')).not.toBeInTheDocument();
  });

  it('共享概念遵循选择时的书籍上下文，不复制到另一本书', () => {
    const concept = page('concepts/共享概念.md', 'concept', '共享概念');
    const first = page('sources/第一篇.md', 'source', '第一篇', { bookId: 'book-1', outLinks: [concept.rel] });
    const second = page('sources/第二篇.md', 'source', '第二篇', { bookId: 'book-2', outLinks: [concept.rel] });
    const currentPage = page('questions/topic.md', 'question', '主题', { outLinks: [concept.rel], referenceBooks: { [concept.rel]: 'book-2' } });
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, first, second, concept], { 'book-1': [first.rel], 'book-2': [second.rel] }), {})} />);
    const group = screen.getByRole('button', { name: '书籍文件夹：第二本' }).closest('li')!;
    expect(within(group).getByText('共享概念')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '书籍文件夹：第一本' })).not.toBeInTheDocument();
  });

  it('直接搜索共享概念优先归入正文已经引用的原书', () => {
    const concept = page('concepts/共享概念.md', 'concept', '共享概念');
    const first = page('sources/第一篇.md', 'source', '第一篇', { bookId: 'book-1', outLinks: [concept.rel] });
    const second = page('sources/第二篇.md', 'source', '第二篇', { bookId: 'book-2', outLinks: [concept.rel] });
    const currentPage = page('questions/topic.md', 'question', '主题', { outLinks: [concept.rel], linkNames: ['book:book-2', concept.rel] });
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, first, second, concept], { 'book-1': [first.rel], 'book-2': [second.rel] }), {})} />);
    const group = screen.getByRole('button', { name: '书籍文件夹：第二本' }).closest('li')!;
    expect(within(group).getByText('共享概念')).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: '阅读《第二本》' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '书籍文件夹：第一本' })).not.toBeInTheDocument();
  });

  it('显式关联资料仍可显示和移出，添加菜单不再提供资料库关联', async () => {
    const onChangeBookIds = vi.fn();
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'] });
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage]), { onChangeBookIds })} />);
    expect(screen.getByText('第一本')).toBeInTheDocument();
    await selectAction('第一本', '解除关联：第一本');
    expect(onChangeBookIds).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole('button', { name: '添加到主题资料' }));
    expect(await screen.findByRole('menuitem', { name: '导入资料' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '新建文件夹' })).toBeInTheDocument();
    expect(screen.queryByText('从资料库关联')).not.toBeInTheDocument();
  });

  it('同一本书实际引用的多个来源页全部可访问', async () => {
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'], outLinks: ['sources/第一篇.md', 'sources/第二篇.md'] });
    const sourceA = page('sources/第一篇.md', 'source', '相同标题', { bookId: 'book-1' });
    const sourceB = page('sources/第二篇.md', 'source', '相同标题', { bookId: 'book-1' });
    const index = indexWith([currentPage, sourceA, sourceB], { 'book-1': [sourceA.rel, sourceB.rel] });
    const onOpenPage = vi.fn();
    const onInsertLink = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, index, { onOpenPage, onInsertLink })} />);

    expect(screen.getAllByText('相同标题')).toHaveLength(2);
    const previews = screen.getAllByRole('button', { name: '预览：相同标题' });
    fireEvent.click(previews[0]);
    fireEvent.click(previews[1]);
    expect(onOpenPage).toHaveBeenNthCalledWith(1, sourceA.rel);
    expect(onOpenPage).toHaveBeenNthCalledWith(2, sourceB.rel);
    await selectAction('相同标题', '插入引用：相同标题', 0);
    await selectAction('相同标题', '插入引用：相同标题', 1);
    expect(onInsertLink).toHaveBeenNthCalledWith(1, sourceA.rel);
    expect(onInsertLink).toHaveBeenNthCalledWith(2, sourceB.rel);
  });

  it('资料选中只跟随当前查看的稳定 rel，不跟随最后点击或同名资料串位', () => {
    const sourceA = page('sources/第一篇.md', 'source', '相同标题', { bookId: 'book-1' });
    const sourceB = page('sources/第二篇.md', 'source', '相同标题', { bookId: 'book-1' });
    const currentPage = page('questions/topic.md', 'question', '主题', { outLinks: [sourceA.rel, sourceB.rel] });
    const onOpenPage = vi.fn();
    const { rerender } = render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, sourceA, sourceB], { 'book-1': [sourceA.rel, sourceB.rel] }), { onOpenPage, focusedRel: sourceA.rel })} />);
    const rows = screen.getAllByRole('button', { name: '预览：相同标题' });
    expect(rows[0]).toHaveAttribute('aria-current', 'page');
    expect(rows[1]).not.toHaveAttribute('aria-current');

    fireEvent.click(rows[1]);
    expect(onOpenPage).toHaveBeenCalledWith(sourceB.rel);
    expect(rows[0]).toHaveAttribute('aria-current', 'page');
    expect(rows[1]).not.toHaveAttribute('aria-current');

    rerender(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, sourceA, sourceB], { 'book-1': [sourceA.rel, sourceB.rel] }), { focusedRel: sourceB.rel })} />);
    expect(screen.getAllByRole('button', { name: '预览：相同标题' })[0]).not.toHaveAttribute('aria-current');
    expect(screen.getAllByRole('button', { name: '预览：相同标题' })[1]).toHaveAttribute('aria-current', 'page');
    rerender(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, sourceA, sourceB], { 'book-1': [sourceA.rel, sourceB.rel] }), { focusedRel: null })} />);
    expect(screen.getAllByRole('button', { name: '预览：相同标题' }).every(row => !row.hasAttribute('aria-current'))).toBe(true);
  });

  it('旧主题正文里的来源链接（含无 bookId 来源）继续显示', () => {
    const currentPage = page('questions/旧主题.md', 'question', '旧主题', {
      outLinks: ['sources/有书来源.md', 'sources/无书来源.md'],
    });
    const linkedSource = page('sources/有书来源.md', 'source', '有书来源', { bookId: 'book-1' });
    const sourceWithoutBook = page('sources/无书来源.md', 'source', '无书来源');
    const index = indexWith([currentPage, linkedSource, sourceWithoutBook]);
    render(<TopicMaterialsRail {...baseProps(currentPage, index, {})} />);

    expect(screen.getByLabelText('2 项资料')).toBeInTheDocument();
    expect(screen.getByText('有书来源')).toBeInTheDocument();
    expect(screen.getByText('无书来源')).toBeInTheDocument();
  });

  it('默认打开来源侧栏，菜单中可阅读原文；概念实体可打开并可插入引用', async () => {
    const currentPage = page('questions/topic.md', 'question', '主题', {
      bookIds: ['book-1'], outLinks: ['sources/来源.md', 'concepts/概念A.md', 'entities/实体B.md'],
    });
    const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
    const concept = page('concepts/概念A.md', 'concept', '概念A');
    const entity = page('entities/实体B.md', 'entity', '实体B');
    const index = indexWith([currentPage, source, concept, entity], { 'book-1': [source.rel] });
    const onOpenBook = vi.fn();
    const onOpenPage = vi.fn();
    const onInsertLink = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, index, { onOpenBook, onOpenPage, onInsertLink })} />);

    fireEvent.click(screen.getByRole('button', { name: '预览：来源' }));
    expect(onOpenPage).toHaveBeenCalledWith(source.rel);
    expect(onOpenBook).not.toHaveBeenCalled();
    await selectAction('第一本', '阅读《第一本》原文');
    expect(onOpenBook).toHaveBeenCalledWith('book-1');

    fireEvent.click(screen.getByRole('button', { name: '预览：概念A' }));
    fireEvent.click(screen.getByRole('button', { name: '预览：实体B' }));
    expect(onOpenPage).toHaveBeenCalledWith(concept.rel);
    expect(onOpenPage).toHaveBeenCalledWith(entity.rel);
    await selectAction('概念A', '插入引用：概念A');
    expect(onInsertLink).toHaveBeenCalledWith(concept.rel);
    expect(onOpenPage).toHaveBeenCalledTimes(3);
  });

  it('资料默认展开、去重计数，折叠后仍可从根导入', async () => {
    const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'], outLinks: [source.rel, source.rel] });
    const onImport = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], { 'book-1': [source.rel] }), {})} onImport={onImport} />);
    const root = screen.getByRole('button', { name: '主题资料' });
    expect(root).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('2 项资料')).toBeInTheDocument();
    fireEvent.click(root);
    await waitFor(() => expect(screen.queryByRole('button', { name: '预览：来源' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '添加到主题资料' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '导入资料' }));
    expect(onImport).toHaveBeenCalledWith(null);
    expect(root).toHaveAttribute('aria-expanded', 'true');
  });

  it('三点菜单中的阅读、解除关联、引用分别响应，不连带触发预览', async () => {
    const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'], outLinks: [source.rel] });
    const callbacks = { onOpenPage: vi.fn(), onOpenBook: vi.fn(), onChangeBookIds: vi.fn(), onInsertLink: vi.fn() };
    const { container } = render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], {
      'book-1': [source.rel],
    }), callbacks)} />);

    expect(container.querySelector('button button')).toBeNull();
    await selectAction('第一本', '阅读《第一本》原文');
    expect(callbacks.onOpenBook).toHaveBeenCalledWith('book-1');
    await selectAction('第一本', '解除关联：第一本');
    expect(callbacks.onChangeBookIds).toHaveBeenCalledWith([]);
    await selectAction('来源', '插入引用：来源');
    expect(callbacks.onInsertLink).toHaveBeenCalledWith(source.rel);
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '阅读《第一本》' }));
    expect(callbacks.onOpenBook).toHaveBeenCalledTimes(2);
  });

  it('缺失书籍禁用原文入口，保留已引用来源预览和解除关联', async () => {
    const source = page('sources/遗留来源.md', 'source', '遗留来源', { bookId: 'missing-with-source' });
    const currentPage = page('questions/topic.md', 'question', '主题', {
      bookIds: ['missing', 'missing-with-source'], outLinks: [source.rel],
    });
    const callbacks = { onOpenPage: vi.fn(), onOpenBook: vi.fn(), onChangeBookIds: vi.fn() };
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], {
      'missing-with-source': [source.rel],
    }), callbacks)} />);

    const missing = screen.getByRole('button', { name: '阅读《missing》' });
    expect(missing).toBeDisabled();
    fireEvent.click(missing);
    for (const id of currentPage.bookIds!) {
      fireEvent.click(screen.getByRole('button', { name: `资料操作：${id}` }));
      const original = await screen.findByRole('menuitem', { name: `原书已不在全部资料中（${id}）` });
      expect(original).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(original);
      fireEvent.keyDown(original, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    }
    expect(callbacks.onOpenBook).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '预览：遗留来源' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledExactlyOnceWith(source.rel);
    await selectAction('missing', '解除关联：missing');
    expect(callbacks.onChangeBookIds).toHaveBeenCalledWith(['missing-with-source']);
  });

  it('预览入口提供完整标题，条目不显示资料类型、作者或来源书名的描述行', () => {
    const bookTitle = '一本很长的资料书名，完整文字可在悬停时查看';
    state.books = [book('book-1', bookTitle)];
    const source = page('sources/长标题.md', 'source', 'minimax-h3-skill视频prompt样例完整标题', { bookId: 'book-1' });
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'], outLinks: [source.rel] });
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], {
      'book-1': [source.rel],
    }), {})} />);

    expect(screen.getByRole('button', { name: `阅读《${bookTitle}》` })).toHaveAttribute('title', bookTitle);
    expect(screen.getByRole('button', { name: `预览：${source.title}` })).toHaveAttribute('title', source.title);
    expect(screen.getAllByText(bookTitle)).toHaveLength(1);
    expect(screen.queryByText(/EPUB|作者|来源页/)).not.toBeInTheDocument();
  });

  it('没有插入能力时仍可打开资料菜单，引用入口禁用且不会打开预览', async () => {
    const source = page('sources/来源.md', 'source', '来源');
    const currentPage = page('questions/topic.md', 'question', '主题', { outLinks: [source.rel] });
    const onOpenPage = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source]), { onOpenPage })} />);

    fireEvent.click(screen.getByRole('button', { name: '资料操作：来源' }));
    const citation = await screen.findByRole('menuitem', { name: '插入引用：来源' });
    expect(citation).toHaveTextContent('引用到文章');
    expect(citation).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(citation);
    expect(onOpenPage).not.toHaveBeenCalled();
  });
});

function FolderHarness({ initial = EMPTY_TOPIC_MATERIALS, onImport = vi.fn() }: { initial?: TopicMaterials; onImport?: (id: string | null) => void }) {
  const [materials, setMaterials] = useState(initial);
  const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'], outLinks: ['sources/来源.md'] });
  const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
  return <TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], { 'book-1': [source.rel] }), {})}
    materials={materials} onChangeMaterials={setMaterials} onImport={onImport} />;
}

function GroupHarness({ initial, pages, onChangeMaterials }: { initial: TopicMaterials; pages: WikiPage[]; onChangeMaterials?: (materials: TopicMaterials) => void }) {
  const [materials, setMaterials] = useState(initial);
  const currentPage = page('questions/topic.md', 'question', '主题', { outLinks: pages.map(item => item.rel) });
  const index = indexWith([currentPage, ...pages], { 'book-1': pages.map(item => item.rel) });
  const updateMaterials = (next: TopicMaterials) => { setMaterials(next); onChangeMaterials?.(next); };
  return <TopicMaterialsRail {...baseProps(currentPage, index, {})}
    materials={materials} onChangeMaterials={updateMaterials} />;
}

async function createFolder(parent: string, name: string) {
  fireEvent.click(screen.getByRole('button', { name: `添加到${parent}` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '新建文件夹' }));
  fireEvent.change(await screen.findByRole('textbox', { name: '文件夹名称' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

describe('主题资料文件树交互', () => {
  it('创建多层文件夹，各层支持导入且携带准确目标', async () => {
    const onImport = vi.fn();
    const { container } = render(<FolderHarness onImport={onImport} />);
    await createFolder('主题资料', '背景');
    await createFolder('背景', '报告');
    expect(screen.getByRole('button', { name: '文件夹：背景' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: '添加到报告' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: '新建文件夹' })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '导入资料' }));
    expect(onImport).toHaveBeenCalledWith(expect.any(String));
    expect(container.querySelector('button button')).toBeNull();
  });

  it('重命名、移动资料和删除文件夹后，资料及来源仍在上一层', async () => {
    const initial: TopicMaterials = { folders: [{ id: 'a', name: '背景', parentId: null }, { id: 'b', name: '报告', parentId: 'a' }], placements: {} };
    render(<FolderHarness initial={initial} />);
    fireEvent.click(screen.getByRole('button', { name: '文件夹操作：报告' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '重命名' }));
    fireEvent.change(await screen.findByRole('textbox', { name: '文件夹名称' }), { target: { value: '行业报告' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await selectAction('第一本', '移动到文件夹');
    fireEvent.click(await screen.findByRole('button', { name: '背景 / 行业报告' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const child = screen.getByRole('button', { name: '文件夹：行业报告' });
    fireEvent.click(child);
    await waitFor(() => expect(screen.queryByText('第一本')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '预览：来源' })).not.toBeInTheDocument();
    fireEvent.click(child);
    fireEvent.click(screen.getByRole('button', { name: '文件夹操作：行业报告' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除文件夹' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '删除文件夹' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '文件夹：行业报告' })).not.toBeInTheDocument();
    expect(screen.getByText('第一本')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '文件夹：背景' }));
    await waitFor(() => expect(screen.queryByText('第一本')).not.toBeInTheDocument());
  });

  it('引用的来源页继承书籍文件夹，显式移到根后保持在根', async () => {
    const initial: TopicMaterials = { folders: [{ id: 'a', name: '背景', parentId: null }], placements: { 'book:book-1': 'a' } };
    render(<FolderHarness initial={initial} />);
    await selectAction('来源', '移动到文件夹');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '主题资料' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '文件夹：背景' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '阅读《第一本》' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '预览：来源' })).toBeInTheDocument();
  });
});

function dragTo(source: HTMLElement, target: HTMLElement) {
  vi.stubGlobal('PointerEvent', MouseEvent);
  document.elementFromPoint = vi.fn(() => target);
  fireEvent.pointerDown(source, { button: 0, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(window, { clientX: 20, clientY: 20 });
  fireEvent.pointerUp(window);

}

const dragTree: TopicMaterials = {
  folders: [{ id: 'a', name: '背景', parentId: null }, { id: 'b', name: '报告', parentId: 'a' }, { id: 'c', name: '目标', parentId: null }],
  placements: { 'book:book-1': 'b' },
};

describe('主题资料拖拽', () => {
  it('单篇来源可移入折叠目标并自动展开，再移回根目录', () => {
    render(<FolderHarness initial={dragTree} />);
    const target = screen.getByRole('button', { name: '文件夹：目标' });
    fireEvent.click(target);
    dragTo(screen.getByRole('button', { name: '预览：来源' }), target);
    expect(target).toHaveAttribute('aria-expanded', 'true');
    expect(within(target.closest('li')!).getByText('来源')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: '文件夹：报告' }).closest('li')!).getByRole('button', { name: '阅读《第一本》' })).toBeInTheDocument();
    dragTo(screen.getByRole('button', { name: '预览：来源' }), screen.getByRole('button', { name: '主题资料' }));
    expect(within(target.closest('li')!).queryByText('来源')).not.toBeInTheDocument();
    expect(screen.getByText('来源')).toBeInTheDocument();
  });

  it('文件夹携带子文件夹与资料移入目标，也可移回根目录', () => {
    render(<FolderHarness initial={dragTree} />);
    const target = screen.getByRole('button', { name: '文件夹：目标' });
    dragTo(screen.getByRole('button', { name: '文件夹：背景' }), target);
    expect(within(target.closest('li')!).getByText('报告')).toBeInTheDocument();
    expect(within(target.closest('li')!).getByRole('button', { name: '阅读《第一本》' })).toBeInTheDocument();
    dragTo(screen.getByRole('button', { name: '文件夹：背景' }), screen.getByRole('button', { name: '主题资料' }));
    expect(within(target.closest('li')!).queryByText('报告')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '阅读《第一本》' })).toBeInTheDocument();
  });

  it('原书移动时来源页同行', () => {
    render(<FolderHarness initial={dragTree} />);
    const target = screen.getByRole('button', { name: '文件夹：目标' });
    dragTo(screen.getByRole('button', { name: '阅读《第一本》' }), target);
    expect(within(target.closest('li')!).getByRole('button', { name: '阅读《第一本》' })).toBeInTheDocument();
    expect(within(target.closest('li')!).getByText('来源')).toBeInTheDocument();
  });

  it('自身、后代、同名目标、相同目录及只读状态不触发保存；取消清除高亮', () => {
    const onChangeMaterials = vi.fn();
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'] });
    const materials = { ...dragTree, folders: [...dragTree.folders, { id: 'd', name: '背景', parentId: 'c' }] };
    const props = { ...baseProps(currentPage, indexWith([currentPage]), {}), materials, onChangeMaterials };
    const { rerender } = render(<TopicMaterialsRail {...props} />);
    const source = screen.getAllByRole('button', { name: '文件夹：背景' })[0];
    for (const target of [source, screen.getByRole('button', { name: '文件夹：报告' }), screen.getByRole('button', { name: '文件夹：目标' }), screen.getByRole('button', { name: '主题资料' })]) dragTo(source, target);
    expect(onChangeMaterials).not.toHaveBeenCalled();
    const target = screen.getByRole('button', { name: '文件夹：目标' });
    document.elementFromPoint = vi.fn(() => target);
    fireEvent.pointerDown(screen.getByRole('button', { name: '阅读《第一本》' }), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 20, clientY: 20 });
    expect(target).toHaveAttribute('data-drop-target', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(target).not.toHaveAttribute('data-drop-target');
    rerender(<TopicMaterialsRail {...props} disabled />);
    const book = screen.getByRole('button', { name: '阅读《第一本》' });
    expect(book).toHaveAttribute('draggable', 'false');
    dragTo(book, target);
    expect(onChangeMaterials).not.toHaveBeenCalled();
  });

  it('无原书行的书名组可移入嵌套文件夹并移回根目录', () => {
    const sourceA = page('sources/第一篇.md', 'source', '第一篇', { bookId: 'book-1' });
    const sourceB = page('sources/第二篇.md', 'source', '第二篇', { bookId: 'book-1' });
    const initial: TopicMaterials = {
      folders: [{ id: 'outer', name: '背景', parentId: null }, { id: 'inner', name: '报告', parentId: 'outer' }],
      placements: {},
    };
    render(<GroupHarness initial={initial} pages={[sourceA, sourceB]} />);

    expect(screen.queryByRole('button', { name: '阅读《第一本》' })).not.toBeInTheDocument();
    const group = screen.getByRole('button', { name: '书籍文件夹：第一本' });
    const inner = screen.getByRole('button', { name: '文件夹：报告' });
    dragTo(group, inner);
    expect(inner).toHaveAttribute('aria-expanded', 'true');
    expect(within(inner.closest('li')!).getByRole('button', { name: '书籍文件夹：第一本' })).toBeInTheDocument();
    expect(within(inner.closest('li')!).getByText('第一篇')).toBeInTheDocument();
    expect(within(inner.closest('li')!).getByText('第二篇')).toBeInTheDocument();

    dragTo(screen.getByRole('button', { name: '书籍文件夹：第一本' }), screen.getByRole('button', { name: '主题资料' }));
    expect(screen.getByRole('button', { name: '书籍文件夹：第一本' })).toBeInTheDocument();
    expect(screen.getByText('第一篇')).toBeInTheDocument();
    expect(screen.getByText('第二篇')).toBeInTheDocument();
  });

  it('整组只移动当前 parentId 的同书资料，其他目录不受影响', () => {
    const sourceA = page('sources/第一篇.md', 'source', '第一篇', { bookId: 'book-1' });
    const sourceB = page('sources/第二篇.md', 'source', '第二篇', { bookId: 'book-1' });
    const initial: TopicMaterials = {
      folders: [{ id: 'a', name: '甲目录', parentId: null }, { id: 'b', name: '乙目录', parentId: null }, { id: 'c', name: '目标', parentId: null }],
      placements: { 'wiki:sources/第一篇.md': 'a', 'wiki:sources/第二篇.md': 'b' },
    };
    render(<GroupHarness initial={initial} pages={[sourceA, sourceB]} />);
    const sourceGroup = within(screen.getByRole('button', { name: '文件夹：甲目录' }).closest('li')!).getByRole('button', { name: '书籍文件夹：第一本' });
    const target = screen.getByRole('button', { name: '文件夹：目标' });
    dragTo(sourceGroup, target);

    expect(within(target.closest('li')!).getByText('第一篇')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: '文件夹：乙目录' }).closest('li')!).getByText('第二篇')).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: '文件夹：乙目录' }).closest('li')!).queryByText('第一篇')).not.toBeInTheDocument();
  });

  it('目标已有同书组时合并资料且不复制，拖到原目录不保存', () => {
    const sourceA = page('sources/第一篇.md', 'source', '第一篇', { bookId: 'book-1' });
    const sourceB = page('sources/第二篇.md', 'source', '第二篇', { bookId: 'book-1' });
    const onChangeMaterials = vi.fn();
    const initial: TopicMaterials = {
      folders: [{ id: 'a', name: '甲目录', parentId: null }, { id: 'b', name: '乙目录', parentId: null }],
      placements: { 'wiki:sources/第一篇.md': 'a', 'wiki:sources/第二篇.md': 'b' },
    };
    render(<GroupHarness initial={initial} pages={[sourceA, sourceB]} onChangeMaterials={onChangeMaterials} />);
    const firstGroup = within(screen.getByRole('button', { name: '文件夹：甲目录' }).closest('li')!).getByRole('button', { name: '书籍文件夹：第一本' });
    dragTo(firstGroup, screen.getByRole('button', { name: '文件夹：甲目录' }));
    expect(onChangeMaterials).not.toHaveBeenCalled();

    const firstGroupAgain = within(screen.getByRole('button', { name: '文件夹：甲目录' }).closest('li')!).getByRole('button', { name: '书籍文件夹：第一本' });
    dragTo(firstGroupAgain, screen.getByRole('button', { name: '文件夹：乙目录' }));
    const target = screen.getByRole('button', { name: '文件夹：乙目录' }).closest('li')!;
    expect(screen.getAllByRole('button', { name: '书籍文件夹：第一本' })).toHaveLength(1);
    expect(within(target).getAllByText('第一篇')).toHaveLength(1);
    expect(within(target).getAllByText('第二篇')).toHaveLength(1);
    expect(onChangeMaterials).toHaveBeenLastCalledWith({ ...initial, placements: { 'wiki:sources/第一篇.md': 'b', 'wiki:sources/第二篇.md': 'b' } });
  });
});
