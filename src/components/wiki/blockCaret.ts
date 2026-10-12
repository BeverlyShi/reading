/**
 * blockCaret — 块前光标：代码块、表格、公式块、交互模块这类「整块」的前面也能停一个光标
 *
 * 文字段落哪怕在最顶上，光标也能停在第一个字前面，⏎ 一下整段下挪。整块就不行：
 * 代码块是文本块，光标只能进到代码里；表格、公式块、交互模块不是文本块，编辑器自带的
 * GapCursor 只在键盘走过去时出现，点不出来，还画成一条横线。
 *
 * 这里统一用 GapCursor 表示「停在某块前面」（代码块前面它本不认，手动造一个也照样能用：
 * 隐藏原生光标、打字自动开段落），样式在 App.css 改成和文字光标一样的竖线。
 * - 点正文左侧空白落到整块那一行（见 gutterClick），或在整块开头按 ← / 在第一行按 ↑：停到它前面；
 * - 停在块前按 ⏎：上方插一个空段落，光标仍停在块前（连按连挪）；
 * - 停在块前打字：在块上方新开一段（GapCursor 插件自带）；
 * - 停在块前按 ⌫：上面是空段落就删掉它（整块上挪），是文字就回到那段末尾；
 * - 停在块前按 → / ↓：进到块里。
 * 另外光标在代码块最开头时 ⏎ 也直接往上腾一行（光标留在代码里）。
 */

import { Extension, type Editor } from '@tiptap/react';
import { NodeSelection, Selection, TextSelection, type EditorState } from '@tiptap/pm/state';
import { GapCursor } from '@tiptap/pm/gapcursor';
import type { Node as PMNode } from '@tiptap/pm/model';

/** 「整块」：光标停不到它前面的那几类块 */
export function isBoxBlock(node: PMNode | null | undefined): node is PMNode {
  if (!node || !node.isBlock) return false;
  return Boolean(node.type.spec.code) || node.isAtom || node.type.name === 'table';
}

/** 停在 pos 处那一块的前面 */
export function blockCaretAt(state: EditorState, pos: number): GapCursor {
  return new GapCursor(state.doc.resolve(pos));
}

function dispatchSelection(editor: Editor, selection: Selection) {
  editor.view.dispatch(editor.state.tr.setSelection(selection).scrollIntoView());
  return true;
}

/** 光标在代码类块里、且这块是所在容器的第一块时，这块的起点；否则 null */
function leadingCodeBlockStart(state: EditorState): number | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.type.spec.code || $from.index($from.depth - 1) !== 0) return null;
  return $from.before();
}

/** 停在块前（GapCursor 且后面是一块）时，那一块的起点；否则 null */
function caretBlockPos(state: EditorState): number | null {
  const { selection } = state;
  if (!(selection instanceof GapCursor) || !selection.$head.nodeAfter) return null;
  return selection.head;
}

/** 在 pos（某块的起点）前插一个空段落；caret 决定光标停在块前还是进新段落 */
function insertParagraphBefore(editor: Editor, pos: number, caret: 'block' | 'paragraph' | 'stay'): boolean {
  const { state } = editor;
  const $pos = state.doc.resolve(pos);
  const paragraph = state.schema.nodes.paragraph;
  if (!$pos.parent.canReplaceWith($pos.index(), $pos.index(), paragraph)) return false;
  const node = paragraph.create();
  const tr = state.tr.insert(pos, node);
  if (caret === 'paragraph') tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  else if (caret === 'block') tr.setSelection(new GapCursor(tr.doc.resolve(pos + node.nodeSize)));
  else tr.setSelection(TextSelection.create(tr.doc, state.selection.from + node.nodeSize));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

function enter(editor: Editor): boolean {
  const at = caretBlockPos(editor.state);
  if (at !== null) return insertParagraphBefore(editor, at, 'block');
  const start = leadingCodeBlockStart(editor.state);
  if (start !== null && editor.state.selection.$from.parentOffset === 0) return insertParagraphBefore(editor, start, 'stay');
  return false;
}

function backspace(editor: Editor): boolean {
  const { state } = editor;
  const at = caretBlockPos(state);
  if (at === null) return false;
  const before = state.doc.resolve(at).nodeBefore;
  if (!before) return true; // 已经在最顶上，吞掉，别让浏览器乱删
  if (before.type.name === 'paragraph' && before.content.size === 0) {
    const from = at - before.nodeSize;
    const tr = state.tr.delete(from, at);
    tr.setSelection(new GapCursor(tr.doc.resolve(from)));
    editor.view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (before.isTextblock) return dispatchSelection(editor, TextSelection.create(state.doc, at - 1));
  return false;
}

/** 从块前往里走：原子块整块选中，其余进到块里第一个能放光标的地方 */
function enterBlock(editor: Editor): boolean {
  const { state } = editor;
  const at = caretBlockPos(state);
  if (at === null) return false;
  const node = state.doc.nodeAt(at)!;
  if (node.isAtom) return dispatchSelection(editor, NodeSelection.create(state.doc, at));
  return dispatchSelection(editor, Selection.near(state.doc.resolve(at + 1)));
}

/** 从块前往上走：有上一块就落到它末尾，没有就原地不动 */
function leaveUp(editor: Editor): boolean {
  const { state } = editor;
  const at = caretBlockPos(state);
  if (at === null) return false;
  if (!state.doc.resolve(at).nodeBefore) return true;
  return dispatchSelection(editor, Selection.near(state.doc.resolve(at), -1));
}

/** 代码块第一行按 ↑ / 开头按 ←：这块是容器第一块时停到它前面 */
function toCaretFromCode(editor: Editor, key: 'up' | 'left'): boolean {
  const start = leadingCodeBlockStart(editor.state);
  if (start === null) return false;
  const { $from } = editor.state.selection;
  const stays = key === 'left' ? $from.parentOffset === 0 : !$from.parent.textBetween(0, $from.parentOffset).includes('\n');
  if (!stays) return false;
  return dispatchSelection(editor, blockCaretAt(editor.state, start));
}

export const BlockCaret = Extension.create({
  name: 'blockCaret',
  // 要抢在代码块自己的 ⏎（换行）、GapCursor 插件的方向键与核心键位之前
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => enter(editor),
      Backspace: ({ editor }) => backspace(editor),
      ArrowUp: ({ editor }) => leaveUp(editor) || toCaretFromCode(editor, 'up'),
      ArrowLeft: ({ editor }) => leaveUp(editor) || toCaretFromCode(editor, 'left'),
      ArrowDown: ({ editor }) => enterBlock(editor),
      ArrowRight: ({ editor }) => enterBlock(editor),
    };
  },
});
