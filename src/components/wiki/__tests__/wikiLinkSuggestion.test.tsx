import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { JSONContent } from '@tiptap/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRelations } from '@/services/wiki/frontmatter';
import { buildWikiIndex, emptyWikiIndex, type WikiPage } from '@/services/wiki/wikiIndex';
import { buildNameIndex } from '@/services/wiki/pageView';
import type { Book } from '@/types/book';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';
import { matchPages, referenceCandidates } from '../wikiLinkCandidates';

const book: Book = { id: 'b1', title: '思考，快与慢', author: '', language: 'zh', format: 'epub', filePath: '/b1.epub', createdAt: 1 };
function page(rel: string, type: WikiPage['type'], title: string, extra: Partial<WikiPage> = {}): WikiPage {
  return { rel, type, title, status: '未解答', createdAt: null, mtimeMs: 1, mergedFrom: [], relations: emptyRelations(),
    bookId: null, summary: '', outLinks: [], danglingLinks: [], linkNames: [], parseWarnings: [], ...extra };
}
const topic = page('questions/当前主题.md', 'question', '当前主题');
const other = page('questions/另一个主题.md', 'question', '另一个主题');
const concept = page('concepts/锚定效应.md', 'concept', '锚定效应');
const source = page('sources/笔记.md', 'source', '笔记', { bookId: 'b1', outLinks: [concept.rel] });
const index = emptyWikiIndex();
for (const item of [topic, other, concept, source]) { index.byRel.set(item.rel, item); index.byType[item.type].push(item); }
index.bookIdToSources.set('b1', [source.rel]);
const library = { books: [book], index };

beforeEach(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(40, 40, 1, 18);
});

describe('引用候选', () => {
  it('路径和标题索引只产生一个候选，同名不同页仍可区分', () => {
    const sameName = { ...concept, rel: 'entities/锚定效应.md', type: 'entity' as const };
    expect(matchPages([concept, concept, sameName, sameName], '锚定')).toEqual([concept, sameName]);
  });
  it('主题、原书与全部关联知识可选，搜索可直达概念，不包括当前主题', () => {
    const items = referenceCandidates([...buildNameIndex(index).values()].flat(), '', library, topic.rel);
    expect(items.filter(item => item.kind === 'page').map(item => item.page.rel)).toEqual([other.rel]);
    const bookItem = items.find(item => item.kind === 'book');
    expect(bookItem?.kind === 'book' && bookItem.entries.map(entry => entry.target)).toEqual(['book:b1', source.rel, concept.rel]);
    expect(referenceCandidates([...index.byRel.values()], '锚定', library, topic.rel)).toEqual([
      expect.objectContaining({ kind: 'page', reference: expect.objectContaining({ target: concept.rel }) }),
    ]);
  });
  it('搜索书名直接选择原书，浏览子菜单排除当前文件', () => {
    const pages = [...index.byRel.values()];
    const bookHit = referenceCandidates(pages, book.title, library, topic.rel);
    expect(bookHit).toEqual([expect.objectContaining({
      kind: 'book-page',
      reference: expect.objectContaining({ target: `book:${book.id}`, title: book.title }),
    })]);
    const sourceHit = referenceCandidates(pages, '', library, source.rel).find(item => item.kind === 'book');
    expect(sourceHit?.kind === 'book' && sourceHit.entries.map(entry => entry.target)).toEqual(['book:b1', concept.rel]);
  });
  it('从实际索引装配来源关联的概念与实体', async () => {
    const built = await buildWikiIndex({
      listTree: async () => [
        'sources/来源.md', 'concepts/概念.md', 'entities/实体.md',
      ].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
      readFile: async rel => rel === 'sources/来源.md'
        ? '---\nbook_id: b1\n---\n[[概念]] [[实体]]'
        : rel === 'concepts/概念.md' ? '概念正文' : '实体正文',
    });
    const result = referenceCandidates([...built.byRel.values()], '', { books: [book], index: built });
    const folder = result.find(item => item.kind === 'book');
    expect(folder?.kind === 'book' && folder.entries.map(entry => entry.target)).toEqual([
      'book:b1', 'sources/来源.md', 'concepts/概念.md', 'entities/实体.md',
    ]);
  });
});

async function setup() {
  const onDocumentChange = vi.fn();
  const onOpenBook = vi.fn();
  const view = render(<WikiEditor document={{ type: 'doc', content: [{ type: 'paragraph' }] }}
    onDocumentChange={onDocumentChange} names={buildNameIndex(index)} rel={topic.rel}
    library={library} onOpenPage={vi.fn()} onOpenBook={onOpenBook} />);
  await waitFor(() => expect(openEditorsFor(topic.rel)).toHaveLength(1));
  const editor = openEditorsFor(topic.rel)[0];
  await act(async () => { editor.chain().focus().insertContent('正文[[').run(); });
  await screen.findByRole('menu', { name: '插入引用' });
  return { ...view, editor, onDocumentChange, onOpenBook };
}

describe('编辑器两级引用', () => {
  it('鼠标展开书名后选择概念，保留光标、完整路径及书籍上下文', async () => {
    const { editor } = await setup();
    const rootBook = () => within(screen.getByRole('menu', { name: '插入引用' })).getByRole('menuitem', { name: book.title });
    fireEvent.mouseEnter(rootBook());
    fireEvent.mouseMove(rootBook());
    fireEvent.mouseDown(rootBook());
    fireEvent.mouseUp(rootBook());
    fireEvent.click(rootBook());
    const submenu = await waitFor(() => {
      const element = document.querySelector('[data-slot="dropdown-menu-sub-content"]');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    expect(within(submenu).getByRole('menuitem', { name: book.title })).toBeInTheDocument();
    const item = within(submenu).getByRole('menuitem', { name: concept.title });
    expect(document.activeElement).toBe(editor.view.dom);
    fireEvent.mouseDown(item);
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    expect((editor.getJSON() as JSONContent).content?.[0].content).toEqual([
      { type: 'text', text: '正文' },
      expect.objectContaining({ type: 'wikiLink', attrs: expect.objectContaining({ target: concept.rel, alias: concept.title, bookId: book.id }) }),
    ]);
    await act(async () => { editor.commands.undo(); });
    expect((editor.getJSON() as JSONContent).content?.[0].content?.some(node => node.type === 'wikiLink') ?? false).toBe(false);
    await act(async () => { editor.commands.redo(); });
    expect((editor.getJSON() as JSONContent).content?.[0].content?.find(node => node.type === 'wikiLink')?.attrs?.bookId).toBe('b1');
  });
  it('键盘进入右侧并引用原书，点击正文链接打开原文', async () => {
    const { editor, onOpenBook, container } = await setup();
    fireEvent.keyDown(editor.view.dom, { key: 'ArrowDown' });
    fireEvent.keyDown(editor.view.dom, { key: 'ArrowRight' });
    await waitFor(() => expect(within(screen.getByRole('menu', { name: '插入引用' })).getByRole('menuitem', { name: book.title })).toBeInTheDocument());
    expect(document.activeElement).toBe(editor.view.dom);
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    expect((editor.getJSON() as JSONContent).content?.[0].content?.[1].attrs?.target).toBe('book:b1');
    fireEvent.click(within(container).getByText(book.title));
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('b1');
  });
  it('展开后继续输入可搜索知识页，Escape 关闭后正文仍可继续输入', async () => {
    const { editor } = await setup();
    const rootBook = () => within(screen.getByRole('menu', { name: '插入引用' })).getByRole('menuitem', { name: book.title });
    fireEvent.mouseEnter(rootBook());
    fireEvent.mouseMove(rootBook());
    fireEvent.mouseDown(rootBook());
    fireEvent.mouseUp(rootBook());
    fireEvent.click(rootBook());
    const submenu = await waitFor(() => {
      const element = document.querySelector('[data-slot="dropdown-menu-sub-content"]');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    expect(within(submenu).getByRole('menuitem', { name: book.title })).toBeInTheDocument();
    await act(async () => { editor.commands.insertContent('锚定'); });
    const menu = await screen.findByRole('menu', { name: '插入引用' });
    expect(within(menu).getByRole('menuitem', { name: /锚定效应/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: book.title })).not.toBeInTheDocument();
    fireEvent.keyDown(editor.view.dom, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    await act(async () => { editor.commands.insertContent('后续'); });
    expect(editor.getText()).toContain('后续');
  });

  it('搜索原书后按 Enter 直接插入原书链接，不展开文件夹', async () => {
    const { editor } = await setup();
    await act(async () => { editor.commands.insertContent(book.title); });
    const menu = await screen.findByRole('menu', { name: '插入引用' });
    expect(within(menu).getByRole('menuitem', { name: new RegExp(book.title) })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="dropdown-menu-sub-content"]')).toBeNull();
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('menu', { name: '插入引用' })).not.toBeInTheDocument());
    expect((editor.getJSON() as JSONContent).content?.[0].content?.[1].attrs?.target).toBe('book:b1');
  });
});
