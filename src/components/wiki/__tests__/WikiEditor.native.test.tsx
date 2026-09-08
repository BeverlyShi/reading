import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: null }) => unknown) => select({ root: null }),
}));

describe('TipTap 原生编辑', () => {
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
