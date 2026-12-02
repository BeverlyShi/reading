/**
 * 正文链接一键导入：悬停卡的三种状态与只读页、编辑器里的导入 / 换链接 / 撤销 / 失败 / 导入中链接被删。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from '@tiptap/react';

const { importBooks, toastMock, books } = vi.hoisted(() => {
  const toastMock = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() });
  return { importBooks: vi.fn(), toastMock, books: [] as Array<{ id: string; title: string; sourceUrl?: string }> };
});

vi.mock('@/stores/bookStore', () => ({
  useBookStore: { getState: () => ({ importBooks, books }) },
}));
vi.mock('sonner', () => ({ toast: toastMock }));

import { WikiEditor } from '@/components/wiki/WikiEditor';
import { LinkImportCard } from '@/components/wiki/ExternalLinkHint';
import { importLinkIntoPage, relinkPage } from '@/components/wiki/linkImportActions';
import { openEditorsFor } from '@/components/wiki/citeSource';
import { findLinkRuns, normalizeLinkUrl } from '@/services/wiki/linkImport';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { __resetWikiLayoutV2Cache, setWikiLayoutV2Cached } from '@/services/wiki/wikiLayoutFlag';
import { useLinkImportStore } from '@/stores/linkImportStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

const URL_A = 'https://code.claude.com/docs/en/skills';
const REL = 'Agent/Skills 调研.md';
const BODY = `按 [Claude Code Skills 文档](${URL_A}) 的说法。\n\n资料来源：[Claude Code Skills 文档](http://code.claude.com/docs/en/skills/)，[MCP](https://modelcontextprotocol.io/x)。`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

async function mountEditor(body = BODY, readOnly = false): Promise<Editor | null> {
  render(<WikiEditor body={body} readOnly={readOnly} names={new Map()} rel={REL} onOpenPage={vi.fn()} />);
  await waitFor(() => expect(document.querySelector('.ProseMirror a[href]')).not.toBeNull());
  return readOnly ? null : openEditorsFor(REL)[0];
}

function markdownOf(editor: Editor): string {
  return docToMarkdown(editor.getJSON());
}

beforeEach(() => {
  useWikiStore.setState({ root: '/w' });
  useLinkImportStore.setState({ jobs: {} });
  importBooks.mockReset();
  toastMock.mockReset();
  books.length = 0;
});

afterEach(() => {
  __resetWikiLayoutV2Cache();
});

describe('悬停卡的三种状态', () => {
  const topicA = { rel: 'Agent/主题.md', title: 'agent catch up', bookIds: ['mine'] } as WikiPage;
  const topicB = { rel: 'MCP/主题.md', title: 'MCP 工具设计', bookIds: ['other'] } as WikiPage;
  const cardBooks = [
    { id: 'other', title: 'MCP Skills 扩展概念', sourceUrl: 'https://modelcontextprotocol.io/x' },
    { id: 'mine', title: '本主题那篇', sourceUrl: 'https://mine.example.com/post' },
  ];

  beforeEach(() => {
    useWikiIndexStore.setState({
      index: { byRel: new Map([[topicA.rel, topicA], [topicB.rel, topicB]]), byType: { question: [topicA, topicB] } } as unknown as WikiIndex,
    });
  });

  const renderCard = (url: string) => render(
    <LinkImportCard url={url} rel={REL} getTopicRel={() => topicA.rel} books={cardBooks as never} />,
  );

  it('没收录：网址一行 + 「导入到本主题」，没有别的说明', () => {
    renderCard(URL_A);
    expect(screen.getByText(URL_A)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导入到本主题' })).toBeInTheDocument();
    expect(screen.queryByText(/已在资料库/)).toBeNull();
  });

  it('别的主题已收录：灰字写主题名 + 「链接到已收录的这篇」', () => {
    renderCard('http://modelcontextprotocol.io/x/');
    expect(screen.getByText('已在资料库，属于「MCP 工具设计」主题')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '链接到已收录的这篇' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '导入到本主题' })).toBeNull();
  });

  it('本主题已收录：只有按钮，不出那行灰字', () => {
    renderCard('https://mine.example.com/post#a');
    expect(screen.getByRole('button', { name: '链接到已收录的这篇' })).toBeInTheDocument();
    expect(screen.queryByText(/已在资料库/)).toBeNull();
  });

  it('导入中：按钮禁用写「正在导入」，旁边「可以先接着写」', () => {
    useLinkImportStore.setState({ jobs: { [normalizeLinkUrl(URL_A)]: { status: 'busy' } } });
    renderCard(URL_A);
    expect(screen.getByRole('button', { name: '正在导入' })).toBeDisabled();
    expect(screen.getByText('可以先接着写')).toBeInTheDocument();
  });

  it('失败：红点灰字写原因，按钮变「重试」', () => {
    useLinkImportStore.setState({ jobs: { [normalizeLinkUrl(URL_A)]: { status: 'failed', reason: '网页打不开' } } });
    renderCard(URL_A);
    expect(screen.getByText('没导入成功：网页打不开。链接保持原样。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
  });
});

describe('只读页不出按钮', () => {
  async function hover(readOnly: boolean) {
    await mountEditor(`看 [文档](${URL_A})`, readOnly);
    const anchor = document.querySelector('.ProseMirror a[href]')!;
    fireEvent.mouseOver(anchor);
    await act(async () => { await new Promise(r => setTimeout(r, 350)); });
  }

  it('只读：只有网址小黑条', async () => {
    await hover(true);
    await waitFor(() => expect(screen.getAllByText(URL_A).length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: '导入到本主题' })).toBeNull();
  });

  it('可编辑：出带按钮的卡片', async () => {
    await hover(false);
    await waitFor(() => expect(screen.getByRole('button', { name: '导入到本主题' })).toBeInTheDocument());
  });
});

describe('编辑器里导入与换链接', () => {
  it('导入中同网址链接后面出转圈；成功后全部换成指向导入的那份，文字不变；toast 撤销换回网址', async () => {
    setWikiLayoutV2Cached('/w', true);
    const editor = (await mountEditor())!;
    const pending = deferred<unknown[]>();
    importBooks.mockReturnValue(pending.promise);

    const run = importLinkIntoPage({ url: URL_A, rel: REL });
    // 同一网址连点两次只导一次
    void importLinkIntoPage({ url: `${URL_A}/#top`, rel: REL });
    await waitFor(() => expect(document.querySelectorAll('[data-link-import-spinner]')).toHaveLength(2));
    // 落点是当前页面所在的文件夹
    await waitFor(() => expect(importBooks).toHaveBeenCalledTimes(1));
    expect(importBooks.mock.calls[0][3]).toEqual({ destDir: 'Agent' });

    pending.resolve([{ filePath: URL_A, book: { id: 'n1', title: 'Skills 文档' } }]);
    await act(async () => { await run; });

    const markdown = markdownOf(editor);
    expect(markdown.match(/\[\[book:n1\|Claude Code Skills 文档\]\]/g)).toHaveLength(2);
    expect(markdown).not.toContain('code.claude.com');
    expect(markdown).toContain('[MCP](https://modelcontextprotocol.io/x)');
    expect(document.querySelectorAll('[data-link-import-spinner]')).toHaveLength(0);

    expect(toastMock).toHaveBeenCalledTimes(1);
    const [message, options] = toastMock.mock.calls[0];
    expect(message).toBe('已导入「Skills 文档」，本页 2 处链接改为指向它');
    act(() => { options.action.onClick(); });
    const back = markdownOf(editor);
    expect(back).toContain(`[Claude Code Skills 文档](${URL_A})`);
    expect(back).toContain('[Claude Code Skills 文档](http://code.claude.com/docs/en/skills/)');
    expect(back).not.toContain('book:n1');
  });

  it('⌘Z 也能撤回换链接', async () => {
    const editor = (await mountEditor())!;
    await act(async () => { await relinkPage({ rel: REL, url: URL_A, book: { id: 'b1', title: 'x' }, imported: false }); });
    expect(markdownOf(editor)).toContain('book:b1');
    expect(toastMock.mock.calls[0][0]).toBe('本页 2 处链接改为指向已收录的这篇');
    act(() => { editor.commands.undo(); });
    expect(markdownOf(editor)).not.toContain('book:b1');
    expect(markdownOf(editor)).toContain(`(${URL_A})`);
  });

  it('失败：链接保持原样，记下原因', async () => {
    const editor = (await mountEditor())!;
    const before = markdownOf(editor);
    importBooks.mockResolvedValue([{ filePath: URL_A, error: 'PARSE_FAILED', errorMessage: 'boom' }]);
    await act(async () => { await importLinkIntoPage({ url: URL_A, rel: REL }); });
    expect(markdownOf(editor)).toBe(before);
    expect(useLinkImportStore.getState().jobs[normalizeLinkUrl(URL_A)]).toEqual({ status: 'failed', reason: '网页打不开' });
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('导入中删掉一处链接：成功后只换还在的那处', async () => {
    const editor = (await mountEditor())!;
    const pending = deferred<unknown[]>();
    importBooks.mockReturnValue(pending.promise);
    const run = importLinkIntoPage({ url: URL_A, rel: REL });
    await waitFor(() => expect(importBooks).toHaveBeenCalled());

    // 用户把第一处链接连字删掉
    const [first] = findLinkRuns(editor.state.doc, normalizeLinkUrl(URL_A));
    act(() => { editor.view.dispatch(editor.state.tr.delete(first.from, first.to)); });

    pending.resolve([{ filePath: URL_A, book: { id: 'n2', title: '新的' } }]);
    await act(async () => { await run; });
    expect(markdownOf(editor).match(/book:n2/g)).toHaveLength(1);
    expect(toastMock.mock.calls[0][0]).toBe('已导入「新的」，本页 1 处链接改为指向它');
  });

  it('导入中链接全删了：资料照样收下，toast 不提链接', async () => {
    const editor = (await mountEditor(`只有一处 [文档](${URL_A})`))!;
    const pending = deferred<unknown[]>();
    importBooks.mockReturnValue(pending.promise);
    const run = importLinkIntoPage({ url: URL_A, rel: REL });
    await waitFor(() => expect(importBooks).toHaveBeenCalled());
    const [only] = findLinkRuns(editor.state.doc, normalizeLinkUrl(URL_A));
    act(() => { editor.view.dispatch(editor.state.tr.delete(only.from, only.to)); });

    pending.resolve([{ filePath: URL_A, book: { id: 'n3', title: '新的' } }]);
    await act(async () => { await run; });
    expect(markdownOf(editor)).not.toContain('book:n3');
    expect(toastMock.mock.calls[0]).toEqual(['已导入「新的」']);
  });

  it('网址其实已在库里（导入报重复）：不再导，直接链到那一篇', async () => {
    const editor = (await mountEditor())!;
    books.push({ id: 'old', title: '老的那篇' });
    importBooks.mockResolvedValue([{ filePath: URL_A, error: 'DUPLICATE', existingBookId: 'old' }]);
    await act(async () => { await importLinkIntoPage({ url: URL_A, rel: REL }); });
    expect(markdownOf(editor).match(/book:old/g)).toHaveLength(2);
    expect(toastMock.mock.calls[0][0]).toBe('本页 2 处链接改为指向已收录的这篇');
  });
});

describe('inCardZone：从链接挪到卡片的路上不收', () => {
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  const link = rect(100, 100, 200, 20); // 链接 100–300 × 100–120
  const card = rect(90, 126, 288, 70);  // 卡片在下方 6px

  it('链接、卡片、两者之间的空隙都算在里面', async () => {
    const { inCardZone } = await import('../ExternalLinkHint');
    expect(inCardZone(150, 110, link, card)).toBe(true);
    expect(inCardZone(150, 123, link, card)).toBe(true);
    expect(inCardZone(350, 150, link, card)).toBe(true);
  });

  it('离开这块区域就不算', async () => {
    const { inCardZone } = await import('../ExternalLinkHint');
    expect(inCardZone(150, 60, link, card)).toBe(false);
    expect(inCardZone(500, 110, link, card)).toBe(false);
    expect(inCardZone(150, 260, link, card)).toBe(false);
    expect(inCardZone(150, 60, link, null)).toBe(false);
  });
});
