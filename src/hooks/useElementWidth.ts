import { useEffect, useState } from 'react';

/** 元素当前的内容宽度（随尺寸变化更新）；还没挂上时是 0 */
export function useElementWidth(element: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element) { setWidth(0); return; }
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

/**
 * 元素放不放得下 min 宽：还没量到（0）也算放得下。只在越过门槛时才更新——
 * 侧栏 / 文件树开合的动画里内容区每一帧都在变宽变窄，按像素记宽度会让整块编辑器每帧重渲一遍（卡顿的来源）。
 */
export function useFitsWidth(element: HTMLElement | null, min: number): boolean {
  const [fits, setFits] = useState(true);
  useEffect(() => {
    const check = (width: number) => setFits(width === 0 || width >= min);
    if (!element) { setFits(true); return; }
    check(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) check(Math.round(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, min]);
  return fits;
}
