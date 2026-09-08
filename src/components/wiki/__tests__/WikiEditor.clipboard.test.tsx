import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REF_CLIPBOARD_MIME, decodeRefPayload, parseExcerptSource } from '@/services/wiki/refClipboard';
import { markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import { findBlockIndex, findBlockText } from '@/services/wiki/blockIds';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: null }) => unknown) => select({ root: null }),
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

describe('跨页面复制携带出处', () => {
  beforeEach(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  });

  it.each([
    ['questions/其他主题.md', true],
    ['sources/来源页.md', false],
    ['concepts/概念页.md', false],
    ['entities/实体页.md', false],
  ] as const)('从 %s 复制到主题，整段显示引用块、短句显示角标', async (rel, native) => {
    const source = await renderPage(rel, native, SOURCE_TEXT);
    const target = await renderPage('questions/当前主题.md', true);

    for (const whole of [true, false]) {
      const text = whole ? SOURCE_TEXT : '复制这段文字';
      const data = clipboardData();
      act(() => {
        source.editor.commands.setTextSelection({ from: 1, to: 1 + text.length });
        fireEvent.copy(source.editor.view.dom, { clipboardData: data });
      });
      const payload = decodeRefPayload(data.getData(REF_CLIPBOARD_MIME))!;
      const blockId = source.editor.getJSON().content![0].attrs!.blockId;
      expect(payload).toMatchObject({ rel, blocks: [{ blockId, text: SOURCE_TEXT }] });
      expect(native ? source.onDocumentChange : source.onChange).toHaveBeenCalled();

      act(() => {
        target.editor.commands.clearContent();
        const event = new Event('paste', { cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: data });
        target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
      });
      const saved = target.onDocumentChange.mock.lastCall![0];
      const first = saved.content[0];
      if (whole) {
        expect(first.type).toBe('wikiContainer');
        expect(parseExcerptSource(first.attrs.attrsRaw)).toEqual({ rel, blockId });
        expect(first.content[0].content[0].text).toBe(text);
        await waitFor(() => expect(target.container.textContent).toContain(`出自《${payload.title}》`));
      } else {
        expect(first.type).toBe('paragraph');
        expect(first.content[0].text).toBe(text);
        expect(first.content[1]).toMatchObject({
          type: 'wikiLink', attrs: { target: payload.title, blockId },
        });
        await waitFor(() => expect(target.container.querySelector('sup')).not.toBeNull());
      }
    }
  });

  it.each([undefined, 'output'] as const)('Markdown 页面（kind=%s）也保留跨页出处，同页/外部粘贴不添加出处', async kind => {
    const source = await renderPage('concepts/复制源.md', false, SOURCE_TEXT);
    const target = await renderPage('concepts/目标页.md', false, '', kind);
    const data = clipboardData();
    act(() => {
      source.editor.commands.setTextSelection({ from: 1, to: 1 + SOURCE_TEXT.length });
      fireEvent.copy(source.editor.view.dom, { clipboardData: data });
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
    });
    expect(target.onChange.mock.lastCall![0]).toContain(':::excerpt{src=concepts/复制源.md block=');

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
      const payload = decodeRefPayload(data.getData(REF_CLIPBOARD_MIME));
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
      if (whole) {
        await waitFor(() => expect(target.container.textContent).toContain('出自《Harness》'));
      } else {
        await waitFor(() => expect(target.container.querySelector('sup')).not.toBeNull());
      }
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
    const payload = decodeRefPayload(data.getData(REF_CLIPBOARD_MIME))!;
    expect(payload.blocks.map(block => block.text)).toEqual(['第一项', '第二项']);
    act(() => {
      const event = new Event('paste', { cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: data });
      target.editor.view.pasteHTML(data.getData('text/html'), event as ClipboardEvent);
    });
    const first = target.editor.getJSON().content![0];
    expect(parseExcerptSource(first.attrs!.attrsRaw)).toEqual({ rel: payload.rel, blockId: payload.blocks[0].blockId });
    expect(first.content![0].type).toBe('bulletList');
    expect(target.editor.state.doc.firstChild!.firstChild!.childCount).toBe(2);
  });
});
