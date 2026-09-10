/**
 * 键盘事件的共用判定：阅读器翻页与 wiki 标签页快捷键都要问「焦点是不是在能打字的地方」，
 * 原来只长在 useKeyboardShortcuts 里，抽出来两处共用一份口径。
 */

/** 焦点在输入框/编辑器/按钮这类原生控件上：单键快捷键（翻页、Esc）该让路给它们 */
export function isEditableTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A') return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute?.('role') === 'textbox' || el.getAttribute?.('role') === 'combobox') return true;
  if (el.closest?.('[contenteditable="true"]')) return true;
  return false;
}
