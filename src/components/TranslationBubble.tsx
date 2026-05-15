import { Bookmark, X, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { BubbleState } from '@/types/translation';

// ── Layout constants ──────────────────────────────────────────────────────────
const BUBBLE_W   = 280;   // floating bubble width (px)
const ABOVE_GAP  = 12;    // gap: bubble-bottom → selection-top (show-above mode)
const BELOW_GAP  = 10;    // gap: selection-bottom → bubble-top (show-below mode)
const NAV_H      = 68;    // clearance for floating nav bar at container bottom
const TOP_MARGIN = 8;     // min distance from container top edge

// Form thresholds (source-text char count)
const WORD_LIMIT = 20;    // ≤ this  → word/phrase form
const PARA_LIMIT = 180;   // > this  → paragraph drawer form

// Max-height caps per form
const WORD_MAX_H = 220;
const SENT_MAX_H = 360;

// ── Types ─────────────────────────────────────────────────────────────────────
type BubbleForm = 'word' | 'sentence' | 'paragraph';

interface TranslationBubbleProps {
  bubble: BubbleState;
  containerWidth: number;
  containerHeight: number;
  onSave: () => void;
  onClose: () => void;
  onRetry: () => void;
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function getForm(text: string): BubbleForm {
  const len = text.trim().length;
  if (len <= WORD_LIMIT) return 'word';
  if (len <= PARA_LIMIT) return 'sentence';
  return 'paragraph';
}

/**
 * Estimate how many skeleton lines to show while translating.
 * Uses source length as a proxy for expected translation length (~1 line per 30 chars).
 */
function skelLines(text: string, minLines = 1, maxLines = 8): number {
  return Math.max(minLines, Math.min(maxLines, Math.ceil(text.length / 30)));
}

// ── Skeleton ──────────────────────────────────────────────────────────────────
function Skeleton({ lines }: { lines: number }) {
  return (
    <div className="space-y-1.5 py-1">
      {Array.from({ length: lines }).map((_, i) => (
        <div
          key={i}
          className={cn(
            'h-[14px] rounded bg-muted animate-pulse',
            i === lines - 1 ? 'w-3/5'     // last line shorter → natural paragraph feel
            : i % 3 === 1   ? 'w-11/12'
            : 'w-full',
          )}
        />
      ))}
    </div>
  );
}

// ── Translation result body (shared between forms) ────────────────────────────
function ResultBody({
  result, loading, error, onRetry, isDrawer = false,
}: {
  result: BubbleState['result'];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  isDrawer?: boolean;
}) {
  return (
    <>
      {error && !loading && (
        <div className="flex items-center gap-2 py-1">
          <p className={cn('flex-1 leading-snug text-destructive', isDrawer ? 'text-sm' : 'text-xs')}>
            {error}
          </p>
          <Button variant="ghost" size="icon" className={cn('shrink-0', isDrawer ? 'h-7 w-7' : 'h-6 w-6')} onClick={onRetry}>
            <RotateCcw className={isDrawer ? 'h-3.5 w-3.5' : 'h-3 w-3'} />
          </Button>
        </div>
      )}

      {result && !loading && (
        <div className={cn('space-y-1', isDrawer ? 'py-0' : 'py-0.5')}>
          <p className={cn('font-medium leading-relaxed whitespace-pre-wrap', isDrawer ? 'text-sm text-foreground' : 'text-sm')}>
            {result.translation}
          </p>
          {result.partOfSpeech && (
            <p className="text-[11px] text-muted-foreground">
              <span className="text-primary/70">{result.partOfSpeech}</span>
              {result.explanation && ` · ${result.explanation}`}
            </p>
          )}
        </div>
      )}
    </>
  );
}

// ── SaveAction (shared) ───────────────────────────────────────────────────────
function SaveAction({ savedId, onSave }: { savedId: string | null; onSave: () => void }) {
  return savedId ? (
    <span className="text-[11px] text-muted-foreground">已收藏</span>
  ) : (
    <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] gap-1" onClick={onSave}>
      <Bookmark className="h-3 w-3" />收藏
    </Button>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export function TranslationBubble({
  bubble, containerWidth, containerHeight,
  onSave, onClose, onRetry,
}: TranslationBubbleProps) {
  if (!bubble.visible) return null;

  const { x, y, selectedText, result, loading, error, savedId } = bubble;
  const form = getForm(selectedText);

  // ────────────────────────────────────────────────────────────────────────────
  // Form 3 — Paragraph: bottom drawer
  // Slides up from the container bottom; full-width; fixed height.
  // Chosen when the source text is long enough that the translation will
  // almost certainly require more vertical space than a floating bubble can
  // comfortably provide without occluding the reading content.
  // ────────────────────────────────────────────────────────────────────────────
  if (form === 'paragraph') {
    const drawerH = Math.round(Math.min(containerHeight * 0.52, 460));
    const lines   = skelLines(selectedText, 4, 10);

    return (
      <div
        className={cn(
          'absolute bottom-0 left-0 right-0 z-30 flex flex-col',
          'bg-background/97 backdrop-blur-xl border-t border-border/50 shadow-2xl',
          'animate-in slide-in-from-bottom-2 fade-in-0 duration-200 ease-out',
        )}
        style={{ height: drawerH }}
        onWheel={(e) => e.stopPropagation()}
      >
        {/* Drag-handle visual cue */}
        <div className="flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="w-9 h-[3px] rounded-full bg-border/55" />
        </div>

        {/* Source text preview + close */}
        <div className="flex items-start gap-2 px-4 pb-2 shrink-0">
          <p className="text-xs text-muted-foreground flex-1 line-clamp-2 leading-relaxed">
            {selectedText.length > 160 ? selectedText.slice(0, 160) + '…' : selectedText}
          </p>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 mt-0.5" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="h-px bg-border/30 shrink-0" />

        {/* Scrollable translation area — takes all remaining height */}
        <div
          className="flex-1 overflow-y-auto px-4 py-3 min-h-0"
          onWheel={(e) => e.stopPropagation()}
        >
          {loading && <Skeleton lines={lines} />}
          <ResultBody
            result={result} loading={loading} error={error}
            onRetry={onRetry} isDrawer
          />
        </div>

        {/* Actions footer — always pinned at bottom */}
        {result && !loading && (
          <div className="shrink-0 flex items-center justify-end px-4 py-2 border-t border-border/25">
            <SaveAction savedId={savedId} onSave={onSave} />
          </div>
        )}
      </div>
    );
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Forms 1 & 2 — Word / Sentence: floating bubble
  //
  // Positioning strategy:
  //   • Horizontal: clamp so the bubble never overflows left/right edge.
  //   • Vertical direction: prefer above (less disruptive to reading).
  //     Force below only when selection is in the top 22% of the container
  //     or available space above is under 100 px.
  //   • max-height: capped by available space in chosen direction AND a
  //     form-specific upper limit. Inner content scrolls when overflowing.
  //   • When show-above: `top = y - ABOVE_GAP` + `transform: translateY(-100%)`
  //     anchors the bubble-bottom just above the selection; the bubble grows
  //     upward and is clamped by max-height so it never clips the container top.
  //   • When show-below: `top = y + BELOW_GAP` anchors bubble-top just below
  //     the selection, clamped so the bubble never overlaps the nav bar.
  // ────────────────────────────────────────────────────────────────────────────

  // Horizontal
  const clampedX = Math.max(
    BUBBLE_W / 2 + 8,
    Math.min(x, containerWidth - BUBBLE_W / 2 - 8),
  );

  // Vertical space available in each direction
  const spaceAbove = y - ABOVE_GAP - TOP_MARGIN;
  const spaceBelow = containerHeight - y - BELOW_GAP - NAV_H;

  const showBelow = spaceAbove < 100 || y < containerHeight * 0.22;

  const formCap   = form === 'word' ? WORD_MAX_H : SENT_MAX_H;
  const maxHeight = Math.max(80, Math.min(formCap, showBelow ? spaceBelow : spaceAbove));

  const topPx = showBelow
    // Clamp so bubble doesn't slide under the nav bar
    ? Math.min(y + BELOW_GAP, containerHeight - maxHeight - NAV_H - 4)
    // Anchor bubble-bottom to just above the selection
    : y - ABOVE_GAP;

  const transform = showBelow
    ? 'translateX(-50%)'
    : 'translateX(-50%) translateY(-100%)';

  const lines = skelLines(selectedText);

  return (
    <div
      className={cn(
        'absolute z-30 pointer-events-auto flex flex-col',
        'rounded-xl border border-border/40 bg-background/95 backdrop-blur-xl shadow-xl',
        'animate-in fade-in zoom-in-95 duration-150',
      )}
      style={{ width: BUBBLE_W, left: clampedX, top: topPx, transform, maxHeight }}
      onWheel={(e) => e.stopPropagation()}
    >
      {/* ── Fixed header: source preview + close ── */}
      <div className="flex items-start justify-between px-3 pt-2.5 pb-1 gap-2 shrink-0">
        <p className="text-xs text-muted-foreground truncate leading-relaxed flex-1">
          {selectedText.length > 60 ? selectedText.slice(0, 60) + '…' : selectedText}
        </p>
        <Button variant="ghost" size="icon" className="h-5 w-5 shrink-0 -mt-0.5" onClick={onClose}>
          <X className="h-3 w-3" />
        </Button>
      </div>

      {/* ── Scrollable content: grows until maxHeight, then scrolls ── */}
      <div
        className="flex-1 overflow-y-auto px-3 min-h-0"
        onWheel={(e) => e.stopPropagation()}
      >
        {loading && <Skeleton lines={lines} />}
        <ResultBody
          result={result} loading={loading} error={error}
          onRetry={onRetry}
        />
      </div>

      {/* ── Fixed footer: save action ── */}
      {result && !loading && (
        <div className="flex justify-end px-3 pb-2.5 pt-1.5 shrink-0">
          <SaveAction savedId={savedId} onSave={onSave} />
        </div>
      )}
    </div>
  );
}
