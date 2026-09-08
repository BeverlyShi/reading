import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REF_CLIPBOARD_MIME, decodeRefPayload, parseExcerptSource } from '@/services/wiki/refClipboard';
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
    document={native ? { type: 'doc', content: [{
      type: 'paragraph', content: text ? [{ type: 'text', text }] : [],
    }] } : undefined}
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

  it('并列主题复制短句，只保留标准 HTML 剪贴板格式时仍显示角标并可保存重开', async () => {
    const target = await renderPage('questions/左侧主题.md', true);
    const source = await renderPage('questions/右侧主题.md', true, SOURCE_TEXT);
    const data = clipboardData();
    act(() => {
      source.editor.commands.setTextSelection({ from: 1, to: 7 });
      fireEvent.copy(source.editor.view.dom, { clipboardData: data });
    });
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
});
