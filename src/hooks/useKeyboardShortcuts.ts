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
   * 这条 Esc 在 window 捕获阶段处理：关掉了东西就截断传播，承载页的 Esc（关标签）收不到这一次；
   * 没东西可关就放行，归承载页。
   */
  embedded?: boolean;
  /**
   * 嵌入模式下正处于专注态（整屏阅读）：Esc 链关完选区条 / 气泡、目录还有一步——退出专注，同样截断传播，
   * 承载页的 Esc（关标签）收不到这一次。不在专注态就不给。
   */
  onExitFocus?: () => void;
}

export function useKeyboardShortcuts({
  goNext, goPrev, onClose,
  tocOpen, setTocOpen,
  immersive, setImmersive,
  bubble, closeBubble,
  active = true,
  embedded = false,
  onExitFocus,
}: UseKeyboardShortcutsInput) {
  const handleKey = useCallback((e: KeyboardEvent) => {
    // 正文不在屏幕上当前这一页时，整条链让路——守卫必须在 Esc 判断之前：翻页那几个键
    // 同样不该生效，否则停在知识页标签上敲空格，背后那本书会跟着翻
    if (!active) return;
    // Escape: close action bar / translation bubble → exit immersive → close TOC → exit reader
    if (e.key === 'Escape') {
      // 嵌入模式的 Esc 归下面的捕获阶段监听
      if (embedded) return;
      if (bubble.showActionBar || bubble.visible) { closeBubble(); return; }
      if (immersive) { setImmersive(false); return; }
      if (tocOpen) { setTocOpen(false); return; }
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
  }, [goPrev, goNext, onClose, tocOpen, immersive, bubble.showActionBar, bubble.visible, closeBubble, active, embedded]);

  useEffect(() => {
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleKey]);

  // 嵌入模式的 Esc：承载页（主题工作区标签）同样在 window 上听 keydown，两边注册先后随重渲染而变，
  // 只有抢在捕获阶段先处理、用掉就截断传播，才能保证「这次 Esc 已被阅读器用掉」承载页一定收不到
  const handleEmbeddedEscape = useCallback((e: KeyboardEvent) => {
    if (!active || e.key !== 'Escape') return;
    if (bubble.showActionBar || bubble.visible) closeBubble();
    else if (tocOpen) setTocOpen(false);
    else if (onExitFocus) onExitFocus();
    else return; // 没东西可关：放行给承载页
    e.preventDefault();
    e.stopPropagation();
  }, [active, bubble.showActionBar, bubble.visible, closeBubble, tocOpen, setTocOpen, onExitFocus]);

  useEffect(() => {
    if (!embedded) return;
    window.addEventListener('keydown', handleEmbeddedEscape, true);
    return () => window.removeEventListener('keydown', handleEmbeddedEscape, true);
  }, [embedded, handleEmbeddedEscape]);
}
