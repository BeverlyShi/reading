import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { JSONContent } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import { WikiEditor } from '../WikiEditor';
import { openEditorsFor } from '../citeSource';
import { MODULE_HTML_LIMIT } from '@/services/wiki/interactiveModule';

vi.mock('@/stores/wikiStore', () => ({ useWikiStore: (select: (state: { root: null }) => unknown) => select({ root: null }) }));
vi.mock('../InteractiveModuleFrame', () => ({
  InteractiveModuleFrame: ({ state, onStateChange }: { state: { count?: number }; onStateChange?: (state: { count: number }) => void }) => (
    <button onClick={() => onStateChange?.({ count: (state.count ?? 0) + 1 })}>计数 {state.count ?? 0}</button>
  ),
}));

describe('Tiptap 交互容器编辑', () => {
  it('块内保存 React 草稿，显示后可以切回代码；非法和超限输入可修复', async () => {
    const save = vi.fn();
    const view = render(<WikiEditor document={{ type: 'doc', content: [{ type: 'interactiveModule', attrs: { format: 'react' } }, { type: 'paragraph' }] }}
      onDocumentChange={save} names={new Map()} rel="questions/react-code.md" onOpenPage={vi.fn()} />);
    const code = 'export function Pattern() { return <button>示例</button>; }';
    const input = await screen.findByRole('textbox', { name: '模块代码' });
    fireEvent.change(input, { target: { value: code } });
    expect(save.mock.lastCall?.[0].content[0].attrs.code).toBe(code);
    await waitFor(() => expect(screen.getByRole('button', { name: '显示' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '显示' }));
    await screen.findByRole('button', { name: '计数 0' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: '编辑代码' }));
    expect(screen.getByRole('textbox', { name: '模块代码' })).toHaveValue(code);
    fireEvent.change(screen.getByRole('textbox', { name: '模块代码' }), { target: { value: 'export function Pattern() { return <div>' } });
    await waitFor(() => expect(screen.getByRole('textbox', { name: '模块代码' })).toHaveValue('export function Pattern() { return <div>'));
    fireEvent.click(screen.getByRole('button', { name: '显示' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: '模块代码' })).toBeVisible();
    const savedBefore = save.mock.lastCall?.[0];
    fireEvent.change(screen.getByRole('textbox', { name: '模块代码' }), { target: { value: 'x'.repeat(MODULE_HTML_LIMIT + 1) } });
    expect(screen.getByRole('alert')).toHaveTextContent('512 KB');
    expect(save.mock.lastCall?.[0]).toEqual(savedBefore);
    view.unmount();
  });

  it('从实际斜杠菜单插入空容器，并可在后面的段落继续输入', async () => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    const rel = 'questions/interactive-slash.md';
    const save = vi.fn();
    const view = render(<WikiEditor document={{ type: 'doc', content: [{ type: 'paragraph' }] }} onDocumentChange={save}
      names={new Map()} rel={rel} onOpenPage={vi.fn()} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const editor = openEditorsFor(rel)[0];
    await act(async () => { editor.chain().focus().insertContent('/交互').run(); });
    await act(async () => { fireEvent.mouseDown(await screen.findByText('自定义模块')); });
    expect(screen.getByRole('textbox', { name: '模块代码' })).toBeVisible();
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
    act(() => { editor.commands.insertContent('模块之后的正文'); });
    expect(save.mock.lastCall?.[0].content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'interactiveModule' }),
      expect.objectContaining({ type: 'paragraph', content: [{ type: 'text', text: '模块之后的正文' }] }),
    ]));
    view.unmount();
  });

  it('模块交互进入原生保存和撤销；重开保留布局，删除不影响相邻正文', async () => {
    const rel = 'questions/interactive-state.md';
    const save = vi.fn();
    const document: JSONContent = { type: 'doc', content: [
      { type: 'interactiveModule', attrs: { html: '<p>测试</p>', state: { count: 1 }, layout: 'right', width: 45 } },
      { type: 'paragraph', content: [{ type: 'text', text: '相邻正文' }] },
    ] };
    const props = { document, onDocumentChange: save, names: new Map(), rel, onOpenPage: vi.fn() };
    const view = render(<WikiEditor {...props} />);
    await waitFor(() => expect(openEditorsFor(rel)).toHaveLength(1));
    const editor = openEditorsFor(rel)[0];
    fireEvent.click(screen.getByRole('button', { name: '计数 1' }));
    expect(save.mock.lastCall?.[0].content[0].attrs.state).toEqual({ count: 2 });
    act(() => { editor.view.dispatch(closeHistory(editor.state.tr)); editor.commands.undo(); });
    expect(screen.getByRole('button', { name: '计数 1' })).toBeVisible();
    act(() => { editor.commands.redo(); });
    const saved = save.mock.lastCall?.[0];
    view.unmount();
    const reopened = render(<WikiEditor {...props} document={saved} />);
    await screen.findByRole('button', { name: '计数 2' });
    expect(reopened.container.querySelector('.node-interactiveModule')).toHaveAttribute('data-layout', 'right');
    fireEvent.click(screen.getByRole('button', { name: '删除模块' }));
    expect(save.mock.lastCall?.[0].content).toEqual([{ type: 'paragraph', attrs: { blockId: null }, content: [{ type: 'text', text: '相邻正文' }] }]);
    reopened.unmount();
  });
});
