import { Bookmark, X, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { BubbleState } from '@/types/translation';

// ── Layout constants ──────────────────────────────────────────────────────────
const BUBBLE_W   = 280;   // word / sentence bubble width (px)
const PARA_W     = 380;   // paragraph bubble width (px)
const ABOVE_GAP  = 12;    // gap: bubble-bottom → selection-top (show-above mode)
const BELOW_GAP  = 10;    // gap: selection-bottom → bubble-top (show-below mode)
const NAV_H      = 68;    // clearance for floating nav bar at container bottom
const TOP_MARGIN = 8;     // min distance from container top edge

// Form thresholds (source-text char count)
const WORD_LIMIT = 20;    // ≤ this  → word/phrase form
const PARA_LIMIT = 180;   // > this  → paragraph form

// Max-height caps per form
const WORD_MAX_H       = 220;
const SENT_MAX_H       = 360;
const PARA_MAX_H_RATIO = 0.60;  // paragraph: up to 60% of container height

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
            i === lines - 1 ? 'w-3/5'
            : i % 3 === 1   ? 'w-11/12'
            : 'w-full',
          )}
        />
      ))}
    </div>
  );
}

// ── Translation result body ───────────────────────────────────────────────────
function ResultBody({
  result, loading, error, onRetry, isLarge = false,
}: {
  result: BubbleState['result'];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  isLarge?: boolean;
}) {
  return (
    <>
      {error && !loading && (
        <div className="flex items-center gap-2 py-1">
          <p className={cn('flex-1 leading-snug text-destructive', isLarge ? 'text-sm' : 'text-xs')}>
            {error}
          </p>
          <Button variant="ghost" size="icon" className={cn('shrink-0', isLarge ? 'h-7 w-7' : 'h-6 w-6')} onClick={onRetry}>
            <RotateCcw className={isLarge ? 'h-3.5 w-3.5' : 'h-3 w-3'} />
          </Button>
        </div>
      )}

      {result && !loading && (
        <div className={cn('space-y-1', isLarge ? 'py-0' : 'py-0.5')}>
          <p className={cn('font-medium leading-relaxed whitespace-pre-wrap', isLarge ? 'text-sm text-foreground' : 'text-sm')}>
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

// ── SaveAction ────────────────────────────────────────────────────────────────
function SaveAction({ savedId, onSave }: { savedId: string | null; onSave: () => void }) {
  return savedId ? (
    <span className="text-[11px] text-muted-foreground">已收藏</span>
  ) : (
    <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px] gap-1" onClick={onSave}>
      <Bookmark className="h-3 w-3" />收藏
    </Button>
  );
}

// ── Shared positioning logic ──────────────────────────────────────────────────
function calcPosition(
  x: number,
  y: number,
  yBottom: number,
  bubbleW: number,
  formCap: number,
  containerWidth: number,
  containerHeight: number,
) {
  const clampedX = Math.max(
    bubbleW / 2 + 8,
    Math.min(x, containerWidth - bubbleW / 2 - 8),
  );

  const spaceAbove = y - ABOVE_GAP - TOP_MARGIN;
  const spaceBelow = containerHeight - yBottom - BELOW_GAP - NAV_H;

  const showBelow = spaceAbove < 100 || y < containerHeight * 0.22;

  const maxHeight = Math.max(80, Math.min(formCap, showBelow ? spaceBelow : spaceAbove));

  const topPx = showBelow
    ? Math.min(yBottom + BELOW_GAP, containerHeight - maxHeight - NAV_H - 4)
    : y - ABOVE_GAP;

  const transform = showBelow
    ? 'translateX(-50%)'
    : 'translateX(-50%) translateY(-100%)';

  return { clampedX, topPx, transform, maxHeight };
}

// ── Main component ────────────────────────────────────────────────────────────
export function TranslationBubble({
  bubble, containerWidth, containerHeight,
  onSave, onClose, onRetry,
}: TranslationBubbleProps) {
  if (!bubble.visible) return null;

  const { x, y, yBottom, selectedText, result, loading, error, savedId } = bubble;
  const form = getForm(selectedText);

  // ────────────────────────────────────────────────────────────────────────────
  // Paragraph form — wider floating bubble anchored to the selection boundary.
  // Uses selection bottom (yBottom) as the anchor for show-below, and selection
  // top (y) as the anchor for show-above, maximising visible space.
  // ────────────────────────────────────────────────────────────────────────────
  if (form === 'paragraph') {
    const bubbleW   = Math.min(PARA_W, containerWidth - 16);
    const formCap   = Math.round(containerHeight * PARA_MAX_H_RATIO);
    const { clampedX, topPx, transform, maxHeight } = calcPosition(
      x, y, yBottom, bubbleW, formCap, containerWidth, containerHeight,
    );
    const lines = skelLines(selectedText, 4, 10);

    return (
      <div
        className={cn(
          'absolute z-30 pointer-events-auto flex flex-col',
          'rounded-xl border border-border/40 bg-background/97 backdrop-blur-xl shadow-2xl',
          'animate-in fade-in zoom-in-90 duration-200 ease-out',
        )}
        style={{ width: bubbleW, left: clampedX, top: topPx, transform, maxHeight }}
        onWheel={(e) => e.stopPropagation()}
      >
        {/* ── Fixed header: source preview + close ── */}
        <div className="flex items-start gap-2 px-4 pt-3 pb-2 shrink-0">
          <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed flex-1">
            {selectedText}
          </p>
          <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 mt-0.5" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="h-px bg-border/30 shrink-0" />

        {/* ── Scrollable translation area ── */}
        <div
          className="flex-1 overflow-y-auto px-4 py-3 min-h-0"
          onWheel={(e) => e.stopPropagation()}
        >
          {loading && <Skeleton lines={lines} />}
          <ResultBody
            result={result} loading={loading} error={error}
            onRetry={onRetry} isLarge
          />
        </div>

        {/* ── Fixed footer: save action ── */}
        {result && !loading && (
          <div className="shrink-0 flex items-center justify-end px-4 py-2 border-t border-border/25">
            <SaveAction savedId={savedId} onSave={onSave} />
          </div>
        )}
      </div>
    );
  }

  // ────────────────────────────────────────────────────────────────────────────
  // Word / Sentence forms — compact floating bubble.
  // show-below uses yBottom so the bubble clears the entire selection,
  // not just its top edge.
  // ────────────────────────────────────────────────────────────────────────────
  const bubbleW  = BUBBLE_W;
  const formCap  = form === 'word' ? WORD_MAX_H : SENT_MAX_H;
  const { clampedX, topPx, transform, maxHeight } = calcPosition(
    x, y, yBottom, bubbleW, formCap, containerWidth, containerHeight,
  );
  const lines = skelLines(selectedText);

  return (
    <div
      className={cn(
        'absolute z-30 pointer-events-auto flex flex-col',
        'rounded-xl border border-border/40 bg-background/95 backdrop-blur-xl shadow-xl',
        'animate-in fade-in zoom-in-95 duration-150',
      )}
      style={{ width: bubbleW, left: clampedX, top: topPx, transform, maxHeight }}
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

      {/* ── Scrollable content ── */}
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
