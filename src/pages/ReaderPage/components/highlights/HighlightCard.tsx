/**
 * HighlightCard — 阅读区里那一张高亮弹层（浮条或笔记卡片），同一时间只开一张。
 *
 * 位置交给 useCardPosition（夹在正文列里、跟着滚）。点卡片外面：浮条直接收起；笔记卡片当作保存
 * （写了一半的字不该因为手滑点到正文就没了；刚新建又没写字的，保存空笔记 = 只留高亮）。
 * 按在另一处（或同一处）高亮上不算点外面：松手时阅读器会开那一处的浮条，先收再开会闪一下。
 * Esc 在这里截住，不让它再往下关别的（退出专注之类）。
 *
 * 弹出动效：从高亮那一点长出来（transform-origin 落在锚点上，在下方从上沿、在上方从下沿），淡入 + 微缩放，
 * 150ms。换了一处高亮、或浮条转成笔记卡片，按新的一张重放一遍。
 * 收起：停在原处保持挂载 100ms 播 motion-pop 的退场（淡出 + 微缩，原点同上），期间不接点击。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { MOTION, usePresence } from '@/lib/motion';
import { cn } from '@/lib/utils';
import type { ReaderHighlights } from '../../hooks/useReaderHighlights';
import { HighlightMenu } from './HighlightMenu';
import { NoteCard } from './NoteCard';
import { useCardPosition } from './useCardPosition';

/** 笔记卡片最宽多少（正文列更窄就跟正文一样宽） */
const NOTE_CARD_MAX_W = 400;

type CardState = NonNullable<ReaderHighlights['card']>;
type Highlight = ReaderHighlights['highlights'][number];
/** 退场时照着画的最后一帧：关了以后 card / 锚点都没了，位置得停在关之前那一处 */
interface Shown {
  card: CardState;
  highlight: Highlight;
  position: ReturnType<typeof useCardPosition>;
  width: number;
  origin: string | undefined;
}

export function HighlightCard({ hl, containerRef }: {
  hl: ReaderHighlights;
  containerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { card } = hl;
  const highlight = card ? hl.highlights.find(h => h.id === card.id) : undefined;
  const cardRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<() => void>(() => {});
  const id = card?.id;
  const { anchorOf } = hl;
  const getAnchor = useCallback(() => (id ? anchorOf(id) : null), [id, anchorOf]);
  const isNote = card?.mode === 'note';
  const position = useCardPosition(cardRef, containerRef, getAnchor, isNote ? 'lastLine' : 'center');
  const anchor = getAnchor();
  const width = anchor ? Math.min(NOTE_CARD_MAX_W, anchor.right - anchor.left) : NOTE_CARD_MAX_W;

  const { closeCard, cancelNote, hitTest } = hl;
  useEffect(() => {
    if (!card) return;
    const onDown = (e: MouseEvent) => {
      if (cardRef.current?.contains(e.target as Node)) return;
      if (card.mode === 'note') draftRef.current();
      else if (!hitTest(e.clientX, e.clientY)) closeCard();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (card.mode === 'note') cancelNote();
      else closeCard();
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [card, closeCard, cancelNote, hitTest]);

  const open = !!card && !!highlight;
  const origin = position && anchor
    ? `${(isNote ? anchor.lastLineLeft : anchor.x) - position.left}px ${position.above ? '100%' : '0'}`
    : undefined;
  const [kept, setKept] = useState<Shown | null>(null);
  if (card && highlight && (kept?.card !== card || kept.highlight !== highlight || kept.position !== position
    || kept.width !== width || kept.origin !== origin)) {
    setKept({ card, highlight, position, width, origin });
  }
  const { mounted, state } = usePresence(open, MOTION.exitMicro);
  const shown: Shown | null = card && highlight ? { card, highlight, position, width, origin } : kept;
  if (!mounted || !shown) return null;
  const closing = state === 'closed';
  const shownNote = shown.card.mode === 'note';
  const shownHl = shown.highlight;

  return (
    <div
      key={`${shown.card.id}:${shown.card.mode}`}
      ref={cardRef}
      data-state={closing ? 'closed' : undefined}
      className={cn(
        'absolute z-30 rounded-xl border border-border-soft bg-popover shadow-float',
        // 量好位置之前先透明着（不用 invisible：看不见的元素拿不到焦点，笔记卡片要一打开就能写）；量好了再起动画。
        // 不写 duration-* / ease-*：它们同时给 transition 定了时长，left/top 会从 0,0 滑过来（之前浮条从左上角飞进来就是这个）
        // 退场借 motion-pop 的 closed 态（100ms，减少动态效果时只淡）；进场仍是原来那套从高亮长出来
        !shown.position
          ? 'pointer-events-none opacity-0'
          : closing ? 'motion-pop' : 'animate-in fade-in-0 zoom-in-95',
      )}
      style={{
        left: shown.position?.left ?? 0,
        top: shown.position?.top ?? 0,
        width: shownNote ? shown.width : undefined,
        transformOrigin: shown.origin,
      }}
      onMouseDown={e => e.stopPropagation()}
    >
      {shownNote ? (
        <NoteCard
          key={shownHl.id}
          highlight={shownHl}
          registerFlush={flush => { draftRef.current = flush; }}
          onSave={note => hl.saveNote(shownHl.id, note)}
          onCancel={cancelNote}
        />
      ) : (
        <HighlightMenu
          highlight={shownHl}
          onColor={color => hl.setColor(shownHl.id, color)}
          onNote={() => hl.openNote(shownHl.id)}
          onCopy={() => hl.copy(shownHl.id)}
          onDelete={() => hl.remove(shownHl.id)}
        />
      )}
    </div>
  );
}
