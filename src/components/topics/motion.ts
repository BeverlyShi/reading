/**
 * TopicsView 方案A 动效底座（WAAPI，无新依赖）。从 TopicsView.tsx 拆出，供行内出生卡与主视图 FLIP 共用。
 */

export const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
