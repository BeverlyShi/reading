import { useCallback, useEffect } from 'react';
import { isEditableTarget } from '@/lib/keyboard';
import type { BubbleState } from '@/types/translation';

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
  /**
   * 正文是不是屏幕上当前这一页。false（停在某个知识页标签上）时本 hook 整条链让路：
   * Esc 归标签页——两边都监听 window，不让路一次 Esc 会双触发；方向键与空格同理，
   * 不让路就会去翻背后那本看不见的书。
   */
  active?: boolean;
  /**
   * 嵌入模式（阅读器装在主题工作区的标签里）：Esc 链只关选区条 / 气泡、关目录，到此为止——
   * 不退沉浸（嵌入不沉浸），更不调 onClose 离开这一屏。
   */
  embedded?: boolean;
}

export function useKeyboardShortcuts({
  goNext, goPrev, onClose,
  tocOpen, setTocOpen,
  immersive, setImmersive,
  bubble, closeBubble,
  active = true,
  embedded = false,
}: UseKeyboardShortcutsInput) {
  const handleKey = useCallback((e: KeyboardEvent) => {
    // 正文不在屏幕上当前这一页时，整条链让路——守卫必须在 Esc 判断之前：翻页那几个键
    // 同样不该生效，否则停在知识页标签上敲空格，背后那本书会跟着翻
    if (!active) return;
    // Escape: close action bar / translation bubble → exit immersive → close TOC → exit reader
    if (e.key === 'Escape') {
      if (bubble.showActionBar || bubble.visible) { closeBubble(); return; }
      if (!embedded && immersive) { setImmersive(false); return; }
      if (tocOpen) { setTocOpen(false); return; }
      if (!embedded) onClose();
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
  }, [goPrev, goNext, onClose, tocOpen, immersive, bubble.showActionBar, bubble.visible, closeBubble, active, embedded]);

  useEffect(() => {
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleKey]);
}
