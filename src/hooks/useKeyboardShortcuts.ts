import { useCallback, useEffect } from 'react';
import type { BubbleState } from '@/types/translation';

function isEditableTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A') return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute('role') === 'textbox' || el.getAttribute('role') === 'combobox') return true;
  if (el.closest('[contenteditable="true"]')) return true;
  return false;
}

interface UseKeyboardShortcutsInput {
  goNext: () => void;
  goPrev: () => void;
  onClose: () => void;
  tocOpen: boolean;
  setTocOpen: (v: boolean) => void;
  immersive: boolean;
  setImmersive: (v: boolean) => void;
  bubble: BubbleState;
  closeBubble: () => void;
  /** 放大态（阅读栏铺满主体）：Esc 先缩小，别一步把阅读栏整个关掉 */
  maximized?: boolean;
  onExitMaximize?: () => void;
}

export function useKeyboardShortcuts({
  goNext, goPrev, onClose,
  tocOpen, setTocOpen,
  immersive, setImmersive,
  bubble, closeBubble,
  maximized, onExitMaximize,
}: UseKeyboardShortcutsInput) {
  const handleKey = useCallback((e: KeyboardEvent) => {
    // Escape: close action bar / translation bubble → exit immersive → close TOC → 缩小 → exit reader
    if (e.key === 'Escape') {
      if (bubble.showActionBar || bubble.visible) { closeBubble(); return; }
      if (immersive) { setImmersive(false); return; }
      if (tocOpen) { setTocOpen(false); return; }
      if (maximized && onExitMaximize) { onExitMaximize(); return; }
      onClose();
      return;
    }

    // No page-turning while TOC is open or focus is on an editable element
    if (tocOpen) return;
    if (isEditableTarget(e)) return;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
        e.preventDefault();
        goNext();
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        e.preventDefault();
        goPrev();
        break;
      case ' ':
        e.preventDefault();
        if (e.shiftKey) goPrev(); else goNext();
        break;
    }
  }, [goPrev, goNext, onClose, tocOpen, immersive, bubble.showActionBar, bubble.visible, closeBubble,
      maximized, onExitMaximize]);

  useEffect(() => {
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleKey]);
}
