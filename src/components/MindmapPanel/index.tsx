import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import { getPanelWidth, savePanelWidth } from '@/services/bookService';
import { MindmapToolbar } from './MindmapToolbar';
import { MindmapOutline } from './MindmapOutline';
import { MindmapFullscreen } from './MindmapFullscreen';
import type { Book } from '@/types/book';
import type { NewMindmapNode } from '@/types/mindmap';
import type { OutlineExpandMode } from './MindmapOutline';

interface MindmapPanelProps {
  book: Book;
  activePanel: 'mindmap' | 'chat';
  onJumpToSource: (node: NewMindmapNode) => void;
  onClosePanel: () => void;
  /** Called after the panel open/close animation completes so epubjs can reflow */
  onTransitionEnd?: () => void;
  /** Available width of the reader+panel area */
  containerWidth: number;
  /** Current reading chapter href, for outline highlight */
  activeHref: string | null;
}

const PANEL_WIDTH = 360;
const PANEL_MIN   = 320;
const READER_MIN  = 400;


export function MindmapPanel({
  book,
  activePanel,
  onJumpToSource,
  onClosePanel,
  onTransitionEnd,
  containerWidth,
  activeHref,
}: MindmapPanelProps) {
  const panelOpen   = useMindmapStore(s => s.panelOpen);

  const [isFullscreen, setIsFullscreen]   = useState(false);
  const [targetNodeId, setTargetNodeId]   = useState<string | null>(null);
  const [userPanelWidth, setUserPanelWidth] = useState(PANEL_WIDTH);
  const [isResizing, setIsResizing]        = useState(false);
  const [outlineExpandMode, setOutlineExpandMode] = useState<OutlineExpandMode>('level1');

  // Load persisted panel width on mount
  useEffect(() => {
    getPanelWidth(PANEL_WIDTH).then(setUserPanelWidth);
  }, []);

  useEffect(() => {
    setOutlineExpandMode('level1');
  }, [book.id]);

  // Keep a ref so resize handlers always read the latest value without stale closures
  const userPanelWidthRef = useRef(userPanelWidth);
  userPanelWidthRef.current = userPanelWidth;

  const openFullscreen = useCallback((nodeId: string | null = null) => {
    setTargetNodeId(nodeId);
    setIsFullscreen(true);
  }, []);

  const closeFullscreen = useCallback(() => {
    setIsFullscreen(false);
    setTargetNodeId(null);
  }, []);

  // overlay when the screen can't fit reader (min 400px) + panel (min 320px)
  const isOverlay = containerWidth < READER_MIN + PANEL_MIN;

  // Max panel width: smaller of 60% of container or (container − reader min)
  const maxPanelWidth = Math.min(
    Math.floor(containerWidth * 0.6),
    containerWidth - READER_MIN,
  );
  const maxPanelWidthRef = useRef(maxPanelWidth);
  maxPanelWidthRef.current = maxPanelWidth;

  // Effective panel width: clamp user preference into current constraints
  const clampedWidth = Math.max(PANEL_MIN, Math.min(userPanelWidth, maxPanelWidth));
  const panelWidth   = panelOpen
    ? (isOverlay ? PANEL_WIDTH : clampedWidth)
    : 0;

  // ── Resize handle handlers ──────────────────────────────────────────────
  const resizeStartRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const handleResizeStart = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    resizeStartRef.current = { startX: e.clientX, startWidth: userPanelWidthRef.current };
    setIsResizing(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  }, []);

  const handleResizeMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeStartRef.current) return;
    const { startX, startWidth } = resizeStartRef.current;
    const dx = startX - e.clientX; // drag left → panel grows
    const newWidth = Math.max(PANEL_MIN, Math.min(startWidth + dx, maxPanelWidthRef.current));
    setUserPanelWidth(newWidth);
  }, []);

  const handleResizeEnd = useCallback(() => {
    if (!resizeStartRef.current) return;
    resizeStartRef.current = null;
    setIsResizing(false);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    savePanelWidth(userPanelWidthRef.current);
  }, []);

  const handleResizeDoubleClick = useCallback(() => {
    setUserPanelWidth(PANEL_WIDTH);
    savePanelWidth(PANEL_WIDTH);
  }, []);

  // ── Transition / focus ──────────────────────────────────────────────────
  const panelRef = useRef<HTMLDivElement>(null);

  const handleTransitionEnd = useCallback((e: React.TransitionEvent) => {
    if (e.currentTarget !== e.target) return;
    if (e.propertyName === 'width' || e.propertyName === 'transform') {
      onTransitionEnd?.();
    }
  }, [onTransitionEnd]);

  useEffect(() => {
    if (panelOpen && panelRef.current) {
      panelRef.current.focus();
    }
  }, [panelOpen]);

  // Always mounted — width CSS transition drives open/close animation.
  // overflow-hidden clips content during close; epubjs reflow fires on transitionend.
  return (
    <div
      ref={panelRef}
      tabIndex={panelOpen ? 0 : -1}
      data-no-close-bubble
      onKeyDown={e => {
        if (!panelOpen) return;
        // Cmd+Z: 撤销用户编辑（暂无实现，保留占位）
        if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onTransitionEnd={handleTransitionEnd}
      className={cn(
        'flex flex-col bg-background border-l border-border/40 outline-none overflow-hidden',
        isOverlay ? 'absolute right-0 top-0 bottom-0 z-20 shadow-xl' : 'relative shrink-0',
        !panelOpen && 'border-l-0',
      )}
      style={{
        width: panelWidth,
        minWidth: 0,
        // Disable transition while resizing to keep drag feel instant
        transition: isResizing ? 'none' : 'width 250ms ease-in-out',
      }}
    >
      {/* Resize handle — only when panel is open in non-overlay mode */}
      {!isOverlay && panelOpen && (
        <div
          className="absolute left-0 top-0 bottom-0 w-[10px] z-10 cursor-col-resize group"
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
          onDoubleClick={handleResizeDoubleClick}
        >
          {/* Visual: 2px accent line that appears on hover */}
          <div className="absolute left-0 top-0 bottom-0 w-[2px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 bg-primary/50" />
        </div>
      )}

      <MindmapToolbar
        activePanel={activePanel}
        outlineExpandMode={outlineExpandMode}
        onOutlineExpandModeChange={setOutlineExpandMode}
        onClose={onClosePanel}
        onExpandFullscreen={() => openFullscreen(null)}
      />
      {panelOpen && activePanel === 'mindmap' && (
        <MindmapOutline
          activeHref={activeHref}
          expandMode={outlineExpandMode}
          onExpandModeChange={setOutlineExpandMode}
          onJumpToSource={onJumpToSource}
        />
      )}
      {panelOpen && activePanel === 'chat' && (
        <div className="flex-1 min-h-0 flex items-center justify-center px-6 text-center">
          <div>
            <SparklesPlaceholder />
            <p className="mt-3 text-sm font-medium text-foreground/80">问答功能即将上线</p>
            <p className="mt-1 text-xs text-muted-foreground">稍后可以在这里围绕选中文本继续提问。</p>
          </div>
        </div>
      )}

      {isFullscreen && (
        <MindmapFullscreen
          bookTitle={book.title}
          targetNodeId={targetNodeId}
          onClose={closeFullscreen}
          onJumpToSource={onJumpToSource}
        />
      )}
    </div>
  );
}

function SparklesPlaceholder() {
  return (
    <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg border border-foreground/10 bg-foreground/[0.08]">
      <Sparkles className="h-4 w-4 text-foreground/50" />
    </div>
  );
}
