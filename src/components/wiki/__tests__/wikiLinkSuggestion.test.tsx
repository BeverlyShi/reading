import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { JSONContent } from '@tiptap/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRelations } from '@/services/wiki/frontmatter';
import { emptyWikiIndex, type WikiIndex, type WikiPage } from '@/services/wiki/wikiIndex';
import { buildNameIndex } from '@/services/wiki/pageView';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import type { Book } from '@/types/book';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';
import { inferTopicRel, matchPages, referenceGroups } from '../wikiLinkCandidates';

// bookStore 连着解析器与 pdfjs（jsdom 里没有 DOMMatrix）；编辑器只读它的 books，桩成可改的一份
const bookStoreState = vi.hoisted(() => ({ books: [] as Book[] }));
vi.mock('@/stores/bookStore', () => ({ useBookStore: { getState: () => bookStoreState } }));

function makeBook(id: string, title: string, createdAt: number, extra: Partial<Book> = {}): Book {
  return { id, title, author: '', language: 'zh', format: 'epub', filePath: `/${id}.epub`, createdAt, ...extra };
}
function page(rel: string, type: WikiPage['type'], title: string, extra: Partial<WikiPage> = {}): WikiPage {
  return { rel, type, title, status: '未解答', createdAt: null, mtimeMs: 1, mergedFrom: [], relations: emptyRelations(),
    bookId: null, summary: '', outLinks: [], danglingLinks: [], linkNames: [], parseWarnings: [], ...extra };
}
/** 装一份索引：出入链按 outLinks 反推，内容总结按 bookId 归书 */
function makeIndex(pages: WikiPage[]): WikiIndex {
  const index = emptyWikiIndex();
  for (const item of pages) { index.byRel.set(item.rel, item); index.byType[item.type].push(item); }
  for (const item of pages) {
    for (const target of item.outLinks) index.backlinks.set(target, [...(index.backlinks.get(target) ?? []), item.rel]);
    if (item.type === 'source' && item.bookId) index.bookIdToSources.set(item.bookId, [...(index.bookIdToSources.get(item.bookId) ?? []), item.rel]);
  }
  return index;
}

const book = makeBook('b1', '思考，快与慢', 1, { progress: { progressPercent: 10, lastReadAt: 50 } });
const looseBook = makeBook('b2', '第二本资料', 2);
const otherBook = makeBook('b3', '别处的书', 3);
const topic = page('questions/当前主题.md', 'question', '当前主题', { bookIds: ['b1'], mtimeMs: 10 });
const other = page('questions/另一个主题.md', 'question', '另一个主题', { bookIds: ['b3'], mtimeMs: 9 });
const concept = page('concepts/锚定效应.md', 'concept', '锚定效应', { mtimeMs: 5 });
const entity = page('entities/卡尼曼.md', 'entity', '卡尼曼', { mtimeMs: 6 });
const source = page('sources/笔记.md', 'source', '笔记', { bookId: 'b1', mtimeMs: 30 });
const output = page('输出/当前总结.md', 'output', '当前总结', {
  relations: { ...emptyRelations(), parent: ['当前主题'] }, outLinks: [topic.rel, concept.rel], mtimeMs: 40,
});
const excerpt = page('excerpts/锚定摘录.md', 'excerpt', '锚定摘录', { bookId: 'b1', mtimeMs: 100 });
const index = makeIndex([topic, other, concept, entity, source, output, excerpt]);
const books = [book, looseBook, otherBook];
const library = { books, index };

const labels = (groups: ReturnType<typeof referenceGroups>) => groups.map(group => group.label);
const targets = (groups: ReturnType<typeof referenceGroups>) => groups.flatMap(group => group.items.map(item => item.target));

beforeEach(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(40, 40, 1, 18);
});

describe('引用候选', () => {
  it('路径和标题索引只产生一个候选，同名不同页仍可区分', () => {
    const sameName = { ...concept, rel: 'entities/锚定效应.md', type: 'entity' as const };
    expect(matchPages([concept, concept, sameName, sameName], '锚定')).toEqual([concept, sameName]);
  });

  it('没打字：先本主题（收录的书、本主题总结、书的内容总结、总结里引用的概念），再最近', () => {
    const groups = referenceGroups({ index, books, currentRel: output.rel, topicRel: topic.rel, query: '' });
    expect(labels(groups)).toEqual(['本主题 · 当前主题', '最近']);
    // 书按最近阅读（50）排，页面按修改时间；当前页（总结自己）不进
    expect(groups[0].items.map(item => item.target)).toEqual(['book:b1', source.rel, concept.rel]);
    expect(groups[1].items.map(item => item.target)).toEqual([topic.rel, other.rel, entity.rel, 'book:b3']);
    expect(targets(groups)).not.toContain(excerpt.rel);
  });

  it('本主题最多 6 条、最近最多 4 条', () => {
    const many = Array.from({ length: 9 }, (_, i) => page(`concepts/概念${i}.md`, 'concept', `概念${i}`, { mtimeMs: 100 + i }));
    const bigOutput = { ...output, outLinks: [topic.rel, ...many.map(item => item.rel)] };
    const extra = Array.from({ length: 6 }, (_, i) => page(`entities/实体${i}.md`, 'entity', `实体${i}`, { mtimeMs: 200 + i }));
    const big = makeIndex([topic, source, bigOutput, ...many, ...extra]);
    const groups = referenceGroups({ index: big, books, topicRel: topic.rel, query: '' });
    expect(groups[0].items).toHaveLength(6);
    expect(groups[0].items[0].target).toBe('concepts/概念8.md');
    expect(groups[1].items).toHaveLength(4);
    expect(groups[1].items[0].target).toBe('entities/实体5.md');
  });

  it('没有本主题时只出最近', () => {
    const groups = referenceGroups({ index, books, currentRel: concept.rel, query: '' });
    expect(labels(groups)).toEqual(['最近']);
    expect(groups[0].items).toHaveLength(4);
    expect(targets(groups)).not.toContain(concept.rel);
  });

  it('从当前页推本主题：主题页是自己，主题总结取挂的主题，其他推不出', () => {
    expect(inferTopicRel(index, topic.rel)).toBe(topic.rel);
    expect(inferTopicRel(index, output.rel)).toBe(topic.rel);
    expect(inferTopicRel(index, concept.rel)).toBeUndefined();
    expect(inferTopicRel(index, undefined)).toBeUndefined();
  });

  it('打字后按 原文 → 总结 → 概念 → 实体 → 主题 分组，前缀命中在前，每组 ≤5，空组不出，摘录与当前页不出', () => {
    const concepts = Array.from({ length: 6 }, (_, i) => page(`concepts/心智概念${i}.md`, 'concept', `心智概念${i}`, { mtimeMs: 10 + i }));
    const pages = [
      ...concepts,
      page('concepts/关于心智.md', 'concept', '关于心智', { mtimeMs: 999 }),
      page('sources/心智笔记.md', 'source', '心智笔记', { bookId: 'm1' }),
      page('输出/心智总结.md', 'output', '心智总结'),
      page('entities/心智实体.md', 'entity', '心智实体'),
      page('questions/心智主题.md', 'question', '心智主题'),
      page('excerpts/心智摘录.md', 'excerpt', '心智摘录'),
    ];
    const mind = makeIndex(pages);
    const groups = referenceGroups({ index: mind, books: [makeBook('m1', '心智之书', 1)], currentRel: 'entities/心智实体.md', query: '心智' });
    expect(labels(groups)).toEqual(['原文', '总结', '概念', '主题']);
    expect(new Set(labels(groups)).size).toBe(groups.length);
    const conceptGroup = groups.find(group => group.label === '概念')!;
    expect(conceptGroup.items.map(item => item.title)).toEqual(['心智概念5', '心智概念4', '心智概念3', '心智概念2', '心智概念1']);
    expect(targets(groups)).not.toContain('excerpts/心智摘录.md');
    const prefixLast = referenceGroups({ index: makeIndex([concepts[0], pages[6]]), books: [], query: '心智' });
    expect(prefixLast[0].items.map(item => item.title)).toEqual(['心智概念0', '关于心智']);
    expect(referenceGroups({ index, books, query: '不存在的内容' })).toEqual([]);
  });

  it('右侧「类型 · 挂在哪」', () => {
    const all = referenceGroups({ index, books, query: '' }).length;
    expect(all).toBe(1);
    const detail = (query: string, target: string) => referenceGroups({ index, books, query })
      .flatMap(group => group.items).find(item => item.target === target)?.detail;
    expect(detail('思考', 'book:b1')).toBe('原文 · 当前主题');
    expect(detail('第二本', 'book:b2')).toBe('原文');
    expect(detail('当前总结', output.rel)).toBe('总结 · 当前主题');
    expect(detail('笔记', source.rel)).toBe('内容总结 · 《思考，快与慢》');
    expect(detail('锚定', concept.rel)).toBe('概念');
    expect(detail('卡尼曼', entity.rel)).toBe('实体');
    expect(detail('另一个', other.rel)).toBe('主题');
  });
});

const menu = () => screen.getByRole('menu', { name: '插入引用' });
const item = (title: string) => within(menu()).getByRole('menuitem', { name: new RegExp(`^${title}`) });

async function setup({ withLibrary = true, rel = topic.rel }: { withLibrary?: boolean; rel?: string } = {}) {
  const onDocumentChange = vi.fn();
  const onOpenBook = vi.fn();
  const view = render(<WikiEditor document={{ type: 'doc', content: [{ type: 'paragraph' }] }}
    onDocumentChange={onDocumentChange} names={buildNameIndex(index)} rel={rel}
    library={withLibrary ? library : undefined} onOpenPage={vi.fn()} onOpenBook={onOpenBook} />);
  await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
  const editor = openEditorsFor(rel)[0];
  await act(async () => { editor.chain().focus().insertContent('正文[[').run(); });
  await screen.findByRole('menu', { name: '插入引用' });
  return { ...view, editor, onDocumentChange, onOpenBook };
}

const linkAttrs = (doc: JSONContent) => doc.content?.[0].content?.find(node => node.type === 'wikiLink')?.attrs;

describe('编辑器引用菜单', () => {
  afterEach(() => {
    bookStoreState.books = [];
    useWikiIndexStore.setState({ index: emptyWikiIndex() });
  });

  it('一层平铺：分组标题各出一次，书没有子菜单，底部有按键提示', async () => {
    await setup();
    expect(within(menu()).getByText('本主题 · 当前主题')).toBeInTheDocument();
    expect(within(menu()).getByText('最近')).toBeInTheDocument();
    expect(within(menu()).getByText(/^↑↓ 选择\s+↵ 插入\s+Esc 关闭$/)).toBeInTheDocument();
    expect(item(book.title)).toHaveTextContent('原文 · 当前主题');
    expect(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).toBeNull();
  });

  it('鼠标选概念：保留光标，插入 raw，撤销重做成对', async () => {
    const { editor } = await setup();
    await act(async () => { editor.commands.insertContent('锚定'); });
    expect(item(concept.title).querySelector('mark')).not.toBeNull();
    expect(document.activeElement).toBe(editor.view.dom);
    fireEvent.mouseDown(item(concept.title));
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    expect((editor.getJSON() as JSONContent).content?.[0].content).toEqual([
      { type: 'text', text: '正文' },
      expect.objectContaining({ type: 'wikiLink', attrs: expect.objectContaining({ raw: `[[${concept.rel}|${concept.title}]]`, target: concept.rel, alias: concept.title }) }),
    ]);
    await act(async () => { editor.commands.undo(); });
    expect(linkAttrs(editor.getJSON())).toBeUndefined();
    await act(async () => { editor.commands.redo(); });
    expect(linkAttrs(editor.getJSON())?.target).toBe(concept.rel);
  });

  it('上下键跨组移动，回车插入对应 raw', async () => {
    const { editor } = await setup();
    const groups = referenceGroups({ index, books, currentRel: topic.rel, topicRel: topic.rel, query: '' });
    const firstOfSecond = groups[1].items[0];
    for (let i = 0; i < groups[0].items.length; i += 1) fireEvent.keyDown(editor.view.dom, { key: 'ArrowDown' });
    expect(item(firstOfSecond.title)).toHaveAttribute('data-reference-active', 'true');
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    expect(linkAttrs(editor.getJSON())?.raw).toBe(`[[${firstOfSecond.target}|${firstOfSecond.title}]]`);
  });

  it('搜书名回车直接插原文，点正文链接打开原文', async () => {
    const { editor, onOpenBook, container } = await setup();
    await act(async () => { editor.commands.insertContent(book.title); });
    expect(item(book.title).querySelector('mark')).not.toBeNull();
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    expect(linkAttrs(editor.getJSON())).toMatchObject({ raw: `[[book:b1|${book.title}]]`, target: 'book:b1', bookId: 'b1' });
    fireEvent.click(within(container).getByText(book.title));
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1');
  });

  it('没有匹配时提示，Esc 关闭后正文仍可继续输入', async () => {
    const { editor } = await setup();
    await act(async () => { editor.commands.insertContent('不存在的内容'); });
    expect(within(menu()).getByText('没有匹配的内容')).toBeInTheDocument();
    fireEvent.keyDown(editor.view.dom, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    await act(async () => { editor.commands.insertContent('后续'); });
    expect(editor.getText()).toContain('后续');
  });

  it('没传 library 的可编辑编辑器从全局书库与索引取候选，也能搜到原文', async () => {
    bookStoreState.books = books;
    useWikiIndexStore.setState({ index });
    const { editor } = await setup({ withLibrary: false, rel: output.rel });
    // 主题总结推出本主题
    expect(within(menu()).getByText('本主题 · 当前主题')).toBeInTheDocument();
    await act(async () => { editor.commands.insertContent('思考'); });
    expect(item(book.title)).toHaveTextContent('原文 · 当前主题');
  });
});
