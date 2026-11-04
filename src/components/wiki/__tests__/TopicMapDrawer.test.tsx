import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { updateWikiIndexPage, type WikiIndex } from '@/services/wiki/wikiIndex';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { TopicHome, TopicMapDrawer, TopicMapList } from '../TopicMapDrawer';
import { DURATION, FILES, NOTE, OTHER_TOPIC, RATE, SGOV, TOPIC, fixtureBooks, fixtureGraph, fixtureIndex } from './topicListingFixture';

const store = vi.hoisted(() => ({ books: [] as unknown[] }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (state: { books: typeof store.books }) => unknown) => selector({ books: store.books }),
}));

beforeEach(() => {
  store.books = fixtureBooks();
  useWikiIndexStore.setState({ reviewStates: new Map() });
});

const makeHandlers = () => ({
  onOpenPage: vi.fn(), onAddExisting: vi.fn(), onImport: vi.fn(), onOpenMaterialFullScreen: vi.fn(),
  onRemoveBook: vi.fn(),
});

function listElement(index: WikiIndex, focusedRel: string | null, handlers: ReturnType<typeof makeHandlers>, extra: Partial<React.ComponentProps<typeof TopicMapList>> = {}) {
  return <TopicMapList topic={index.byRel.get(TOPIC)!} graph={fixtureGraph(index)} index={index} focusedRel={focusedRel} {...handlers} {...extra} />;
}

function renderList(index: WikiIndex, focusedRel: string | null, extra: Partial<React.ComponentProps<typeof TopicMapList>> = {}) {
  const handlers = makeHandlers();
  const view = render(listElement(index, focusedRel, handlers, extra));
  return { handlers, rerender: (next: WikiIndex, focus = focusedRel) => view.rerender(listElement(next, focus, handlers, extra)) };
}

/** 一组里各行：标题与右侧小字（缩进的卫星行一并按出现顺序） */
const rows = (section: HTMLElement) => [...section.querySelectorAll('[data-row], [data-material]')]
  .map(row => row.querySelector('button')?.textContent ?? row.textContent);
const members = () => screen.getByRole('region', { name: '本主题 · 美债' });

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
  it('待审查小点：store 里该页 dirty 的行出小点，clean 的不出', async () => {
    const index = await fixtureIndex();
    useWikiIndexStore.setState({ reviewStates: new Map<string, PageReviewState>([[NOTE, 'dirty'], [DURATION, 'clean']]) });
    renderList(index, null);
    const dots = within(members()).getAllByLabelText('有 AI 改动待确认');
    expect(dots).toHaveLength(1);
    expect(dots[0].closest('button')?.textContent).toContain('入门笔记');
    expect(within(members()).getByRole('button', { name: /久期/ }).querySelector('[aria-label="有 AI 改动待确认"]')).toBeNull();
  });

  it('固定列当前主题：组 1 是区域里的全部内容，原文下缩进摘录；组末添加 / 导入', async () => {
    const index = await fixtureIndex();
    const { handlers } = renderList(index, null);
    expect(rows(members())).toEqual([
      'SGOV 说明书原文', '收益率推文原文', '一段话摘录', '收益率摘抄摘录',
      '入门笔记总结', 'SGOV 操作总结', '久期概念', '美联储实体',
    ]);
    // 多主题共用的概念不在本主题里
    expect(within(members()).queryByText('利率')).toBeNull();
    fireEvent.click(within(members()).getByRole('button', { name: '添加资料' }));
    fireEvent.click(within(members()).getByRole('button', { name: '导入' }));
    expect(handlers.onAddExisting).toHaveBeenCalledOnce();
    expect(handlers.onImport).toHaveBeenCalledOnce();
    // 旧的三种切换与「还没引用的资料」都没了
    expect(screen.queryByRole('region', { name: '本主题的资料' })).toBeNull();
    expect(screen.queryByRole('region', { name: '还没引用的资料' })).toBeNull();
  });

  it('「本篇引用」随焦点页变：总结标签标出它引用的；原文标签与主题概览不标', async () => {
    const index = await fixtureIndex();
    const { rerender } = renderList(index, NOTE);
    const cited = () => rows(members()).filter(text => text?.includes('本篇引用'));
    expect(cited()).toEqual(['收益率推文本篇引用 · 原文', '收益率摘抄本篇引用 · 摘录', '久期本篇引用 · 概念']);
    rerender(index, SGOV);
    expect(cited()).toEqual(['SGOV 说明书本篇引用 · 原文', '久期本篇引用 · 概念']);
    rerender(index, 'book:b1');
    expect(cited()).toEqual([]);
    rerender(index, null);
    expect(cited()).toEqual([]);
  });

  it('框外按区域分组：组名=区域名（主题本身被引用标「被引用」），行里只写类型，没区域的进「其他」；点行在标签里开、点组名开主题', async () => {
    const index = await fixtureIndex();
    const { handlers } = renderList(index, null);
    expect(screen.getAllByRole('region').map(region => region.getAttribute('aria-label'))).toEqual(['本主题 · 美债', '外部主题', '其他']);
    const ext = screen.getByRole('region', { name: '外部主题' });
    expect(rows(ext)).toEqual(['外部书原文', '别的总结总结', '外面摘录摘录']);
    expect(rows(screen.getByRole('region', { name: '其他' }))).toEqual(['利率概念']);
    fireEvent.click(within(ext).getByRole('button', { name: /^外部书/ }));
    expect(handlers.onOpenPage).toHaveBeenLastCalledWith('book:b5');
    fireEvent.click(within(ext).getByRole('button', { name: '外部主题被引用' }));
    expect(handlers.onOpenPage).toHaveBeenLastCalledWith(OTHER_TOPIC);
    fireEvent.click(within(members()).getByRole('button', { name: /^入门笔记/ }));
    expect(handlers.onOpenPage).toHaveBeenLastCalledWith(NOTE);
    fireEvent.click(within(members()).getByRole('button', { name: '资料：收益率推文' }));
    expect(handlers.onOpenPage).toHaveBeenLastCalledWith('book:b1');
  });

  it('当前这篇浅底标「本页」', async () => {
    const index = await fixtureIndex();
    renderList(index, NOTE);
    const current = within(members()).getByRole('button', { current: 'page' });
    expect(current.textContent).toBe('入门笔记本页');
  });

  it('索引里新增一条链接：框外立即多出那块区域的一组；删掉又没了', async () => {
    const index = await fixtureIndex({
      [TOPIC]: ['---\nbook_ids: [b1]\n---\n\n正文\n', 1],
      [NOTE]: ['---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]]\n', 2],
      [RATE]: FILES[RATE],
    });
    const { rerender } = renderList(index, NOTE);
    expect(screen.getAllByRole('region')).toHaveLength(1);
    const linkedIndex = updateWikiIndexPage(index, NOTE, '---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]] [[利率]]\n', 3);
    rerender(linkedIndex);
    // 没主题的概念被本主题的总结链到也只是引用：不进框里，落在「其他」
    expect(rows(members())).not.toContain('利率本篇引用 · 概念');
    expect(rows(screen.getByRole('region', { name: '其他' }))).toEqual(['利率概念']);
    const outside = updateWikiIndexPage(linkedIndex, NOTE, '---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]] [[外部书摘]]\n', 4);
    const withOther = updateWikiIndexPage(outside, 'questions/别处.md', '---\nbook_ids: [b5]\n---\n\n正文\n', 1);
    rerender(updateWikiIndexPage(withOther, 'excerpts/外部书摘.md', '---\nbook_id: b5\n---\n\n一段\n', 1));
    expect(rows(screen.getByRole('region', { name: '别处' }))).toEqual(['外部书摘摘录']);
    rerender(updateWikiIndexPage(withOther, NOTE, '---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]]\n', 5));
    expect(screen.queryByRole('region', { name: '别处' })).toBeNull();
  });

  it('主题里什么都没有：只剩组名行和添加 / 导入两个按钮，不写占位', async () => {
    const index = await fixtureIndex({ [TOPIC]: ['正文\n', 1] });
    renderList(index, null);
    expect(within(members()).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['添加资料', '导入']);
    expect(screen.getAllByRole('region')).toHaveLength(1);
    expect(screen.queryByText(/还没有/)).toBeNull();
  });

  it('只读时添加 / 导入照样在，只是点不了', async () => {
    const index = await fixtureIndex();
    renderList(index, null, { disabled: true });
    expect(within(members()).getByRole('button', { name: '添加资料' })).toBeDisabled();
    expect(within(members()).getByRole('button', { name: '导入' })).toBeDisabled();
  });

  it('原文行「⋯」：打开原文、整屏阅读、从本主题移出各走各的回调（不再有新建概念 / 实体）', async () => {
    const index = await fixtureIndex();
    const { handlers } = renderList(index, null);
    const open = async () => {
      fireEvent.click(screen.getByRole('button', { name: '资料操作：SGOV 说明书' }));
      return screen.findByRole('menu');
    };
    let menu = await open();
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['打开原文', '整屏阅读', '移出本主题']);
    const pick = async (name: string) => {
      fireEvent.click(within(menu).getByRole('menuitem', { name }));
      menu = await open();
    };
    await pick('打开原文');
    await pick('整屏阅读');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '移出本主题' }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith('book:b2');
    expect(handlers.onOpenMaterialFullScreen).toHaveBeenCalledWith('b2');
    expect(handlers.onRemoveBook).toHaveBeenCalledWith('b2');
  });

  it('总结 / 概念行「⋯」：移到其他主题…（原地换成选主题）/ 删除', async () => {
    const index = await fixtureIndex();
    const onMovePage = vi.fn();
    const onDeletePage = vi.fn();
    renderList(index, null, { onMovePage, onDeletePage });
    const note = index.byType.output.find(page => page.title === '入门笔记')!;
    const target = index.byRel.get(OTHER_TOPIC)!;

    fireEvent.click(screen.getByRole('button', { name: '操作：入门笔记' }));
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['移到其他主题…', '删除']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除' }));
    expect(onDeletePage).toHaveBeenCalledWith(note.rel);

    fireEvent.click(screen.getByRole('button', { name: '操作：入门笔记' }));
    menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '移到其他主题…' }));
    expect(within(menu).getByRole('textbox', { name: '搜索主题' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: TOPIC })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: target.title }));
    expect(onMovePage).toHaveBeenCalledWith(note.rel, OTHER_TOPIC);

    fireEvent.click(screen.getByRole('button', { name: '操作：久期' }));
    menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['移到其他主题…', '删除']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '移到其他主题…' }));
    fireEvent.click(within(menu).getByRole('menuitem', { name: target.title }));
    expect(onMovePage).toHaveBeenCalledWith(DURATION, OTHER_TOPIC);
  });

  it('首页组名行「新建 ▾」：新建总结直接走回调；新建实体…原地起名，回车新建，已有同类页回车打开它', async () => {
    const index = await fixtureIndex();
    const newPage = { onNewSummary: vi.fn(), onNewKnowledge: vi.fn(), onOpenExisting: vi.fn() };
    renderList(index, null, { home: true, newPage });
    const open = async () => {
      fireEvent.click(within(members()).getByRole('button', { name: '新建' }));
      return screen.findByRole('menu');
    };
    let menu = await open();
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['新建总结', '新建概念…', '新建实体…']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '新建总结' }));
    expect(newPage.onNewSummary).toHaveBeenCalledOnce();

    menu = await open();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '新建概念…' }));
    let input = within(menu).getByRole('textbox', { name: '概念名称' });
    fireEvent.change(input, { target: { value: '久期' } });
    expect(menu).toHaveTextContent('已有概念「久期」，回车打开');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(newPage.onOpenExisting).toHaveBeenCalledWith(DURATION);
    expect(newPage.onNewKnowledge).not.toHaveBeenCalled();

    menu = await open();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '新建实体…' }));
    input = within(menu).getByRole('textbox', { name: '实体名称' });
    fireEvent.change(input, { target: { value: '鲍威尔' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(newPage.onNewKnowledge).toHaveBeenCalledWith('entity', '鲍威尔');
  });

  it('移到其他主题…里输入没有的名字：出「新建主题」，回车新建并移过去；恰好一个匹配时回车选它', async () => {
    const index = await fixtureIndex();
    const onMovePage = vi.fn();
    const onCreateTopicMove = vi.fn();
    renderList(index, null, { onMovePage, onCreateTopicMove });
    const note = index.byType.output.find(page => page.title === '入门笔记')!;
    const target = index.byRel.get(OTHER_TOPIC)!;
    const openPicker = async () => {
      fireEvent.click(screen.getByRole('button', { name: '操作：入门笔记' }));
      const menu = await screen.findByRole('menu');
      fireEvent.click(within(menu).getByRole('menuitem', { name: '移到其他主题…' }));
      return { menu, input: within(menu).getByRole('textbox', { name: '搜索主题' }) };
    };

    let { menu, input } = await openPicker();
    fireEvent.change(input, { target: { value: '  全新主题 ' } });
    expect(within(menu).getByRole('menuitem', { name: '新建主题「全新主题」' })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCreateTopicMove).toHaveBeenCalledWith('全新主题', { rel: note.rel });

    ({ menu, input } = await openPicker());
    fireEvent.change(input, { target: { value: target.title } });
    expect(within(menu).queryByRole('menuitem', { name: `新建主题「${target.title}」` })).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onMovePage).toHaveBeenCalledWith(note.rel, OTHER_TOPIC);
  });

});

describe('TopicHome 空主题', () => {
  it('给了动作：地图换成「这个主题还是空的」+「新建总结」「导入文件」，点了各走各的；没有说明小字', () => {
    const onNewSummary = vi.fn();
    const onImport = vi.fn();
    render(<TopicHome title="新主题" empty graph={<div>地图</div>} onExpand={() => {}} emptyActions={{ onNewSummary, onImport }} />);
    const guide = screen.getByRole('region', { name: '这个主题还是空的' });
    expect(within(guide).getByRole('heading', { name: '这个主题还是空的' })).toBeInTheDocument();
    expect(screen.queryByText('地图')).toBeNull();
    expect(screen.queryByText('还没有内容')).toBeNull();
    expect(guide.querySelectorAll('p')).toHaveLength(0);
    fireEvent.click(within(guide).getByRole('button', { name: '新建总结' }));
    fireEvent.click(within(guide).getByRole('button', { name: '导入文件' }));
    expect(onNewSummary).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('没有导入入口时「导入文件」禁用；只读（不给动作）照旧写「还没有内容」；不空就是地图', () => {
    const { rerender } = render(<TopicHome title="新主题" empty graph={<div>地图</div>} onExpand={() => {}} emptyActions={{ onNewSummary: () => {} }} />);
    expect(screen.getByRole('button', { name: '导入文件' })).toBeDisabled();
    rerender(<TopicHome title="新主题" empty graph={<div>地图</div>} onExpand={() => {}} />);
    expect(screen.getByText('还没有内容')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建总结' })).toBeNull();
    rerender(<TopicHome title="新主题" empty={false} graph={<div>地图</div>} onExpand={() => {}} emptyActions={{ onNewSummary: () => {} }} />);
    expect(screen.getByText('地图')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '这个主题还是空的' })).toBeNull();
  });
});
