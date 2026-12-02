import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import { REF_CLIPBOARD_MIME, decodeRefPayload, isBookRefPayload, type RefPayload } from '@/services/wiki/refClipboard';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { findBlockIndex, findBlockText } from '@/services/wiki/blockIds';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';

/** 这个文件复制的全是 wiki 页，解出来的一律是页出处那一份（书出处由 refClipboard 的单测钉） */
function decodePayload(data: Pick<DataTransfer, 'getData'>): RefPayload | null {
  const payload = decodeRefPayload(data.getData(REF_CLIPBOARD_MIME));
  return payload && !isBookRefPayload(payload) ? payload : null;
}

/** wiki 根目录：只读页复制要往磁盘写块 id 时才用得上，逐个用例现设 */
const root = vi.hoisted(() => ({ current: null as string | null }));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: string | null }) => unknown) => select({ root: root.current }),
}));

const readFile = vi.hoisted(() => vi.fn());
const writeFile = vi.hoisted(() => vi.fn());
vi.mock('@/services/wiki/wikiService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile,
  writeFile,
}));
const markUserEdit = vi.hoisted(() => vi.fn());
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit,
}));

const SOURCE_TEXT = '复制这段文字，保留它的来源。';

function clipboardData() {
  const data = new Map<string, string>();
  return {
    clearData: () => data.clear(),
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
  };
}

async function renderPage(rel: string, native: boolean, text = '', kind?: 'wiki' | 'output') {
  const onChange = vi.fn();
  const onDocumentChange = vi.fn();
  const result = render(<WikiEditor
    rel={rel}
    body={text}
    document={native ? markdownToDoc(text) : undefined}
    onChange={onChange}
    onDocumentChange={onDocumentChange}
    names={new Map()}
    onOpenPage={vi.fn()}
    kind={kind}
  />);
  await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
  return { ...result, editor: openEditorsFor(rel)[0], onChange, onDocumentChange };
}

/**
 * 只读打开的一页（素材栏点开、右侧预览栏、旧格式只读渲染都是这一种）。
 * 只读编辑器不进注册表（那张表是给自动保存用的），实例只能从 DOM 上取——Tiptap 把自己挂在
 * view.dom.editor 上。
 */
function renderReadOnly(rel: string, text: string, citable = true) {
  const result = render(<WikiEditor
    rel={rel}
    body={text}
    readOnly
    citable={citable}
    names={new Map()}
    onOpenPage={vi.fn()}
  />);
  const dom = result.container.querySelector('.tiptap') as HTMLElement & { editor: Editor };
  return { ...result, editor: dom.editor };
}

/** 在这只编辑器里选中 text 那一段并复制，返回剪贴板 */
function copyFrom(editor: Editor, text: string) {
  const data = clipboardData();
  act(() => {
    editor.commands.setTextSelection({ from: 1, to: 1 + text.length });
    fireEvent.copy(editor.view.dom, { clipboardData: data });
  });
  return data;
}

describe('跨页面复制携带出处', () => {
  beforeEach(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    root.current = null;
    readFile.mockReset().mockResolvedValue('');
    writeFile.mockReset().mockResolvedValue(undefined);
    markUserEdit.mockReset().mockResolvedValue(undefined);
  });

  it.each([
    ['questions/其他主题.md', true],
    ['sources/来源页.md', false],
    ['concepts/概念页.md', false],
    ['entities/实体页.md', false],
  ] as const)('从 %s 复制到主题，整段与短句都是正文 + 句尾角标', async (rel, native) => {
    const source = await renderPage(rel, native, SOURCE_TEXT);
    const target = await renderPage('questions/当前主题.md', true);

    // 整段与句内一小句粘出来的形状一样：复制的粒度不该决定粘贴的形态
    for (const text of [SOURCE_TEXT, '复制这段文字']) {
      const data = copyFrom(source.editor, text);
      const payload = decodePayload(data)!;
      const blockId = source.editor.getJSON().content![0].attrs!.blockId;
      expect(payload).toMatchObject({ rel, blocks: [{ blockId, text: SOURCE_TEXT }] });
      expect(native ? source.onDocumentChange : source.onChange).toHaveBeenCalled();

      act(() => {
        target.editor.commands.clearContent();
        const event = new Event('paste', { cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: data });
        target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
      });
      const first = target.onDocumentChange.mock.lastCall![0].content[0];
      expect(first.type).toBe('paragraph');
      expect(first.content[0].text).toBe(text);
      expect(first.content[1]).toMatchObject({
        type: 'wikiLink', attrs: { target: payload.title, blockId },
      });
      await waitFor(() => expect(target.container.querySelector('sup')).not.toBeNull());
    }
  });

  it.each([undefined, 'output'] as const)('Markdown 页面（kind=%s）也保留跨页出处，同页/外部粘贴不添加出处', async kind => {
    const source = await renderPage('concepts/复制源.md', false, SOURCE_TEXT);
    const target = await renderPage('concepts/目标页.md', false, '', kind);
    const data = copyFrom(source.editor, SOURCE_TEXT);
    act(() => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
    });
    expect(target.onChange.mock.lastCall![0]).toContain('[[复制源#^');

    act(() => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      source.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
      target.editor.commands.clearContent();
      target.editor.view.pasteHTML('<p>外部文字</p>', new Event('paste') as ClipboardEvent);
    });
    expect(source.editor.getJSON().content![0].type).toBe('paragraph');
    expect(source.editor.getJSON().content![0].content).toHaveLength(1);
    expect(target.onChange.mock.lastCall![0].trim()).toBe('外部文字');
  });

  it('并列主题复制短句，只保留标准 HTML 剪贴板格式时仍显示角标并可保存重开', async () => {
    const target = await renderPage('questions/左侧主题.md', true);
    const source = await renderPage('questions/右侧主题.md', true, SOURCE_TEXT);
    const data = copyFrom(source.editor, '复制这段文字');
    const blockId = source.editor.getJSON().content![0].attrs!.blockId;
    const standardData = clipboardData();
    standardData.setData('text/html', data.getData('text/html'));
    standardData.setData('text/plain', data.getData('text/plain'));
    act(() => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: standardData });
      target.editor.view.pasteHTML(standardData.getData('text/html'), event as ClipboardEvent);
    });
    await waitFor(() => expect(target.container.querySelector('sup')).not.toBeNull());
    const saved = target.onDocumentChange.mock.lastCall![0];
    expect(saved.content[0].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'wikiLink', attrs: expect.objectContaining({ blockId }) }),
    ]));
    target.unmount();
    const reopened = render(<WikiEditor
      rel="questions/左侧主题.md" document={saved} onDocumentChange={vi.fn()}
      names={new Map()} onOpenPage={vi.fn()}
    />);
    await waitFor(() => expect(reopened.container.querySelector('sup')).not.toBeNull());
    expect(source.onDocumentChange.mock.lastCall![0].content[0].attrs.blockId).toBe(blockId);
  });

  it('只读打开的页面复制：块 id 现打一个并写回源文件', async () => {
    root.current = '/wiki';
    const disk = `---\ntype: concept\n---\n\n${SOURCE_TEXT}\n`;
    readFile.mockResolvedValue(disk);
    const source = renderReadOnly('sources/只读素材.md', SOURCE_TEXT);
    const data = copyFrom(source.editor, '复制这段文字');

    const payload = decodePayload(data)!;
    const blockId = payload.blocks[0].blockId;
    expect(blockId).toBeTruthy();
    await waitFor(() => expect(writeFile).toHaveBeenCalled());
    const [, rel, written] = writeFile.mock.calls[0];
    expect(rel).toBe('sources/只读素材.md');
    expect(written).toBe(disk.replace(SOURCE_TEXT, `${SOURCE_TEXT} ^${blockId}`));
    // 不 markUserEdit 的话，自己写下去的这一版会被对账当成外部 agent 改的
    await waitFor(() => expect(markUserEdit).toHaveBeenCalled());
  });

  it('同一页另有可编辑编辑器开着：不写盘，id 打进那只编辑器由它自己存', async () => {
    root.current = '/wiki';
    const rel = 'sources/两栏同页.md';
    const editable = await renderPage(rel, false, SOURCE_TEXT);
    const readOnly = renderReadOnly(rel, SOURCE_TEXT);
    const data = copyFrom(readOnly.editor, '复制这段文字');

    const blockId = decodePayload(data)!.blocks[0].blockId;
    await waitFor(() => expect(editable.editor.getJSON().content![0].attrs!.blockId).toBe(blockId));
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('待审查页的块（citable=false）复制不带出处，也不打块 id', async () => {
    root.current = '/wiki';
    const source = renderReadOnly('sources/待审查.md', SOURCE_TEXT, false);
    const data = copyFrom(source.editor, '复制这段文字');

    expect(data.getData(REF_CLIPBOARD_MIME)).toBe('');
    expect(source.editor.getJSON().content![0].attrs!.blockId).toBeFalsy();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([
    ['无序列表', '- **Harness 定义**：包在模型外的执行系统。', false],
    ['有序列表', '1. **Harness 定义**：包在模型外的执行系统。', false],
    ['嵌套列表', '- 外层\n  - **Harness 定义**：包在模型外的执行系统。', false],
    ['任务列表', '- [ ] **Harness 定义**：包在模型外的执行系统。', false],
    ['主题列表', '- **Harness 定义**：包在模型外的执行系统。', true],
    ['列表续行', '- **Harness 定义**：\n  包在模型外的执行系统。', false],
  ] as const)('%s 复制整项/短句携带出处，保存重开仍能定位来源', async (_label, body, native) => {
    const rel = 'concepts/Harness.md';
    const source = await renderPage(rel, native, body);
    const target = await renderPage('questions/列表引用.md', true);
    let from = 0;
    let fullText = '';
    let lastBlockId = '';
    source.editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.textContent.startsWith('Harness')) {
        from = pos + 1;
        fullText = node.textContent;
      }
    });
    for (const whole of [true, false]) {
      const data = clipboardData();
      act(() => {
        source.editor.commands.setTextSelection({ from, to: from + (whole ? fullText.length : 10) });
        fireEvent.copy(source.editor.view.dom, { clipboardData: data });
      });
      const payload = decodePayload(data);
      expect(payload?.blocks).toHaveLength(1);
      const blockId = payload!.blocks[0].blockId;
      lastBlockId = blockId;
      const saved = native
        ? serializeNativeTopic({ format: 'reading-topic', version: 1, head: '', doc: source.onDocumentChange.mock.lastCall![0] })
        : source.onChange.mock.lastCall![0];
      expect(findBlockText(saved, blockId), saved).toContain('包在模型外的执行系统');
      expect(findBlockIndex(saved, blockId)).toBe(1);
      if (!native) {
        act(() => { source.editor.commands.setContent(markdownToDoc(saved)); });
        expect(source.editor.view.dom.querySelector(`[data-block-id="${blockId}"]`)).not.toBeNull();
      }
      act(() => {
        target.editor.commands.clearContent();
        const event = new Event('paste', { cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: data });
        target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
      });
      // 整项与短句都是正文 + 句尾角标，不再落引用块
      await waitFor(() => expect(target.container.querySelector('sup')).not.toBeNull());
    }
    const document = source.editor.getJSON();
    const savedBody = source.onChange.mock.lastCall?.[0];
    source.unmount();
    const onLocated = vi.fn();
    const reopened = render(<WikiEditor
      rel={rel}
      body={savedBody}
      document={native ? document : undefined}
      names={new Map()}
      onOpenPage={vi.fn()}
      locate={{ blockId: lastBlockId, seq: 1 }}
      onLocated={onLocated}
    />);
    await waitFor(() => expect(onLocated).toHaveBeenCalled());
    expect(reopened.container.querySelector(`[data-block-id="${lastBlockId}"]`)).not.toBeNull();
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts.some(element =>
      (element as Element).getAttribute('data-block-id') === lastBlockId)).toBe(true);
  });

  it('一次复制多个列表项时保留列表结构和首项来源', async () => {
    const source = await renderPage('sources/列表.md', false, '- 第一项\n- 第二项');
    const target = await renderPage('questions/多项引用.md', true);
    const data = clipboardData();
    act(() => {
      source.editor.commands.selectAll();
      fireEvent.copy(source.editor.view.dom, { clipboardData: data });
    });
    const payload = decodePayload(data)!;
    expect(payload.blocks.map(block => block.text)).toEqual(['第一项', '第二项']);
    act(() => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
    });
    // 列表结构原样保留，块数一一对应时每一项各挂自己的角标
    const first = target.editor.getJSON().content![0];
    expect(first.type).toBe('bulletList');
    expect(target.editor.state.doc.firstChild!.childCount).toBe(2);
    const cited: string[] = [];
    target.editor.state.doc.descendants(node => {
      if (node.type.name === 'wikiLink' && node.attrs.blockId) cited.push(node.attrs.blockId);
    });
    expect(cited).toEqual(payload.blocks.map(block => block.blockId));
  });

  it('复制链接：纯文本是显示文字，HTML 里也是显示文字，粘回还是同一个链接', async () => {
    const source = await renderPage('questions/链接源.md', true, '1. [[agent session设计]]\n2. [[agent工具设计|工具设计]]');
    const target = await renderPage('questions/链接目标.md', true);
    const data = clipboardData();
    act(() => {
      source.editor.commands.selectAll();
      fireEvent.copy(source.editor.view.dom, { clipboardData: data });
    });
    expect(data.getData('text/plain')).not.toContain('[[');
    expect(data.getData('text/plain')).toContain('agent session设计');
    expect(data.getData('text/plain')).toContain('工具设计');
    expect(data.getData('text/html')).toContain('>agent session设计</span>');
    expect(data.getData('text/html')).toContain('>工具设计</span>');

    act(() => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
    });
    const raws: string[] = [];
    target.editor.state.doc.descendants(node => {
      // 带块 id 的是跨页粘贴补的出处角标，另有用例管
      if (node.type.name === 'wikiLink' && !node.attrs.blockId) raws.push(node.attrs.raw);
    });
    expect(raws).toEqual(['[[agent session设计]]', '[[agent工具设计|工具设计]]']);
  });
});
