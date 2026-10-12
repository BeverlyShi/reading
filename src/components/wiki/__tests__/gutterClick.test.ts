/**
 * 点正文两侧空白落光标：只认装着编辑器的外层、高度落在正文范围内；坐标换位置交给 posAtCoords（打桩）。
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { Editor } from '@tiptap/react';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';
import { placeCaretFromGutter } from '@/components/wiki/gutterClick';

const rect = (left: number, top: number, right: number, bottom: number) =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

function setup() {
  const outer = document.createElement('div');
  const head = document.createElement('div');
  const mount = document.createElement('div');
  outer.append(head, mount);
  document.body.append(outer);
  const editor = new Editor({ element: mount, extensions: wikiMarkdownExtensions, content: markdownToDoc('```\nabc\n```\n\n正文') });
  vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue(rect(200, 100, 900, 400));
  vi.spyOn(outer, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 1000, 800));
  Object.defineProperty(outer, 'clientWidth', { value: 990 });
  const posAtCoords = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 1, inside: 0 });
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return { outer, head, editor, posAtCoords };
}

/** 构造一次点在 target 上的按下事件（不真派发，target 手动指定） */
function click(target: Element, clientX: number, clientY: number) {
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX, clientY });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('placeCaretFromGutter', () => {
  it('点整块（代码块）左边的外层空白：光标停到这块前面', () => {
    const { outer, editor, posAtCoords } = setup();
    const event = click(outer, 120, 130);
    expect(placeCaretFromGutter(editor, event)).toBe(true);
    expect(posAtCoords).toHaveBeenCalledWith({ left: 201, top: 130 });
    expect(event.defaultPrevented).toBe(true);
    expect(editor.state.selection).toBeInstanceOf(GapCursor);
    expect(editor.state.selection.head).toBe(0);
  });

  it('点文字行左边：光标落到行首', () => {
    const { outer, editor, posAtCoords } = setup();
    const start = editor.state.doc.child(0).nodeSize;
    posAtCoords.mockReturnValue({ pos: start + 1, inside: start });
    expect(placeCaretFromGutter(editor, click(outer, 120, 300))).toBe(true);
    expect(editor.state.selection.$head.parent.textContent).toBe('正文');
    expect(editor.state.selection.$head.parentOffset).toBe(0);
  });

  it('点右边空白按行尾那一侧换位置', () => {
    const { outer, editor, posAtCoords } = setup();
    expect(placeCaretFromGutter(editor, click(outer, 950, 130))).toBe(true);
    expect(posAtCoords).toHaveBeenCalledWith({ left: 899, top: 130 });
  });

  it('不接管：正文上下方、不装编辑器的元素、外层滚动条', () => {
    const { outer, head, editor, posAtCoords } = setup();
    expect(placeCaretFromGutter(editor, click(outer, 120, 50))).toBe(false);
    expect(placeCaretFromGutter(editor, click(outer, 120, 450))).toBe(false);
    expect(placeCaretFromGutter(editor, click(head, 120, 130))).toBe(false);
    expect(placeCaretFromGutter(editor, click(outer, 995, 130))).toBe(false);
    expect(posAtCoords).not.toHaveBeenCalled();
  });
});
