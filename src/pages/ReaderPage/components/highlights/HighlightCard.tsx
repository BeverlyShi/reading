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
 */

import { useCallback, useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import type { ReaderHighlights } from '../../hooks/useReaderHighlights';
import { HighlightMenu } from './HighlightMenu';
import { NoteCard } from './NoteCard';
import { useCardPosition } from './useCardPosition';

/** 笔记卡片最宽多少（正文列更窄就跟正文一样宽） */
const NOTE_CARD_MAX_W = 400;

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

  if (!card || !highlight) return null;

  return (
    <div
      key={`${card.id}:${card.mode}`}
      ref={cardRef}
      className={cn(
        'absolute z-30 rounded-xl border border-border-soft bg-popover shadow-float',
        // 量好位置之前先透明着（不用 invisible：看不见的元素拿不到焦点，笔记卡片要一打开就能写）；量好了再起动画。
        // 不写 duration-* / ease-*：它们同时给 transition 定了时长，left/top 会从 0,0 滑过来（之前浮条从左上角飞进来就是这个）
        position
          ? 'animate-in fade-in-0 zoom-in-95'
          : 'pointer-events-none opacity-0',
      )}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        width: isNote ? width : undefined,
        transformOrigin: position && anchor
          ? `${(isNote ? anchor.lastLineLeft : anchor.x) - position.left}px ${position.above ? '100%' : '0'}`
          : undefined,
      }}
      onMouseDown={e => e.stopPropagation()}
    >
      {isNote ? (
        <NoteCard
          key={highlight.id}
          highlight={highlight}
          registerFlush={flush => { draftRef.current = flush; }}
          onSave={note => hl.saveNote(highlight.id, note)}
          onCancel={cancelNote}
        />
      ) : (
        <HighlightMenu
          highlight={highlight}
          onColor={color => hl.setColor(highlight.id, color)}
          onNote={() => hl.openNote(highlight.id)}
          onCopy={() => hl.copy(highlight.id)}
          onDelete={() => hl.remove(highlight.id)}
        />
      )}
    </div>
  );
}
