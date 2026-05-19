import { useCallback, useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import { MindmapToolbar } from './MindmapToolbar';
import { MindmapRenderer } from './MindmapRenderer';
import type { Book } from '@/types/book';
import type { MindmapNode } from '@/types/mindmap';

interface MindmapPanelProps {
  book: Book;
  manualSync: () => void;
  onJumpToSource: (node: MindmapNode) => void;
  /** Called after the panel open/close animation completes so epubjs can reflow */
  onTransitionEnd?: () => void;
  /** Available width of the reader+panel area */
  containerWidth: number;
}

const PANEL_WIDTH = 360;
const PANEL_MIN   = 320;
const READER_MIN  = 400;

export function MindmapPanel({
  book,
  manualSync,
  onJumpToSource,
  onTransitionEnd,
  containerWidth,
}: MindmapPanelProps) {
  const panelOpen  = useMindmapStore(s => s.panelOpen);
  const togglePanel = useMindmapStore(s => s.togglePanel);

  // overlay when the screen can't fit reader (min 400px) + panel (min 320px)
  const isOverlay = containerWidth < READER_MIN + PANEL_MIN;

  const panelRef = useRef<HTMLDivElement>(null);

  // Guard: only fire reflow on the panel div's own transition, not bubbled children
  const handleTransitionEnd = useCallback((e: React.TransitionEvent) => {
    if (e.currentTarget !== e.target) return;
    if (e.propertyName === 'width' || e.propertyName === 'transform') {
      onTransitionEnd?.();
    }
  }, [onTransitionEnd]);

  // Focus panel when opening for keyboard accessibility
  useEffect(() => {
    if (panelOpen && panelRef.current) {
      panelRef.current.focus();
    }
  }, [panelOpen]);

  const panelWidth = panelOpen
    ? (isOverlay ? PANEL_WIDTH : Math.min(PANEL_WIDTH, containerWidth - READER_MIN))
    : 0;

  // Always mounted — width CSS transition drives open/close animation.
  // overflow-hidden clips content during close; epubjs reflow fires on transitionend.
  return (
    <div
      ref={panelRef}
      tabIndex={panelOpen ? 0 : -1}
      onKeyDown={e => {
        if (!panelOpen) return;
        if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
          e.preventDefault();
          e.stopPropagation();
          useMindmapStore.getState().undoLastOperation();
        }
      }}
      onTransitionEnd={handleTransitionEnd}
      className={cn(
        'flex flex-col bg-background border-l border-border/40 outline-none overflow-hidden',
        'transition-[width] duration-[250ms] ease-in-out',
        isOverlay ? 'absolute right-0 top-0 bottom-0 z-20 shadow-xl' : 'relative shrink-0',
        !panelOpen && 'border-l-0',
      )}
      style={{ width: panelWidth, minWidth: 0 }}
    >
      <MindmapToolbar
        book={book}
        manualSync={manualSync}
        onClose={togglePanel}
      />
      {panelOpen && <MindmapRenderer onJumpToSource={onJumpToSource} manualSync={manualSync} />}
    </div>
  );
}
