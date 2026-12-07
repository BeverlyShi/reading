/**
 * useBackShortcut — 只有一个入口的二级页（管理源、资料）的返回快捷键：Esc 与 ⌘[（Windows/Linux 上 Ctrl+[），同浏览器后退。
 *
 * 让位：输入框 / 可编辑区里按的不接（Esc 留给输入框自己）；页面上开着弹层（对话框、菜单、下拉）时不接——
 * Esc 先关弹层，这一下不该连页面一起退回去。助手悬浮面板（.ag-panel）不算弹层。
 * 给 null 就不挂（页面不在二级页状态时）。key 告诉调用方是哪一种：有勾选时 Esc 可以先清勾选。
 */
import { useEffect } from 'react';
import { useLatest } from '@/hooks/useLatest';

export type BackKey = 'escape' | 'bracket';

const OPEN_LAYER = '[role="dialog"]:not(.ag-panel), [role="alertdialog"], [role="menu"], [role="listbox"]';

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || !!target.closest('input, textarea, select, [contenteditable="true"]');
}

export function useBackShortcut(onBack: ((key: BackKey) => void) | null): void {
  const latest = useLatest(onBack);
  const active = !!onBack;

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const escape = event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      const bracket = event.key === '[' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      if (!escape && !bracket) return;
      if (isEditable(event.target)) return;
      if (document.querySelector(OPEN_LAYER)) return;
      event.preventDefault();
      latest.current?.(escape ? 'escape' : 'bracket');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);
}
