/**
 * useReadingPanelCompensation —— BEV-211 翻书不晃。
 *
 * 阅读面板宽度一变（开 / 关 / 拖宽），画布容器跟着变宽变窄；此时按容器宽度的变化量反向平移
 * 视口，内容钉在原地不跟着滑。用 useLayoutEffect 在首帧绘制前立起标志，确保过渡第一帧的
 * ResizeObserver 就走补偿分支；360ms（略大于面板 300ms 过渡）后关窗，其余尺寸变化不干预视口。
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useReactFlow } from '@xyflow/react';

export function useReadingPanelCompensation(
  wrapperElement: HTMLDivElement | null,
  readingPanelWidth: number,
) {
  const { getViewport, setViewport } = useReactFlow();
  const prevContainerWidthRef = useRef(0);
  const panelResizingRef = useRef(false);

  useLayoutEffect(() => {
    panelResizingRef.current = true;
    const t = setTimeout(() => { panelResizingRef.current = false; }, 360);
    return () => clearTimeout(t);
  }, [readingPanelWidth]);

  useEffect(() => {
    const el = wrapperElement;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      const prev = prevContainerWidthRef.current;
      prevContainerWidthRef.current = w;
      if (!panelResizingRef.current) return;
      if (prev > 0 && w !== prev) {
        const vp = getViewport();
        setViewport({ x: vp.x + (w - prev), y: vp.y, zoom: vp.zoom });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [getViewport, setViewport, wrapperElement]);
}
