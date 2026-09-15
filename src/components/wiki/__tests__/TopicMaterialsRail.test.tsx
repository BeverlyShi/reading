/**
 * TopicMaterialsRail.test.tsx — 主题工作区左栏资料树：工作台组、资料组（计数、「+」菜单）、资料节点展开
 * （也在 / 原文 / 内容总结 / 概念 / 实体、共享人数）、资料「⋯」菜单、文件夹对话框与拖动归位。
 */
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { emptyRelations } from '@/services/wiki/frontmatter';
import { EMPTY_TOPIC_MATERIALS, type TopicMaterials } from '@/services/wiki/topicMaterials';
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

function book(id: string, title: string): Book {
  return { id, filePath: `/${id}.epub`, title, author: '作者', language: 'zh', format: 'epub', createdAt: 1 };
}

const TOPIC = 'questions/topic.md';
const OTHER = 'questions/另一个主题的标题比较长.md';

/** 主题：显式关联 book-1、正文引用 book-2；另一个主题也收了 book-1；book-1 有内容总结、摘录、概念、实体；一篇产出链回主题 */
function fixture(topicOverrides: Partial<WikiPage> = {}) {
  const concept = page('concepts/共享概念.md', 'concept', '共享概念');
  const entity = page('entities/某个人.md', 'entity', '某个人');
  const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1', outLinks: [concept.rel, entity.rel] });
  const excerpt = page('excerpts/第一本.md', 'excerpt', '第一本', { bookId: 'book-1' });
  const topic = page(TOPIC, 'question', '主题', { bookIds: ['book-1'], linkNames: ['book:book-2'], ...topicOverrides });
  const other = page(OTHER, 'question', '另一个主题的标题比较长', { bookIds: ['book-1'] });
  const output = page('输出/稿一.md', 'output', '稿一', { outLinks: [TOPIC] });
  const index = emptyWikiIndex();
  for (const current of [topic, other, source, excerpt, concept, entity, output]) {
    index.byRel.set(current.rel, current);
    index.byType[current.type].push(current);
  }
  index.bookIdToSources.set('book-1', [source.rel]);
  index.bookIdToSource.set('book-1', source.rel);
  index.bookIdToExcerpts.set('book-1', [excerpt.rel]);
  index.backlinks.set(TOPIC, [output.rel]);
  return { topic, index, source, excerpt, concept, entity };
}

type RailProps = React.ComponentProps<typeof TopicMaterialsRail>;

function renderRail(overrides: Partial<RailProps> = {}, index?: WikiIndex, topic?: WikiPage) {
  const base = fixture();
  const props: RailProps = {
    page: topic ?? base.topic,
    index: index ?? base.index,
    onOpenPage: vi.fn(),
    onOpenNote: vi.fn(),
    onNewOutput: vi.fn(),
    onAddExisting: vi.fn(),
    onImport: vi.fn(),
    onInsertLink: vi.fn(),
    onOpenMaterialFullScreen: vi.fn(),
    onOpenTopic: vi.fn(),
    onRemoveBook: vi.fn(),
    ...overrides,
  };
  const view = render(<TopicMaterialsRail {...props} />);
  return { props, view };
}

const material = (title: string) => screen.getByRole('group', { name: title });
const materialsGroup = () => document.querySelector<HTMLElement>('[data-materials-group]')!;

async function pickFromMenu(trigger: string, item: string) {
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
}

beforeEach(() => {
  state.books = [book('book-1', '第一本'), book('book-2', '第二本')];
});

describe('工作台组', () => {
  it('研究笔记行显示主题名（悬停看全名）、各产出、新建产出；研究笔记在看主标签时高亮', () => {
    const { props, view } = renderRail({ focusedRel: null });
    const note = screen.getByRole('button', { name: '主题' });
    expect(note).toHaveAttribute('title', '主题');
    expect(note).toHaveAttribute('aria-current', 'page');
    fireEvent.click(note);
    expect(props.onOpenNote).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '稿一' }));
    expect(props.onOpenPage).toHaveBeenCalledWith('输出/稿一.md');
    fireEvent.click(screen.getByRole('button', { name: '新建产出' }));
    expect(props.onNewOutput).toHaveBeenCalledOnce();

    view.rerender(<TopicMaterialsRail {...props} focusedRel="输出/稿一.md" />);
    expect(screen.getByRole('button', { name: '主题' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: '稿一' })).toHaveAttribute('aria-current', 'page');
  });

  it('主题改名后研究笔记行跟着变', () => {
    const { props, view } = renderRail();
    view.rerender(<TopicMaterialsRail {...props} page={{ ...props.page, title: '改过名的主题' }} />);
    expect(screen.getByRole('button', { name: '改过名的主题' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '主题' })).not.toBeInTheDocument();
  });

  it('产出行「⋯」：重命名、分隔线、删除，都交给调用方；不给删除研究笔记回调时研究笔记行没有「⋯」；两个回调都不给就不出', async () => {
    const onRenameOutput = vi.fn();
    const onDeleteOutput = vi.fn();
    const { props, view } = renderRail({ onRenameOutput, onDeleteOutput });
    expect(screen.getAllByRole('button', { name: /^产出操作：/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '产出操作：稿一' }));
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['重命名', '删除']);
    expect(within(menu).getAllByRole('separator')).toHaveLength(1);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '重命名' }));
    expect(onRenameOutput).toHaveBeenCalledWith(expect.objectContaining({ rel: '输出/稿一.md', title: '稿一' }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '产出操作：稿一' }));
    menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除' }));
    expect(onDeleteOutput).toHaveBeenCalledWith(expect.objectContaining({ rel: '输出/稿一.md', title: '稿一' }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    view.rerender(<TopicMaterialsRail {...props} onRenameOutput={undefined} />);
    fireEvent.click(screen.getByRole('button', { name: '产出操作：稿一' }));
    menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['删除']);
    expect(within(menu).queryByRole('separator')).not.toBeInTheDocument();
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    view.rerender(<TopicMaterialsRail {...props} onRenameOutput={undefined} onDeleteOutput={undefined} />);
    expect(screen.queryByRole('button', { name: /^产出操作：/ })).not.toBeInTheDocument();
  });
});

describe('工作台组 · 研究笔记删除与新建', () => {
  it('研究笔记行「⋯」只有「删除」，交给调用方；点行本身仍是回研究笔记', async () => {
    const onDeleteNote = vi.fn();
    const { props } = renderRail({ onDeleteNote });
    fireEvent.click(screen.getByRole('button', { name: '研究笔记操作：主题' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['删除']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除' }));
    expect(onDeleteNote).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '主题' }));
    expect(props.onOpenNote).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '新建研究笔记' })).not.toBeInTheDocument();
  });

  it('研究笔记已删：没有研究笔记行，工作台第一行是「+ 新建研究笔记」；不给回调时置灰', () => {
    const base = fixture({ noResearchNote: true });
    const onNewNote = vi.fn();
    const { view, props } = renderRail({ onNewNote, onDeleteNote: vi.fn() }, base.index, base.topic);
    expect(screen.queryByRole('button', { name: '主题' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^研究笔记操作：/ })).not.toBeInTheDocument();
    const add = screen.getByRole('button', { name: '新建研究笔记' });
    const workbench = screen.getByRole('region', { name: '主题资料' }).querySelectorAll('button');
    expect(workbench[0]).toBe(add);
    fireEvent.click(add);
    expect(onNewNote).toHaveBeenCalledOnce();

    view.rerender(<TopicMaterialsRail {...props} onNewNote={undefined} />);
    expect(screen.getByRole('button', { name: '新建研究笔记' })).toBeDisabled();
  });
});

describe('资料组', () => {
  it('计数 = 显式关联并上正文引用；在多个主题里的资料带总人数', () => {
    renderRail();
    expect(materialsGroup()).toHaveTextContent('资料2');
    expect(within(material('第一本')).getByTitle('同时在 2 个主题里')).toHaveTextContent('2');
    expect(within(material('第二本')).queryByTitle(/个主题里/)).not.toBeInTheDocument();
  });

  it('「+」菜单三项：添加已有资料… / 导入新资料 / 新建文件夹', async () => {
    const { props } = renderRail({ onChangeMaterials: vi.fn() });
    await pickFromMenu('添加资料', '添加已有资料…');
    expect(props.onAddExisting).toHaveBeenCalledOnce();
    await pickFromMenu('添加资料', '导入新资料');
    expect(props.onImport).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: '添加资料' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '新建文件夹' }));
    expect(await screen.findByRole('dialog', { name: '新建文件夹' })).toBeInTheDocument();
  });

  it('资料节点默认收起；展开依次是「也在」、原文、内容总结、摘录、概念、实体，点了开标签', () => {
    const { props } = renderRail();
    const node = screen.getByRole('button', { name: '资料：第一本' });
    expect(node).toHaveAttribute('aria-expanded', 'false');
    expect(within(material('第一本')).queryByRole('button', { name: '原文' })).not.toBeInTheDocument();
    fireEvent.click(node);
    expect(node).toHaveAttribute('aria-expanded', 'true');

    const group = within(material('第一本'));
    expect(group.getByText(/也在：/)).toBeInTheDocument();
    const also = group.getByRole('button', { name: '另一个主题的标题比较…' });
    expect(also).toHaveAttribute('title', '另一个主题的标题比较长');
    fireEvent.click(also);
    expect(props.onOpenTopic).toHaveBeenCalledWith(OTHER);

    const labels = group.getAllByRole('button').map(button => button.textContent);
    expect(labels.slice(2)).toEqual(['另一个主题的标题比较…', '原文', '内容总结', '摘录', '概念 · 共享概念2', '实体 · 某个人2']);
    expect(group.getByRole('button', { name: /^概念 · 共享概念/ })).toContainElement(group.getAllByTitle('2 个主题在用这页')[0]);

    fireEvent.click(group.getByRole('button', { name: '原文' }));
    expect(props.onOpenPage).toHaveBeenCalledWith('book:book-1');
    fireEvent.click(group.getByRole('button', { name: '内容总结' }));
    expect(props.onOpenPage).toHaveBeenLastCalledWith('sources/来源.md');
    fireEvent.click(group.getByRole('button', { name: /^实体 · 某个人/ }));
    expect(props.onOpenPage).toHaveBeenCalledWith('entities/某个人.md', { readOnly: true });
  });

  it('只在本主题、没有内容总结的资料：不出「也在」，内容总结置灰写「未收录」', () => {
    renderRail();
    fireEvent.click(screen.getByRole('button', { name: '资料：第二本' }));
    const group = within(material('第二本'));
    expect(group.queryByText(/也在：/)).not.toBeInTheDocument();
    expect(group.getByRole('button', { name: '内容总结 · 未收录' })).toBeDisabled();
  });

  it('当前标签对应的子节点高亮', () => {
    renderRail({ focusedRel: 'book:book-1' });
    fireEvent.click(screen.getByRole('button', { name: '资料：第一本' }));
    expect(within(material('第一本')).getByRole('button', { name: '原文' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '主题' })).not.toHaveAttribute('aria-current');
  });

  it('「⋯」菜单：打开原文 / 整屏阅读 / 引用到文章 / 移到文件夹… / 从本主题移出，底部说明删除资料去哪做', async () => {
    const { props } = renderRail();
    fireEvent.click(screen.getByRole('button', { name: '资料操作：第一本' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '打开原文', '整屏阅读（看它在哪些主题）', '引用到文章', '移到文件夹…', '从本主题移出',
    ]);
    expect(menu).toHaveTextContent('删除资料只能在「全部资料」里做');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    await pickFromMenu('资料操作：第一本', '打开原文');
    expect(props.onOpenPage).toHaveBeenCalledWith('book:book-1');
    await pickFromMenu('资料操作：第一本', '整屏阅读（看它在哪些主题）');
    expect(props.onOpenMaterialFullScreen).toHaveBeenCalledWith('book-1');
    await pickFromMenu('资料操作：第一本', '引用到文章');
    expect(props.onInsertLink).toHaveBeenCalledWith('book:book-1');
    await pickFromMenu('资料操作：第二本', '从本主题移出');
    expect(props.onRemoveBook).toHaveBeenCalledWith('book-2');
  });

  it('书库里已经没有的资料：标题写明不可用，打开原文禁用', async () => {
    state.books = [book('book-2', '第二本')];
    renderRail();
    const title = '原书已不可用（book-1）';
    expect(screen.getByRole('button', { name: `资料：${title}` })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `资料操作：${title}` }));
    expect(await screen.findByRole('menuitem', { name: '打开原文' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('只读（审查锁定）时移出与文件夹整理不可用', async () => {
    renderRail({ disabled: true, onChangeMaterials: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: '资料操作：第一本' }));
    expect(await screen.findByRole('menuitem', { name: '从本主题移出' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: '移到文件夹…' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('没有资料时给提示', () => {
    const base = fixture({ bookIds: [], linkNames: [] });
    renderRail({}, base.index, base.topic);
    expect(materialsGroup()).toHaveTextContent('资料0');
    expect(screen.getByText('还没有资料。可以从未归类里挑，或者直接导入。')).toBeInTheDocument();
  });
});

function FolderHarness({ initial = EMPTY_TOPIC_MATERIALS, onChange }: { initial?: TopicMaterials; onChange?: (next: TopicMaterials) => void }) {
  const [materials, setMaterials] = useState(initial);
  const base = fixture();
  return <TopicMaterialsRail
    page={base.topic}
    index={base.index}
    onOpenPage={vi.fn()}
    onImport={vi.fn()}
    materials={materials}
    onChangeMaterials={next => { setMaterials(next); onChange?.(next); }}
  />;
}

async function createFolder(trigger: string, name: string) {
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  fireEvent.click(await screen.findByRole('menuitem', { name: '新建文件夹' }));
  fireEvent.change(await screen.findByRole('textbox', { name: '文件夹名称' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

describe('资料文件夹', () => {
  it('新建文件夹与子文件夹；移到文件夹后计数跟着变，文件夹可折叠', async () => {
    render(<FolderHarness />);
    await createFolder('添加资料', '背景');
    await createFolder('添加到背景', '报告');
    const folder = screen.getByRole('button', { name: '文件夹：背景' });
    expect(folder).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByRole('group', { name: '背景' })).getByRole('button', { name: '文件夹：报告' })).toBeInTheDocument();

    await pickFromMenu('资料操作：第一本', '移到文件夹…');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '背景' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const inFolder = within(screen.getByRole('group', { name: '背景' }));
    expect(inFolder.getByRole('button', { name: '资料：第一本' })).toBeInTheDocument();
    expect(folder).toHaveTextContent('背景1');

    fireEvent.click(folder);
    expect(screen.queryByRole('button', { name: '资料：第一本' })).not.toBeInTheDocument();
    expect(materialsGroup()).toHaveTextContent('资料2');
  });

  it('重命名与删除文件夹：删除后资料回到上一层', async () => {
    const initial: TopicMaterials = { folders: [{ id: 'a', name: '背景', parentId: null }], placements: { 'book:book-1': 'a' } };
    render(<FolderHarness initial={initial} />);
    await pickFromMenu('文件夹操作：背景', '重命名');
    fireEvent.change(await screen.findByRole('textbox', { name: '文件夹名称' }), { target: { value: '行业背景' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '文件夹：行业背景' })).toBeInTheDocument();

    await pickFromMenu('文件夹操作：行业背景', '删除文件夹');
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '删除文件夹' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '文件夹：行业背景' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '资料：第一本' })).toBeInTheDocument();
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

describe('文件夹两层限制', () => {
  it('一级文件夹的「+」能新建文件夹，二级文件夹的「+」只剩导入资料', async () => {
    render(<FolderHarness initial={dragTree} />);
    fireEvent.click(screen.getByRole('button', { name: '添加到背景' }));
    expect(await screen.findByRole('menuitem', { name: '新建文件夹' })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: '新建文件夹' })).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '添加到报告' }));
    expect(await screen.findByRole('menuitem', { name: '导入资料' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '新建文件夹' })).not.toBeInTheDocument();
  });
});

describe('资料拖动归位', () => {
  it('资料拖进折叠的文件夹后自动展开，拖到「资料」组标题回根目录', () => {
    render(<FolderHarness initial={dragTree} />);
    const target = screen.getByRole('button', { name: '文件夹：目标' });
    fireEvent.click(target);
    dragTo(screen.getByRole('button', { name: '资料：第一本' }), target);
    expect(target).toHaveAttribute('aria-expanded', 'true');
    expect(within(screen.getByRole('group', { name: '目标' })).getByRole('button', { name: '资料：第一本' })).toBeInTheDocument();

    dragTo(screen.getByRole('button', { name: '资料：第一本' }), materialsGroup());
    expect(within(screen.getByRole('group', { name: '目标' })).queryByRole('button', { name: '资料：第一本' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '资料：第一本' })).toBeInTheDocument();
  });

  it('二级文件夹连同里面的资料一起移到另一个一级文件夹下', () => {
    render(<FolderHarness initial={dragTree} />);
    dragTo(screen.getByRole('button', { name: '文件夹：报告' }), screen.getByRole('button', { name: '文件夹：目标' }));
    const target = within(screen.getByRole('group', { name: '目标' }));
    expect(target.getByRole('button', { name: '文件夹：报告' })).toBeInTheDocument();
    expect(target.getByRole('button', { name: '资料：第一本' })).toBeInTheDocument();
  });

  it('不许移成第三层：带子文件夹的一级文件夹拖进别的文件夹、任何文件夹拖进二级文件夹都不保存', () => {
    const onChange = vi.fn();
    render(<FolderHarness initial={dragTree} onChange={onChange} />);
    dragTo(screen.getByRole('button', { name: '文件夹：背景' }), screen.getByRole('button', { name: '文件夹：目标' }));
    dragTo(screen.getByRole('button', { name: '文件夹：目标' }), screen.getByRole('button', { name: '文件夹：报告' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('文件夹最多两层');

    dragTo(screen.getByRole('button', { name: '文件夹：目标' }), screen.getByRole('button', { name: '文件夹：背景' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole('group', { name: '背景' })).getByRole('button', { name: '文件夹：目标' })).toBeInTheDocument();
  });

  it('拖到自身、后代、原目录不保存；只读时拖不动', () => {
    const onChange = vi.fn();
    const base = fixture();
    const props = { page: base.topic, index: base.index, onOpenPage: vi.fn(), materials: dragTree, onChangeMaterials: onChange };
    const { rerender } = render(<TopicMaterialsRail {...props} />);
    const folder = screen.getByRole('button', { name: '文件夹：背景' });
    dragTo(folder, folder);
    dragTo(folder, screen.getByRole('button', { name: '文件夹：报告' }));
    dragTo(screen.getByRole('button', { name: '资料：第一本' }), screen.getByRole('button', { name: '文件夹：报告' }));
    expect(onChange).not.toHaveBeenCalled();

    rerender(<TopicMaterialsRail {...props} disabled />);
    dragTo(screen.getByRole('button', { name: '资料：第一本' }), screen.getByRole('button', { name: '文件夹：目标' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('用户自建入口', () => {
  const callbacks = () => ({ onNewSummary: vi.fn(), onNewKnowledge: vi.fn() });

  it('没传回调：灰行仍禁用，没有「新建…」，「⋯」里没有新增项', async () => {
    renderRail();
    fireEvent.click(screen.getByRole('button', { name: '资料：第二本' }));
    expect(within(material('第二本')).getByRole('button', { name: '内容总结 · 未收录' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '新建…' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '资料操作：第二本' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: '写内容总结' })).not.toBeInTheDocument();
    expect(within(menu).getAllByRole('separator')).toHaveLength(1);
  });

  it('没有内容总结的灰行可点「＋ 写一篇」，调用 onNewSummary', () => {
    const { props } = renderRail(callbacks());
    fireEvent.click(screen.getByRole('button', { name: '资料：第二本' }));
    const row = within(material('第二本')).getByRole('button', { name: /^内容总结 · 未收录/ });
    expect(row).toBeEnabled();
    expect(row).toHaveTextContent('写一篇');
    expect(row).toHaveAttribute('title', '写一篇内容总结，名字默认用资料标题');
    fireEvent.click(row);
    expect(props.onNewSummary).toHaveBeenCalledWith('book-2');
  });

  it('内容总结行可编辑打开；内容总结、摘录、概念、实体行带 data-tree-rel', () => {
    const { props, source, excerpt, concept, entity } = { ...renderRail(callbacks()), ...fixture() };
    fireEvent.click(screen.getByRole('button', { name: '资料：第一本' }));
    const group = within(material('第一本'));
    const summary = group.getByRole('button', { name: '内容总结' });
    expect(summary).toHaveAttribute('data-tree-rel', source.rel);
    fireEvent.click(summary);
    expect(props.onOpenPage).toHaveBeenLastCalledWith(source.rel);
    const excerptRow = group.getByRole('button', { name: '摘录' });
    expect(excerptRow).toHaveAttribute('data-tree-rel', excerpt.rel);
    fireEvent.click(excerptRow);
    expect(props.onOpenPage).toHaveBeenLastCalledWith(excerpt.rel);
    expect(group.getByRole('button', { name: /^概念 · 共享概念/ })).toHaveAttribute('data-tree-rel', concept.rel);
    expect(group.getByRole('button', { name: /^实体 · 某个人/ })).toHaveAttribute('data-tree-rel', entity.rel);
  });

  it('「＋ 新建…」下拉：小标题、已有内容总结时「内容总结」禁用写「已有」；概念… / 实体… 交给 onNewKnowledge', async () => {
    const { props } = renderRail(callbacks());
    fireEvent.click(screen.getByRole('button', { name: '资料：第一本' }));
    const trigger = within(material('第一本')).getByRole('button', { name: '新建…' });
    expect(trigger).toHaveAttribute('title', '在这份资料下新建内容总结、概念或实体');
    fireEvent.click(trigger);
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent('新建到这份资料下');
    const summary = within(menu).getByRole('menuitem', { name: /^内容总结/ });
    expect(summary).toHaveAttribute('aria-disabled', 'true');
    expect(summary).toHaveTextContent('已有');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['内容总结已有', '概念…', '实体…']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '实体…' }));
    expect(props.onNewKnowledge).toHaveBeenCalledWith('entity', 'book-1');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '资料：第二本' }));
    fireEvent.click(within(material('第二本')).getByRole('button', { name: '新建…' }));
    const second = await screen.findByRole('menu');
    const enabled = within(second).getByRole('menuitem', { name: '内容总结' });
    expect(enabled).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(enabled);
    expect(props.onNewSummary).toHaveBeenCalledWith('book-2');
  });

  it('只传 onNewKnowledge：下拉里没有「内容总结」', async () => {
    renderRail({ onNewKnowledge: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: '资料：第二本' }));
    fireEvent.click(within(material('第二本')).getByRole('button', { name: '新建…' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['概念…', '实体…']);
  });

  it('「⋯」菜单：移到文件夹… 之后分隔 + 写内容总结 / 新建概念… / 新建实体…，再分隔 + 从本主题移出；从这里触发先展开资料', async () => {
    const { props } = renderRail(callbacks());
    fireEvent.click(screen.getByRole('button', { name: '资料操作：第二本' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '打开原文', '整屏阅读（看它在哪些主题）', '引用到文章', '移到文件夹…', '写内容总结', '新建概念…', '新建实体…', '从本主题移出',
    ]);
    expect(within(menu).getAllByRole('separator')).toHaveLength(2);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '新建概念…' }));
    expect(props.onNewKnowledge).toHaveBeenCalledWith('concept', 'book-2');
    expect(screen.getByRole('button', { name: '资料：第二本' })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    await pickFromMenu('资料操作：第二本', '写内容总结');
    expect(props.onNewSummary).toHaveBeenCalledWith('book-2');

    fireEvent.click(screen.getByRole('button', { name: '资料操作：第一本' }));
    const first = await screen.findByRole('menu');
    expect(within(first).queryByRole('menuitem', { name: '写内容总结' })).not.toBeInTheDocument();
    expect(within(first).getByRole('menuitem', { name: '新建实体…' })).toBeInTheDocument();
  });

  it('三项都不出时不留两条连着的分隔线', async () => {
    renderRail({ onNewSummary: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: '资料操作：第一本' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('separator')).toHaveLength(1);
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '打开原文', '整屏阅读（看它在哪些主题）', '引用到文章', '移到文件夹…', '从本主题移出',
    ]);
  });

  it('资料不可用时不出自建项，灰行保持禁用', async () => {
    state.books = [book('book-1', '第一本')];
    renderRail(callbacks());
    const title = '原书已不可用（book-2）';
    fireEvent.click(screen.getByRole('button', { name: `资料：${title}` }));
    expect(within(material(title)).getByRole('button', { name: '内容总结 · 未收录' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: `资料操作：${title}` }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /新建|写内容总结/ })).not.toBeInTheDocument();
  });
});
