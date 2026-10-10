/**
 * cite.test.tsx — 引用改版：斜杠「引用」/ 选区工具栏「引用」/ 选取态 / 「引用到…」
 *
 * 钉住这几件：
 * ① 入口：斜杠「引用」所有可写的编辑器里都有、先删掉 `/查询词` 再请出来源搜索；气泡菜单「引用」恒排第一；
 * ② 引用块整块落下，光标落到块**之后**（块常在文末，留在里面就出不来），返回块的起点给闪一下用；
 * ③ 选中一段引用：出处 = 这一页 + 选区起点所在段的块 id（没有就现打进编辑器），正文只是选中的那几个字；
 * ④ 有选取态就插进会话那一篇（不许引回自己），没有就落到菜单选的那篇：开着走编辑器、没开着写盘；
 * ⑤ 来源搜索分「本主题」「全库」，原文只收标签里读得了的格式，内容总结与摘录不进；
 * ⑥ 只读页的复制带出处时，新打的块 id 照两条路落盘。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { createRef } from 'react';
import type { WikiEditorHandle } from '@/components/wiki/WikiEditor';

const readFile = vi.hoisted(() => vi.fn());
const writeFile = vi.hoisted(() => vi.fn());
const createFile = vi.hoisted(() => vi.fn());
const refreshIndex = vi.hoisted(() => vi.fn(async () => {}));
const indexState = vi.hoisted(() => ({ index: null as unknown }));
const wikiState = vi.hoisted(() => ({
  root: '/wiki' as string | null,
  tree: [] as Array<{ relPath: string }>,
  noteExternalWrite: vi.fn(),
  refreshTree: vi.fn(async () => {}),
}));
vi.mock('@/services/wiki/wikiService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile,
  writeFile,
  createFile,
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: Object.assign(
    (sel: (s: typeof wikiState) => unknown) => sel(wikiState),
    { getState: () => wikiState },
  ),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ updatePageSoon: vi.fn() }),
  useWikiIndexStore: Object.assign(
    (sel: (s: { index: unknown; refresh: () => Promise<void> }) => unknown) => sel({ index: indexState.index, refresh: refreshIndex }),
    { getState: () => ({ index: indexState.index, refresh: refreshIndex }) },
  ),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const { Editor } = await import('@tiptap/react');
const { WikiEditor, insertExcerpt, selectionCiteNode } = await import('@/components/wiki/WikiEditor');
const { openEditorsFor, persistBlockIdsFromReadOnly, registerWikiEditor } = await import('@/components/wiki/citeSource');
const { bubbleItems } = await import('@/components/wiki/EditorBubbleMenu');
const { filterSlashItems } = await import('@/components/wiki/slashMenu');
const { wikiEditorExtensions } = await import('@/components/wiki/wikiEditorExtensions');
const { citeSourceGroups } = await import('@/components/wiki/wikiLinkCandidates');
const { CiteSourceDialog } = await import('@/components/wiki/CiteSourceDialog');
const { emptyRelations } = await import('@/services/wiki/frontmatter');
const { normalizeLinkTarget } = await import('@/services/wiki/links');
const { docToMarkdown, markdownToDoc } = await import('@/services/wiki/markdownRoundtrip');
const { bookExcerptBlock, parseExcerptSource } = await import('@/services/wiki/refClipboard');
const { BLOCK_ID_RE } = await import('@/services/wiki/blockIds');
const { buildWikiIndex } = await import('@/services/wiki/wikiIndex');
const { appendCiteToPage, citeIntoSession, createSummaryWithCite } = await import('@/services/wiki/citeTo');
const { useCiteStore } = await import('@/stores/citeStore');
const { toast } = await import('sonner');
type WikiPage = import('@/services/wiki/wikiIndex').WikiPage;

// jsdom 不排版，ProseMirror 的坐标计算与气泡菜单定位都要这几样
const rects = () => [] as unknown as DOMRectList;
const rect = () => new DOMRect(0, 0, 0, 0);
Range.prototype.getClientRects = rects;
Range.prototype.getBoundingClientRect = rect;
Element.prototype.getClientRects = rects;
(Text.prototype as unknown as { getClientRects: () => DOMRectList }).getClientRects = rects;

const SOURCE_PAGE: WikiPage = {
  rel: 'concepts/提取练习.md',
  type: 'concept',
  title: '提取练习',
  status: '未解答',
  createdAt: null,
  mtimeMs: null,
  mergedFrom: [],
  relations: emptyRelations(),
  bookId: null,
  summary: '',
  outLinks: [],
  danglingLinks: [],
  linkNames: [],
  parseWarnings: [],
};

const BODY = '熟悉感和掌握感容易混淆。';
const REL = 'concepts/提取练习.md';

function openEditor(markdown: string) {
  return new Editor({ extensions: wikiEditorExtensions, content: markdownToDoc(markdown) });
}

const bookNode = () => bookExcerptBlock('b1', 'para:3', '被引的原文。');

beforeEach(() => {
  readFile.mockReset();
  writeFile.mockReset().mockResolvedValue(undefined);
  createFile.mockReset().mockResolvedValue(undefined);
  refreshIndex.mockClear();
  wikiState.noteExternalWrite.mockClear();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
  useCiteStore.setState({ session: null });
});

describe('地图 · 引用到正文', () => {
  it('编辑器失焦后仍在原段落光标处插入普通链接，保留后文并通知自动保存', async () => {
    const handle = createRef<WikiEditorHandle>();
    const onChange = vi.fn();
    const rel = '输出/地图引用.md';
    render(<>
      <WikiEditor
        body={`第一段。\n\n${BODY}\n\n最后一段。`}
        onChange={onChange}
        names={new Map([[normalizeLinkTarget(SOURCE_PAGE.title), [SOURCE_PAGE]]])}
        rel={rel}
        onOpenPage={vi.fn()}
        kind="output"
        editorRef={handle}
      />
      <button type="button" onClick={() => handle.current?.insertWikiLink(SOURCE_PAGE.title)}>引用到正文</button>
    </>);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const editor = openEditorsFor(rel)[0];
    let cursor = 0;
    editor.state.doc.forEach((node, offset) => { if (node.textContent === BODY) cursor = offset + 4; });
    act(() => {
      editor.commands.setTextSelection(cursor);
      editor.view.focus();
    });
    const citeButton = screen.getByRole('button', { name: '引用到正文' });
    act(() => {
      citeButton.focus();
      window.getSelection()?.removeAllRanges();
    });
    expect(document.activeElement).toBe(citeButton);
    expect(editor.view.hasFocus()).toBe(false);
    fireEvent.click(citeButton);
    const paragraphs = editor.getJSON().content!;
    expect(paragraphs[1].content).toEqual([
      { type: 'text', text: '熟悉感 ' },
      { type: 'wikiLink', attrs: { raw: '[[提取练习]]', target: '提取练习', alias: null, blockId: null, bookId: null } },
      { type: 'text', text: '和掌握感容易混淆。' },
    ]);
    expect(paragraphs[2].content).toEqual([{ type: 'text', text: '最后一段。' }]);
    expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('熟悉感 [[提取练习]]和掌握感容易混淆。'));
  });
});

describe('入口 · 菜单里的那一项', () => {
  it('斜杠菜单：总结与 wiki 页（概念 / 实体 / 研究笔记）都给「引用」，中英文与拼音都搜得到', () => {
    expect(filterSlashItems('', 'output').map(i => i.id)).toContain('cite');
    expect(filterSlashItems('', 'wiki').map(i => i.id)).toContain('cite');
    expect(filterSlashItems('', 'wiki', true).map(i => i.id)).toContain('cite');
    for (const typed of ['引用', 'cite', 'yy']) {
      expect(filterSlashItems(typed, 'output').map(i => i.id)).toContain('cite');
    }
  });

  it('斜杠菜单那一项：先把 `/查询词` 删掉，再把来源搜索请出来', () => {
    const item = filterSlashItems('引用', 'output').find(i => i.id === 'cite')!;
    const editor = new Editor({ extensions: wikiEditorExtensions, content: markdownToDoc('/引用') });
    const requestCite = vi.fn();
    try {
      item.run(editor, { from: 1, to: 4 }, { requestCite });
      expect(editor.state.doc.textContent).toBe('');
      expect(requestCite).toHaveBeenCalledTimes(1);
    } finally {
      editor.destroy();
    }
  });

  it('气泡菜单：「引用」恒排第一，两种编辑器一样；「补出处」已退役', () => {
    expect(bubbleItems('output').map(i => i.id)).toEqual(['cite', 'bold', 'italic', 'wikiLink']);
    expect(bubbleItems('wiki').map(i => i.id)).toEqual(['cite', 'bold', 'italic', 'wikiLink']);
  });
});

describe('引用块整块落下', () => {
  /** 在最后一个块的末尾插一个引用块，返回插完的编辑器与块起点 */
  function insertAtEnd(doc: ReturnType<typeof markdownToDoc>) {
    const editor = new Editor({ extensions: wikiEditorExtensions, content: doc });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    const start = insertExcerpt(editor.view, bookNode());
    return { editor, start };
  }

  /** 光标所在的顶层块：引用块落下后它不该还是那个引用块 */
  const cursorBlock = (editor: InstanceType<typeof Editor>) => editor.state.selection.$from.node(1);

  it('块落在文末（最常见的落点：末尾一个空段落）：补一个空段落，光标出得来；返回的起点就是那一块', () => {
    const { editor, start } = insertAtEnd({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '第一段。' }] },
        { type: 'paragraph' },
      ],
    });
    try {
      const types = (editor.getJSON().content ?? []).map(n => n.type);
      expect(types[types.length - 1]).toBe('paragraph');
      expect(types).toContain('wikiContainer');
      expect(cursorBlock(editor).type.name).toBe('paragraph');
      expect(editor.state.selection.$from.depth).toBe(1);
      expect(start).not.toBeNull();
      expect(editor.state.doc.nodeAt(start!)?.type.name).toBe('wikiContainer');
    } finally {
      editor.destroy();
    }
  });

  it('插在一段话的末尾：光标同样落到块之后，不留在摘录里', () => {
    const { editor } = insertAtEnd(markdownToDoc('第一段。'));
    try {
      const json = editor.getJSON().content ?? [];
      expect(json.map(n => n.type)).toContain('wikiContainer');
      expect(cursorBlock(editor).type.name).toBe('paragraph');
      expect(cursorBlock(editor).textContent).toBe('');
    } finally {
      editor.destroy();
    }
  });

  it('引原文的引用块存成 `:::excerpt{src=book:<id> pos=…}`，读回来出处不变', () => {
    const markdown = docToMarkdown({ type: 'doc', content: [bookNode()] });
    expect(markdown).toContain(':::excerpt{src=book:b1 pos=para%3A3}');
    expect(markdown).toContain('被引的原文。');
    const back = markdownToDoc(markdown).content?.[0];
    expect(parseExcerptSource(String(back?.attrs?.attrsRaw))).toEqual({ kind: 'book', bookId: 'b1', position: 'para:3' });
  });
});

describe('选中一段引用（selectionCiteNode）', () => {
  it('出处 = 这一页 + 选区起点所在段：没有块 id 就现打进编辑器；正文只是选中的那几个字', () => {
    const editor = openEditor('第一段。\n\n第二段，被引的就是它。');
    try {
      let from = 0;
      editor.state.doc.forEach((node, offset) => { if (node.textContent.startsWith('第二段')) from = offset + 1 + 4; });
      editor.commands.setTextSelection({ from, to: from + 7 });
      const node = selectionCiteNode(editor.view, REL, null)!;
      const source = parseExcerptSource(String(node.attrs?.attrsRaw));
      expect(source?.kind).toBe('page');
      const blockId = source?.kind === 'page' ? source.blockId : '';
      expect(BLOCK_ID_RE.test(blockId)).toBe(true);
      expect(docToMarkdown(editor.getJSON())).toContain(`第二段，被引的就是它。 ^${blockId}`);
      expect(JSON.stringify(node.content)).toContain('被引的就是它。');
      expect(JSON.stringify(node.content)).not.toContain('第二段');
    } finally {
      editor.destroy();
    }
  });

  it('什么都没选：不造引用块', () => {
    const editor = openEditor('第一段。');
    try {
      expect(selectionCiteNode(editor.view, REL, null)).toBeNull();
    } finally {
      editor.destroy();
    }
  });
});

describe('选取态：插进会话那一篇', () => {
  it('有会话就插进去并返回已处理；引回正在写的那篇会被拦下；没有会话返回 false', () => {
    const insert = vi.fn(() => true);
    expect(citeIntoSession(bookNode())).toBe(false);
    useCiteStore.getState().start({ targetRel: 'outputs/总结.md', targetTitle: '总结', sourceRel: 'book:b1', insert });
    expect(citeIntoSession(bookNode(), 'book:b1')).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(citeIntoSession(bookNode(), 'outputs/总结.md')).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith('不能引用正在写的这一篇');
  });

  it('那篇已经关掉（插不进去）：提示并结束会话', () => {
    useCiteStore.getState().start({ targetRel: 'outputs/总结.md', targetTitle: '总结', sourceRel: 'book:b1', insert: () => false });
    expect(citeIntoSession(bookNode())).toBe(true);
    expect(toast.error).toHaveBeenCalled();
    expect(useCiteStore.getState().session).toBeNull();
  });
});

describe('「引用到…」：落到菜单选的那篇', () => {
  afterEach(() => { indexState.index = null; });

  it('那篇正开着编辑：走编辑器插到文末，不写盘', async () => {
    const editor = openEditor('已有的一段。');
    const off = registerWikiEditor('outputs/总结.md', editor);
    try {
      await appendCiteToPage('outputs/总结.md', bookNode());
      const types = (editor.getJSON().content ?? []).map(n => n.type);
      expect(types).toContain('wikiContainer');
      expect(writeFile).not.toHaveBeenCalled();
    } finally {
      off();
      editor.destroy();
    }
  });

  it('没开着：读盘、末尾空一行追加、写回，通知开着的视图重读并刷新索引', async () => {
    readFile.mockResolvedValue('---\nrelations:\n  parent:\n    - 美债\n---\n\n已有的一段。\n\n\n');
    await appendCiteToPage('outputs/总结.md', bookNode());
    const [, rel, written] = writeFile.mock.calls[0];
    expect(rel).toBe('outputs/总结.md');
    expect(written).toMatch(/已有的一段。\n\n:::excerpt\{src=book:b1 pos=para%3A3\}\n被引的原文。\n:::\n$/);
    expect(wikiState.noteExternalWrite).toHaveBeenCalledWith('outputs/总结.md');
    expect(refreshIndex).toHaveBeenCalled();
  });

  it('新建总结并引用：挂在本主题下，正文就是这块引用', async () => {
    indexState.index = await buildWikiIndex({
      listTree: async () => [{ relPath: 'questions/美债.md', name: '美债.md', isDir: false }],
      readFile: async () => '---\nstatus: 未解答\n---\n',
    });
    const rel = await createSummaryWithCite('questions/美债.md', bookNode());
    const [, created, content] = createFile.mock.calls[0];
    expect(created).toBe(rel);
    expect(content).toContain('    - 美债');
    expect(content).toContain(':::excerpt{src=book:b1 pos=para%3A3}');
  });
});

describe('来源搜索', () => {
  async function library() {
    const files: Record<string, string> = {
      'questions/美债.md': '---\nstatus: 未解答\nbook_ids: [b1]\n---\n',
      'outputs/美债笔记.md': '---\nrelations:\n  parent:\n    - 美债\n---\n\n正文 [[提取练习]]\n',
      'concepts/提取练习.md': '---\ntype: concept\n---\n\n概念正文。\n',
      'entities/英伟达.md': '---\ntype: entity\n---\n\n实体正文。\n',
      'sources/某书.md': '---\ntype: source\nbook_id: b1\n---\n\n内容总结。\n',
    };
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/')[1], isDir: false })),
      readFile: async rel => files[rel],
    });
    const books = [
      { id: 'b1', title: '美债简史', format: 'epub', createdAt: 1 },
      { id: 'b2', title: '一期播客', format: 'transcript', createdAt: 2 },
      { id: 'b3', title: '一篇文章', format: 'article', createdAt: 3 },
    ] as never[];
    return { index, books };
  }

  it('本主题在前、全库在后；原文只收读得了的格式，内容总结与正在写的那篇不进', async () => {
    const { index, books } = await library();
    const groups = citeSourceGroups({ index, books, currentRel: 'outputs/美债笔记.md', topicRel: 'questions/美债.md', query: '' });
    expect(groups.map(group => group.label)).toEqual(['本主题', '全库']);
    expect(groups[0].items.map(item => item.rel)).toContain('book:b1');
    const all = groups.flatMap(group => group.items.map(item => item.rel));
    expect(all).toEqual(expect.arrayContaining(['book:b3', 'concepts/提取练习.md', 'entities/英伟达.md']));
    expect(all).not.toContain('book:b2');
    expect(all).not.toContain('sources/某书.md');
    expect(all).not.toContain('outputs/美债笔记.md');
    expect(groups[0].items.find(item => item.rel === 'book:b1')?.detail).toBe('原文 · EPUB');
  });

  it('弹窗：打字筛、点一行就交出那个来源；Esc 取消', async () => {
    const { index, books } = await library();
    const onPick = vi.fn();
    const onCancel = vi.fn();
    render(<CiteSourceDialog index={index} books={books} currentRel="outputs/美债笔记.md" topicRel="questions/美债.md" onCancel={onCancel} onPick={onPick} />);
    expect(screen.getByRole('group', { name: '本主题' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: '搜原文、总结、概念、实体' }), { target: { value: '提取' } });
    expect(screen.queryByText('美债简史')).toBeNull();
    fireEvent.mouseDown(screen.getByTitle('提取练习'));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ rel: 'concepts/提取练习.md', kind: 'concept' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: '引用' }), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('只读页复制：新打的块 id 落盘', () => {
  it('这一页没开着别的编辑器：读盘按文字找到那一段补 ` ^id` 写回', async () => {
    readFile.mockResolvedValue('---\ntype: concept\n---\n\n第一段。\n\n第二段，被引的就是它。\n');
    const ok = await persistBlockIdsFromReadOnly('/wiki', REL, [{ blockId: 'k3f9a2', text: '第二段，被引的就是它。', raw: '第二段，被引的就是它。' }]);
    expect(ok).toBe(true);
    expect(writeFile.mock.calls[0][2]).toContain('第二段，被引的就是它。 ^k3f9a2');
  });

  it('这一页另开着可编辑的栏：id 打进那只编辑器，一个字都不往盘上写；注销后不再算开着', async () => {
    const editor = openEditor('第一段。\n\n第二段，被引的就是它。');
    const off = registerWikiEditor(REL, editor);
    try {
      expect(openEditorsFor(REL)).toEqual([editor]);
      const ok = await persistBlockIdsFromReadOnly('/wiki', REL, [{ blockId: 'k3f9a2', text: '第二段，被引的就是它。', raw: '第二段，被引的就是它。' }]);
      expect(ok).toBe(true);
      expect(writeFile).not.toHaveBeenCalled();
      expect(docToMarkdown(editor.getJSON())).toContain('第二段，被引的就是它。 ^k3f9a2');
    } finally {
      off();
      editor.destroy();
    }
    expect(openEditorsFor(REL)).toEqual([]);
  });
});

describe('斜杠菜单不重名', () => {
  it('排版用的那一项叫「引述」，打「引用」只搜到带出处的「引用」', () => {
    const titles = filterSlashItems('', 'output').map(i => i.title);
    expect(titles.filter(title => title === '引用')).toHaveLength(1);
    expect(titles).toContain('引述');
    expect(filterSlashItems('引用', 'output').map(i => i.id)).toEqual(['cite']);
  });
});
