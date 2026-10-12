/**
 * codeBlockAboveKeys — 代码块顶在最上面时，给它上方腾出一行
 *
 * 代码块是文本块，⏎ 只在代码里换行、↑ 也走不出去（GapCursor 只管表格、图片这类非文本块），
 * 所以它要是正文（或引用块、容器）的第一块，光标就再也到不了它上面。这里补两个键：
 * - 光标在代码块最开头按 ⏎：上方插一个空段落，光标留在代码块里（整块往下挪一行）；
 * - 光标在代码块第一行按 ↑：上方插一个空段落，光标跳过去。
 * 上面已经有别的块时不接管，交回默认行为。
 */

import { Extension, type Editor } from '@tiptap/react';
import { TextSelection } from '@tiptap/pm/state';

export function insertParagraphAbove(editor: Editor, key: 'enter' | 'up'): boolean {
  const { state } = editor;
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.parent.type.name !== 'codeBlock') return false;
  if (key === 'enter' ? $from.parentOffset !== 0 : $from.parent.textBetween(0, $from.parentOffset).includes('\n')) return false;

  const index = $from.index($from.depth - 1);
  if (index !== 0) return false;
  const paragraph = state.schema.nodes.paragraph;
  if (!$from.node($from.depth - 1).canReplaceWith(index, index, paragraph)) return false;

  const at = $from.before();
  const node = paragraph.create();
  const tr = state.tr.insert(at, node);
  tr.setSelection(TextSelection.create(tr.doc, key === 'up' ? at + 1 : $from.pos + node.nodeSize));
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

export const CodeBlockAboveKeys = Extension.create({
  name: 'codeBlockAboveKeys',
  // 要抢在代码块自己的 ⏎（换行）与核心键位之前
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => insertParagraphAbove(editor, 'enter'),
      ArrowUp: ({ editor }) => insertParagraphAbove(editor, 'up'),
    };
  },
});
