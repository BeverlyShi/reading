/**
 * useCardPosition — 高亮弹层（浮条 / 笔记卡片）跟着锚点走
 *
 * 锚点是阅读区容器坐标（HighlightAnchor）。文章会滚、窗口会变：容器里任何滚动、尺寸变化都重取一次锚点，
 * 弹层量过自己的宽高再定位——水平夹在正文列里（不超出正文左右边），下方放不下就翻到高亮上方。
 * `above` 告诉弹层它在高亮上方还是下方：弹出动画从靠高亮的那一边长出来。
 */

import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';
import type { HighlightAnchor } from '@/types/reader';

/** 弹层与高亮之间的空隙 */
const GAP = 8;

export type CardAlign = 'center' | 'lastLine';

export function useCardPosition(
  cardRef: RefObject<HTMLElement | null>,
  containerRef: RefObject<HTMLElement | null>,
  getAnchor: () => HighlightAnchor | null,
  align: CardAlign,
) {
  const [style, setStyle] = useState<{ left: number; top: number; above: boolean } | null>(null);

  const place = useCallback(() => {
    const card = cardRef.current;
    const container = containerRef.current;
    const anchor = getAnchor();
    if (!card || !container || !anchor) {
      setStyle(null);
      return;
    }
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const wanted = align === 'center' ? anchor.x - width / 2 : anchor.lastLineLeft;
    const left = Math.max(anchor.left, Math.min(wanted, anchor.right - width));
    const above = anchor.yBottom + GAP + height > container.clientHeight && anchor.y - GAP - height >= 0;
    setStyle({ left, top: above ? anchor.y - GAP - height : anchor.yBottom + GAP, above });
  }, [cardRef, containerRef, getAnchor, align]);

  useLayoutEffect(() => {
    place();
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(place);
    observer.observe(container);
    if (cardRef.current) observer.observe(cardRef.current);
    container.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      container.removeEventListener('scroll', place, true);
    };
  }, [place, containerRef, cardRef]);

  return style;
}
