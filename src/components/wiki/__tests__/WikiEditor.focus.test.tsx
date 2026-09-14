/**
 * WikiEditor.focus.test.tsx — 一次性聚焦意图 focusEnd：编辑器挂好后光标落到正文末尾并回调；只读或没给意图不抢焦点。
 */
import { render, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import { WikiEditor } from '../WikiEditor';

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (state: { root: string | null }) => unknown) => select({ root: null }),
}));

// 聚焦会顺带把光标滚进视野，jsdom 的 Range 没有排版测量
beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

function renderEditor(props: Partial<React.ComponentProps<typeof WikiEditor>>) {
  const result = render(<WikiEditor rel="concepts/新概念.md" body={'第一段\n\n第二段'} names={new Map()} onOpenPage={vi.fn()} {...props} />);
  const dom = result.container.querySelector('.tiptap') as HTMLElement & { editor: Editor };
  return { ...result, editor: dom.editor };
}

describe('WikiEditor · focusEnd', () => {
  it('带意图：光标落到正文末尾并回调一次', async () => {
    const onFocusedEnd = vi.fn();
    const { editor } = renderEditor({ focusEnd: true, onFocusedEnd });
    await waitFor(() => expect(onFocusedEnd).toHaveBeenCalledOnce());
    const end = editor.state.doc.content.size - 1;
    expect(editor.state.selection.from).toBe(end);
    expect(editor.state.selection.empty).toBe(true);
  });

  it('没给意图或只读：不聚焦也不回调', async () => {
    const onFocusedEnd = vi.fn();
    renderEditor({ onFocusedEnd });
    renderEditor({ focusEnd: true, readOnly: true, onFocusedEnd });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(onFocusedEnd).not.toHaveBeenCalled();
  });
});
