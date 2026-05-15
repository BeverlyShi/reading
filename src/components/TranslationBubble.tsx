import { Bookmark, X, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { BubbleState } from '@/types/translation';

const BUBBLE_W  = 272;
const ABOVE_GAP = 12;
const BELOW_GAP = 8;

interface TranslationBubbleProps {
  bubble: BubbleState;
  containerWidth: number;
  onSave: () => void;
  onClose: () => void;
  onRetry: () => void;
}

export function TranslationBubble({
  bubble, containerWidth,
  onSave, onClose, onRetry,
}: TranslationBubbleProps) {
  if (!bubble.visible) return null;

  const { x, y, selectedText, result, loading, error, savedId } = bubble;

  // Clamp horizontal so bubble never overflows left/right
  const clampedX = Math.max(BUBBLE_W / 2 + 8, Math.min(x, containerWidth - BUBBLE_W / 2 - 8));

  // Show above unless too close to top
  const showBelow = y < 130;
  const topStyle  = showBelow ? y + BELOW_GAP : y - ABOVE_GAP;
  const transform = showBelow ? 'translateX(-50%)' : 'translateX(-50%) translateY(-100%)';

  return (
    <div
      className={cn(
        'absolute z-30 pointer-events-auto',
        'rounded-xl border border-border/40 bg-background/95 backdrop-blur-xl shadow-xl',
        'animate-in fade-in zoom-in-95 duration-150',
      )}
      style={{
        width: BUBBLE_W,
        left: clampedX,
        top: topStyle,
        transform,
      }}
    >
      {/* Header: selected text + close */}
      <div className="flex items-start justify-between px-3 pt-2.5 pb-1 gap-2">
        <p className="text-xs text-muted-foreground truncate leading-relaxed flex-1">
          {selectedText.length > 60 ? selectedText.slice(0, 60) + '…' : selectedText}
        </p>
        <Button variant="ghost" size="icon" className="h-5 w-5 shrink-0 -mt-0.5" onClick={onClose}>
          <X className="h-3 w-3" />
        </Button>
      </div>

      <div className="px-3 pb-2.5">
        {/* Loading skeleton */}
        {loading && (
          <div className="space-y-1.5 py-1">
            <div className="h-4 w-4/5 rounded bg-muted animate-pulse" />
            <div className="h-3 w-2/5 rounded bg-muted animate-pulse" />
          </div>
        )}

        {/* Error */}
        {error && !loading && (
          <div className="flex items-center gap-2 py-1">
            <p className="text-xs text-destructive flex-1 leading-snug">{error}</p>
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={onRetry}>
              <RotateCcw className="h-3 w-3" />
            </Button>
          </div>
        )}

        {/* Result */}
        {result && !loading && (
          <div className="space-y-1 py-0.5">
            <p className="text-sm font-medium leading-snug">{result.translation}</p>
            {result.partOfSpeech && (
              <p className="text-[11px] text-muted-foreground">
                <span className="text-primary/70">{result.partOfSpeech}</span>
                {result.explanation && ` · ${result.explanation}`}
              </p>
            )}
          </div>
        )}

        {/* Actions */}
        {result && !loading && (
          <div className="flex justify-end mt-2">
            {savedId ? (
              <span className="text-[11px] text-muted-foreground">已收藏</span>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] gap-1"
                onClick={onSave}
              >
                <Bookmark className="h-3 w-3" />
                收藏
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
