import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: null }) => unknown) => select({ root: null }),
}));

describe('TipTap 原生编辑', () => {
  it.each([
    ['无序列表', 'bulletList'],
    ['分割线', 'horizontalRule'],
  ])('原生主题输入 / 后可选择%s并保存对应节点', async (label, nodeType) => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    const rel = 'questions/native-slash.md';
    const onDocumentChange = vi.fn();
    const view = render(<WikiEditor
      document={{ type: 'doc', content: [{ type: 'paragraph' }] }}
      onDocumentChange={onDocumentChange}
      names={new Map()}
      rel={rel}
      onOpenPage={vi.fn()}
    />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const editor = openEditorsFor(rel)[0];
    await act(async () => { editor.chain().focus().insertContent('/').run(); });
    const item = await screen.findByText(label);
    expect(item).toBeVisible();
    await act(async () => { fireEvent.mouseDown(item); });
    const saved = onDocumentChange.mock.lastCall?.[0] as JSONContent;
    expect(saved.content?.some(node => node.type === nodeType)).toBe(true);
    expect(editor.state.doc.textContent).not.toContain('/');
    expect(screen.queryByText(label)).toBeNull();
    view.unmount();
  });

  it('编辑正文后保留合并单元格、列宽与多段内容，重新挂载不经过 Markdown', async () => {
    const rel = 'questions/native-editor.md';
    const document: JSONContent = { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '可以编辑' }] },
      { type: 'table', content: [{ type: 'tableRow', content: [{
        type: 'tableCell', attrs: { colspan: 2, rowspan: 1, colwidth: [160, 200] }, content: [
          { type: 'paragraph', content: [{ type: 'text', text: '第一段', marks: [{ type: 'bold' }] }] },
          { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] },
        ],
      }] }] },
    ] };
    const onDocumentChange = vi.fn();
    const onChange = vi.fn();
    const props = { document, onDocumentChange, onChange, names: new Map(), rel, onOpenPage: vi.fn() };
    const view = render(<WikiEditor {...props} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const editor = openEditorsFor(rel)[0];
    const originalTable = editor.getJSON().content![1];
    act(() => { editor.view.dispatch(editor.state.tr.insertText('新的', 1)); });
    const saved = onDocumentChange.mock.lastCall?.[0] as JSONContent;
    expect(saved.content?.[0].content?.[0].text).toBe('新的可以编辑');
    expect(saved.content?.[1]).toEqual(originalTable);
    expect(onChange).not.toHaveBeenCalled();
    view.unmount();
    const reopened = render(<WikiEditor {...props} document={saved} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    expect(openEditorsFor(rel)[0].getJSON()).toEqual(saved);
    expect(reopened.container.querySelector('td')).toHaveAttribute('colspan', '2');
    expect(reopened.container.querySelectorAll('td p')).toHaveLength(2);
    reopened.unmount();
  });
});
