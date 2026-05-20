import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, AlignStartVertical, AlignStartHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getMindmapLayoutDirection, saveMindmapLayoutDirection } from '@/services/bookService';
import { MindmapRenderer } from './MindmapRenderer';
import type { MindmapNode } from '@/types/mindmap';

interface MindmapFullscreenProps {
  bookTitle: string;
  targetNodeId: string | null;
  onClose: () => void;
  onJumpToSource: (node: MindmapNode) => void;
  manualSync: () => void;
}

export function MindmapFullscreen({
  bookTitle,
  targetNodeId,
  onClose,
  onJumpToSource,
  manualSync,
}: MindmapFullscreenProps) {
  const [direction, setDirection] = useState<'left-right' | 'top-down'>('left-right');

  // Load persisted layout direction on mount
  useEffect(() => {
    getMindmapLayoutDirection().then(setDirection);
  }, []);

  function toggleDirection() {
    const next = direction === 'left-right' ? 'top-down' : 'left-right';
    setDirection(next);
    saveMindmapLayoutDirection(next);
  }

  // Esc to close — editing Esc is consumed by MindmapRenderer's input handler (stopPropagation)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Prevent body scroll while open
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = ''; };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-background/80 backdrop-blur-sm"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="absolute inset-4 rounded-xl bg-background border border-border/40 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="h-10 flex items-center px-4 gap-3 border-b border-border/40 shrink-0">
          <span className="text-sm font-medium truncate flex-1 text-foreground/80">{bookTitle}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            title={direction === 'left-right' ? '切换为竖向' : '切换为横向'}
            onClick={toggleDirection}
          >
            {direction === 'left-right'
              ? <AlignStartVertical className="h-3.5 w-3.5" />
              : <AlignStartHorizontal className="h-3.5 w-3.5" />
            }
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Mind map canvas */}
        <div className="flex-1 min-h-0 flex flex-col">
          <MindmapRenderer
            direction={direction}
            initialTargetNodeId={targetNodeId}
            onJumpToSource={node => { onClose(); onJumpToSource(node); }}
            manualSync={manualSync}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
