/**
 * gutterClick — 点正文两侧的空白，光标落到这一行
 *
 * 正文栏最宽 720px 居中，两侧空白属于外层卡片 / 滚动容器，不在编辑器里，点上去光标哪儿也不去。
 * 常见编辑器的口径是：点左边落行首、点右边落行尾。点在代码块、表格这类整块左边时，
 * 光标停到这块前面，再按 ⏎ 整块下挪（见 blockCaret）。
 *
 * 只接管「点在装着这只编辑器的外层空白上、高度又落在正文范围内」的情况；
 * 点到页头、侧栏、浮层、滚动条，或正文上下方的空白都不管。
 */

import type { Editor } from '@tiptap/react';
import { Selection, type EditorState } from '@tiptap/pm/state';
import { blockCaretAt, isBoxBlock } from './blockCaret';

/** 点中的位置落在哪个整块里（最里层那块），返回它的起点 */
function boxBlockAt(state: EditorState, hit: { pos: number; inside: number }): number | null {
  if (hit.inside >= 0 && isBoxBlock(state.doc.nodeAt(hit.inside))) return hit.inside;
  const $pos = state.doc.resolve(hit.pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    if (isBoxBlock($pos.node(depth))) return $pos.before(depth);
  }
  return null;
}

/** 接管了返回 true，否则交回默认行为 */
export function placeCaretFromGutter(editor: Editor, event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0 || !editor.isEditable) return false;
  const { view } = editor;
  const target = event.target;
  if (!(target instanceof Element) || target === view.dom || !target.contains(view.dom)) return false;
  // 点在外层自己的滚动条上：滚动条算这个元素，但在可视宽度之外
  if (event.clientX - target.getBoundingClientRect().left >= target.clientWidth) return false;

  const rect = view.dom.getBoundingClientRect();
  if (rect.width === 0 || event.clientY < rect.top || event.clientY > rect.bottom) return false;
  const left = Math.min(Math.max(event.clientX, rect.left + 1), rect.right - 1);
  const hit = view.posAtCoords({ left, top: event.clientY });
  if (!hit) return false;

  event.preventDefault();
  const { state } = view;
  const box = event.clientX < rect.left ? boxBlockAt(state, hit) : null;
  const selection = box !== null ? blockCaretAt(state, box) : Selection.near(state.doc.resolve(hit.pos));
  view.dispatch(state.tr.setSelection(selection).scrollIntoView());
  view.focus();
  return true;
}
