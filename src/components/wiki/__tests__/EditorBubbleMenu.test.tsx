import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';

import { EditorBubbleMenu, bubbleItems } from '@/components/wiki/EditorBubbleMenu';
import { wikiEditorExtensions } from '@/components/wiki/wikiEditorExtensions';
import { createSlashMenu } from '@/components/wiki/slashMenu';

// jsdom 不排版，ProseMirror 的坐标计算与浮层定位都要这几样
const rects = () => [] as unknown as DOMRectList;
const rect = () => new DOMRect(0, 0, 0, 0);
Range.prototype.getClientRects = rects;
Range.prototype.getBoundingClientRect = rect;
Element.prototype.getClientRects = rects;
(Text.prototype as unknown as { getClientRects: () => DOMRectList }).getClientRects = rects;

function Harness({ editable, suppressed, onReady }: {
  editable: boolean;
  suppressed: boolean;
  onReady: (editor: Editor) => void;
}) {
  const [suggesting, setSuggesting] = useState(false);
  const [slashMenu] = useState(() => createSlashMenu({ getKind: () => 'wiki', onActiveChange: setSuggesting }));
  const editor = useEditor({
    extensions: [...wikiEditorExtensions, slashMenu],
    content: '<p>hello world</p>',
    editable,
  });
  useEffect(() => { if (editor) onReady(editor); }, [editor, onReady]);

  return (
    <>
      <EditorBubbleMenu editor={editor} kind="wiki" suppressed={suppressed || suggesting} />
      <EditorContent editor={editor} />
    </>
  );
}

async function mount({ editable = true, suppressed = false } = {}) {
  let editor: Editor | null = null;
  const onReady = vi.fn((instance: Editor) => { editor = instance; });
  await act(async () => { render(<Harness editable={editable} suppressed={suppressed} onReady={onReady} />); });
  return editor as unknown as Editor;
}

/** 选中 "hello"：气泡菜单要浮出来的那个场景 */
async function selectWord(editor: Editor) {
  await act(async () => { editor.chain().focus().setTextSelection({ from: 1, to: 6 }).run(); });
}

const boldButton = () => screen.queryByRole('button', { name: '加粗' });

describe('EditorBubbleMenu', () => {
  it('插入面板保留正文焦点，键盘和鼠标使用同一个选中项', async () => {
    const editor = await mount();
    await act(async () => { editor.commands.setContent('<p></p>'); });
    await act(async () => { editor.chain().focus().insertContent('/').run(); });
    const first = await screen.findByRole('option', { name: /正文/ });
    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(editor.view.dom).toHaveFocus();
    await act(async () => { fireEvent.keyDown(editor.view.dom, { key: 'ArrowDown' }); });
    expect(screen.getByRole('option', { name: /标题 1/ })).toHaveAttribute('aria-selected', 'true');
    await act(async () => { fireEvent.pointerMove(screen.getByRole('option', { name: /分割线/ })); });
    expect(screen.getByRole('option', { name: /分割线/ })).toHaveAttribute('aria-selected', 'true');
    await act(async () => { fireEvent.keyDown(editor.view.dom, { key: 'Enter' }); });
    expect(editor.getJSON().content?.some(node => node.type === 'horizontalRule')).toBe(true);
    expect(editor.state.doc.textContent).not.toContain('/');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('正文里的关键词驱动筛选，无结果时可退格恢复并按 Escape 关闭', async () => {
    const editor = await mount();
    await act(async () => { editor.commands.setContent('<p></p>'); });
    await act(async () => { editor.chain().focus().insertContent('/fgx').run(); });
    expect(await screen.findByRole('option', { name: /分割线/ })).toBeVisible();
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await act(async () => { editor.commands.insertContent('zzz'); });
    expect(await screen.findByText('没有匹配的内容，试试其他关键词')).toBeVisible();
    expect(screen.queryByRole('option')).toBeNull();
    await act(async () => {
      const { from } = editor.state.selection;
      editor.commands.deleteRange({ from: from - 3, to: from });
    });
    expect(await screen.findByRole('option', { name: /分割线/ })).toHaveAttribute('aria-selected', 'true');
    expect(editor.view.dom).toHaveFocus();
    await act(async () => { fireEvent.keyDown(editor.view.dom, { key: 'Escape' }); });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(editor.state.doc.textContent).toBe('/fgx');
  });

  it('输入 / 后菜单保持打开，选择列表后仍可继续输入', async () => {
    const editor = await mount();
    await act(async () => { editor.commands.setContent('<p></p>'); });
    await act(async () => { editor.chain().focus().insertContent('/').run(); });
    const item = await screen.findByText('无序列表');
    expect(item).toBeVisible();
    await act(async () => { fireEvent.mouseDown(item); });
    await act(async () => { editor.commands.insertContent('列表内容'); });
    expect(editor.isActive('bulletList')).toBe(true);
    expect(editor.state.doc.textContent).toBe('列表内容');
    expect(screen.queryByText('无序列表')).toBeNull();
  });

  it('选区为空时不出', async () => {
    const editor = await mount();
    await act(async () => { editor.chain().focus().setTextSelection(3).run(); });
    await act(async () => { await new Promise(r => setTimeout(r, 400)); });
    expect(boldButton()).toBeNull();
  });

  it('选中一段就浮出加粗/斜体/链接三项', async () => {
    const editor = await mount();
    await selectWord(editor);
    await waitFor(() => expect(boldButton()).not.toBeNull());
    expect(screen.getByRole('button', { name: '斜体' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '链接' })).toBeInTheDocument();
  });

  it('只读态不出', async () => {
    const editor = await mount({ editable: false });
    await selectWord(editor);
    await act(async () => { await new Promise(r => setTimeout(r, 400)); });
    expect(boldButton()).toBeNull();
  });

  it('补全或斜杠菜单开着时不出', async () => {
    const editor = await mount({ suppressed: true });
    await selectWord(editor);
    await act(async () => { await new Promise(r => setTimeout(r, 400)); });
    expect(boldButton()).toBeNull();
  });

  it('点加粗就加粗，激活态跟着亮', async () => {
    const editor = await mount();
    await selectWord(editor);
    await waitFor(() => expect(boldButton()).not.toBeNull());
    expect(boldButton()).toHaveAttribute('aria-pressed', 'false');

    await act(async () => { fireEvent.click(boldButton()!); });
    expect(editor.isActive('bold')).toBe(true);
    await waitFor(() => expect(boldButton()).toHaveAttribute('aria-pressed', 'true'));
  });

  it('点链接就把选中的字当查询词打回去，交给 `[[` 补全接管', async () => {
    const editor = await mount();
    await selectWord(editor);
    await waitFor(() => expect(boldButton()).not.toBeNull());

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '链接' })); });
    expect(editor.state.doc.textContent).toBe('[[hello world');
  });

  it('「引用」恒排第一、两种编辑器一样；「补出处」已退役', () => {
    expect(bubbleItems('wiki').map(i => i.id)).toEqual(['cite', 'bold', 'italic', 'strike', 'wikiLink']);
    expect(bubbleItems('output').map(i => i.id)).toEqual(['cite', 'bold', 'italic', 'strike', 'wikiLink']);
  });
});
