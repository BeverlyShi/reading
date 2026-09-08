/**
 * citeParagraph.test.tsx — 「引用段落」的两个入口（段落引用 · 场景 2e）
 *
 * 同一只搜索器，两种落地，各钉各的形态：
 * ① 斜杠菜单「引用段落」→ 引用块整块落下，光标落到块**之后**（块常在文末，留在里面就出不来）；
 * ② 气泡菜单「补出处」→ 选中的字一个都不改，只在句尾添一个 `[[页面#^块id]]` 角标。
 * 粘贴那条路（handleRefPaste）与 ① 共用 insertExcerpt，所以落点只在这里钉一次。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within } from '@testing-library/react';
import { createRef } from 'react';
import type { WikiEditorHandle } from '@/components/wiki/WikiEditor';

const readFile = vi.hoisted(() => vi.fn());
const writeFile = vi.hoisted(() => vi.fn());
const updatePageSoon = vi.hoisted(() => vi.fn());
vi.mock('@/services/wiki/wikiService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile,
  writeFile,
}));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (sel: (s: { root: string | null }) => unknown) => sel({ root: '/wiki' }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndex: () => ({ updatePageSoon }) }));

const { Editor } = await import('@tiptap/react');
const { WikiEditor, insertExcerpt } = await import('@/components/wiki/WikiEditor');
const { excerptFromTarget, openEditorsFor } = await import('@/components/wiki/citeSource');
const { bubbleItems } = await import('@/components/wiki/EditorBubbleMenu');
const { filterSlashItems } = await import('@/components/wiki/slashMenu');
const { wikiEditorExtensions } = await import('@/components/wiki/wikiEditorExtensions');
const { emptyRelations } = await import('@/services/wiki/frontmatter');
const { normalizeLinkTarget } = await import('@/services/wiki/links');
const { markdownToDoc } = await import('@/services/wiki/markdownRoundtrip');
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

const SOURCE_MARKDOWN = '---\ntype: concept\n---\n\n第一段。\n\n第二段，被引的就是它。\n\n- 列表项\n';
const OUTPUT_REL = 'outputs/一篇输出.md';
const BODY = '熟悉感和掌握感容易混淆。';

const target = { rel: SOURCE_PAGE.rel, title: '提取练习', blockId: 'k3f9a2', text: '被引的就是它。' };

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
  it('斜杠菜单：只有输出页给「引用段落」，中英文与拼音都搜得到', () => {
    expect(filterSlashItems('', 'output').map(i => i.id)).toContain('citeParagraph');
    expect(filterSlashItems('', 'wiki').map(i => i.id)).not.toContain('citeParagraph');
    for (const typed of ['引用段落', 'cite', 'yydl']) {
      expect(filterSlashItems(typed, 'output').map(i => i.id)).toContain('citeParagraph');
    }
  });

  it('斜杠菜单那一项：先把 `/查询词` 删掉，再把搜索器请出来', () => {
    const item = filterSlashItems('引用段落', 'output').find(i => i.id === 'citeParagraph')!;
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

  it('气泡菜单：输出页多一项「补出处」，wiki 页仍是三项', () => {
    expect(bubbleItems('output').map(i => i.id)).toEqual(['bold', 'italic', 'wikiLink', 'citeParagraph']);
    expect(bubbleItems('wiki').map(i => i.id)).toEqual(['bold', 'italic', 'wikiLink']);
  });
});

describe('形态一 · 引用块整块落下', () => {
  /** 在最后一个块的末尾插一个引用块，返回插完的编辑器 */
  function insertAtEnd(doc: ReturnType<typeof markdownToDoc>) {
    const editor = new Editor({ extensions: wikiEditorExtensions, content: doc });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    insertExcerpt(editor.view, excerptFromTarget(target));
    return editor;
  }

  /** 光标所在的顶层块：引用块落下后它不该还是那个引用块 */
  const cursorBlock = (editor: InstanceType<typeof Editor>) => editor.state.selection.$from.node(1);

  it('块落在文末（斜杠菜单最常见的落点：末尾一个空段落）：补一个空段落，光标出得来', () => {
    const editor = insertAtEnd({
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
    } finally {
      editor.destroy();
    }
  });

  it('插在一段话的末尾：光标同样落到块之后，不留在摘录里', () => {
    const editor = insertAtEnd(markdownToDoc('第一段。'));
    try {
      const json = editor.getJSON().content ?? [];
      expect(json.map(n => n.type)).toContain('wikiContainer');
      expect(cursorBlock(editor).type.name).toBe('paragraph');
      expect(cursorBlock(editor).textContent).toBe('');
    } finally {
      editor.destroy();
    }
  });
});

describe('形态二 · 气泡菜单「补出处」', () => {
  beforeEach(() => {
    readFile.mockReset().mockResolvedValue(SOURCE_MARKDOWN);
    writeFile.mockReset().mockResolvedValue(undefined);
    updatePageSoon.mockReset();
  });

  it('选中的字一个都不改，只在句尾添一个角标；源段落没块 id 就现打一个写回去', async () => {
    const onChange = vi.fn();
    await act(async () => {
      render(
        <WikiEditor
          body={BODY}
          onChange={onChange}
          names={new Map([[normalizeLinkTarget(SOURCE_PAGE.title), [SOURCE_PAGE]]])}
          rel={OUTPUT_REL}
          onOpenPage={vi.fn()}
          kind="output"
        />,
      );
    });

    // 编辑器把自己登记在注册表里（别处要给它的段落打块 id 时靠这个找到它）
    const editor = openEditorsFor(OUTPUT_REL)[0];
    expect(editor).toBeTruthy();
    await act(async () => {
      editor.chain().focus().setTextSelection({ from: 1, to: 1 + BODY.length }).run();
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: '补出处' })).not.toBeNull());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '补出处' })); });

    // 步骤一：候选里挑源页面（当前这一页不在候选里）
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '引用段落' })).not.toBeNull());
    const picker = within(screen.getByRole('dialog', { name: '引用段落' }));
    expect(screen.queryByTitle(OUTPUT_REL)).toBeNull();
    await act(async () => { fireEvent.mouseDown(picker.getByTitle(SOURCE_PAGE.rel)); });

    // 步骤二：列表项不列，只剩两段
    const paragraphs = await picker.findAllByText(/^第 \d 段/);
    expect(paragraphs).toHaveLength(2);
    await act(async () => { fireEvent.mouseDown(paragraphs[1]); });
    await act(async () => { fireEvent.click(picker.getByRole('button', { name: '补出处' })); });

    await waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));
    const blockId = /\^([a-z0-9]{6})/.exec(String(writeFile.mock.calls[0][2]))![1];
    await waitFor(() => {
      const last = onChange.mock.calls[onChange.mock.calls.length - 1];
      expect(last?.[0]).toBe(`${BODY}[[提取练习#^${blockId}]]`);
    });
    // 打完 id 索引要跟上
    expect(updatePageSoon).toHaveBeenCalledWith(SOURCE_PAGE.rel);
  });
});
