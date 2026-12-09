import { useState, type CSSProperties } from 'react';
import { Quote, RotateCcw, X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { MOTION, usePresence } from '@/lib/motion';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { calcPosition } from '@/lib/bubblePosition';
import type { BubbleState } from '@/types/translation';

// ── Layout constants ──────────────────────────────────────────────────────────
const BUBBLE_W   = 280;   // word / sentence bubble width (px)
const PARA_W     = 380;   // paragraph bubble width (px)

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
            'h-[14px] rounded-xs bg-muted animate-pulse',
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
  const { t } = useTranslation('reader');
  return (
    <>
      {/* 结果 / 出错替下骨架：骨架直接撤，内容淡入 150ms（motion-enter） */}
      {error && !loading && (
        <div className="motion-enter flex items-center gap-2 py-1">
          <p className={cn('flex-1 leading-tight text-destructive', isLarge ? 'text-ui' : 'text-meta')}>
            {error}
          </p>
          <Button variant="ghost" size="icon" className={cn('shrink-0', isLarge ? 'size-7' : 'size-6')} onClick={onRetry}>
            <RotateCcw className="size-3" />
          </Button>
        </div>
      )}

      {result && !loading && (
        <div className={cn('motion-enter space-y-1', isLarge ? 'py-0' : 'py-0.5')}>
          <p className={cn('leading-prose whitespace-pre-wrap', isLarge ? 'text-ui text-foreground' : 'text-ui')}>
            {result.translation}
          </p>
          {result.partOfSpeech && (
            <p className="text-meta text-muted-foreground">
              <span className="text-primary/70">{result.partOfSpeech}</span>
              {result.explanation && ` · ${result.explanation}`}
            </p>
          )}
          {result.truncated && (
            <p className="text-meta leading-tight text-warning">
              {t('translation.truncated')}
            </p>
          )}
        </div>
      )}
    </>
  );
}

// ── SaveAction ────────────────────────────────────────────────────────────────
function SaveAction({ savedId, onSave }: { savedId: string | null; onSave: () => void }) {
  const { t } = useTranslation('reader');
  return savedId ? (
    <span className="text-meta text-muted-foreground">{t('excerpt.saved')}</span>
  ) : (
    <Button variant="ghost" size="sm" className="h-6 px-2 text-xs gap-1" onClick={onSave}>
      <Quote className="size-3" />{t('excerpt.save')}
    </Button>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
/** 退场只淡（定位占着 transform，不叠缩放），100ms；期间不接点击 */
const EXIT_STYLE: CSSProperties = {
  animation: 'motion-fade-out var(--motion-exit-micro) var(--ease-in) forwards',
  pointerEvents: 'none',
};

/**
 * 关掉时不立刻卸：停在原处保持挂载 100ms 淡出。外面的 bubble 一关可能就被清空了，
 * 所以退场照着打开时最后一次的 bubble 与容器尺寸画。
 */
export function TranslationBubble(props: TranslationBubbleProps) {
  const open = props.bubble.visible;
  const { mounted, state } = usePresence(open, MOTION.exitMicro);
  const [kept, setKept] = useState(props);
  if (open && (kept.bubble !== props.bubble || kept.containerWidth !== props.containerWidth
    || kept.containerHeight !== props.containerHeight)) {
    setKept(props);
  }
  if (!mounted) return null;
  return <BubbleBody {...(open ? props : kept)} exitStyle={state === 'closed' ? EXIT_STYLE : undefined} />;
}

function BubbleBody({
  bubble, containerWidth, containerHeight,
  onSave, onClose, onRetry, exitStyle,
}: TranslationBubbleProps & { exitStyle?: CSSProperties }) {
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
          'rounded-xl border border-border-soft bg-background/97 backdrop-blur-xl shadow-float',
          'animate-in fade-in zoom-in-90 duration-300 ease-out',
        )}
        style={{ width: bubbleW, left: clampedX, top: topPx, transform, maxHeight, ...exitStyle }}
        onWheel={(e) => e.stopPropagation()}
        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        {/* ── Fixed header: source preview + close ── */}
        <div className="flex items-start gap-2 px-4 pt-3 pb-2 shrink-0">
          <p className="text-meta text-muted-foreground line-clamp-2 leading-prose flex-1">
            {selectedText}
          </p>
          <Button variant="ghost" size="icon" className="size-6 shrink-0 mt-0.5" onClick={onClose}>
            <X className="size-3" />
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
          <div className="motion-enter shrink-0 flex items-center justify-end px-4 py-2 border-t border-border-soft">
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
        'rounded-xl border border-border-soft bg-background/95 backdrop-blur-xl shadow-xl',
        'animate-in fade-in zoom-in-95 duration-150',
      )}
      style={{ width: bubbleW, left: clampedX, top: topPx, transform, maxHeight, ...exitStyle }}
      onWheel={(e) => e.stopPropagation()}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      {/* ── Fixed header: source preview + close ── */}
      <div className="flex items-start justify-between px-3 pt-2.5 pb-1 gap-2 shrink-0">
        <p className="text-meta text-muted-foreground truncate leading-prose flex-1">
          {selectedText.length > 60 ? selectedText.slice(0, 60) + '…' : selectedText}
        </p>
        <Button variant="ghost" size="icon" className="size-6 shrink-0 -mt-1" onClick={onClose}>
          <X className="size-3" />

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
        <div className="motion-enter flex justify-end px-3 pb-2.5 pt-1.5 shrink-0">
          <SaveAction savedId={savedId} onSave={onSave} />
        </div>
      )}
    </div>
  );
}
