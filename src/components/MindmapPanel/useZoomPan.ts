import { useCallback, useEffect, useRef, useState } from 'react';

const MIN_SCALE  = 0.25;
const MAX_SCALE  = 2.5;
const SCALE_STEP = 0.1;

interface UseZoomPanOptions {
  containerWidth: number;
  treeWidth: number;
  initialTranslateY?: number;
  /** When true, center the tree horizontally (for left-right layout). */
  centerX?: boolean;
}

interface UseZoomPanReturn {
  scale: number;
  translateX: number;
  translateY: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** Returns true if the last pointer interaction was a drag (> 4px movement) */
  wasDrag: () => boolean;
  resetToCenter: () => void;
  /** Center viewport on the given SVG canvas coordinate. */
  goToNode: (nodeX: number, nodeY: number) => void;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function fitScale(containerWidth: number, treeWidth: number): number {
  if (treeWidth <= 0) return 1;
  return clamp(containerWidth / treeWidth, MIN_SCALE, Math.min(MAX_SCALE, 1.0));
}

export function useZoomPan(options: UseZoomPanOptions): UseZoomPanReturn {
  const { containerWidth, treeWidth, initialTranslateY = 24, centerX = false } = options;

  const containerRef    = useRef<HTMLDivElement>(null);
  const wasDragRef      = useRef(false);
  const totalDeltaRef   = useRef(0);
  const dragStartRef    = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const prevTreeWidthRef = useRef(treeWidth);
  const userInteractedRef = useRef(false);

  const computeInitial = useCallback(() => {
    const s  = fitScale(containerWidth, treeWidth);
    const tx = centerX ? Math.max(0, (containerWidth - treeWidth * s) / 2) : 0;
    return { scale: s, translateX: tx, translateY: initialTranslateY };
  }, [containerWidth, treeWidth, initialTranslateY, centerX]);

  const [state, setState] = useState(computeInitial);

  // Auto fit-to-width when treeWidth or containerWidth changes.
  // Preserve the user's viewport if they have already panned/zoomed.
  useEffect(() => {
    if (!userInteractedRef.current) {
      setState(computeInitial());
    }
    prevTreeWidthRef.current = treeWidth;
  }, [treeWidth, containerWidth, computeInitial]);

  const resetToCenter = useCallback(() => {
    userInteractedRef.current = false;
    setState(computeInitial());
  }, [computeInitial]);

  const goToNode = useCallback((nodeX: number, nodeY: number) => {
    const el = containerRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    if (width === 0 || height === 0) return;
    const s = clamp(Math.min(width / 600, height / 400, 1.0), MIN_SCALE, MAX_SCALE);
    userInteractedRef.current = true;
    setState({ scale: s, translateX: width / 2 - nodeX * s, translateY: height / 2 - nodeY * s });
  }, []);

  // Wheel zoom — native listener with { passive: false } to call preventDefault in WKWebView
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    function onWheel(e: WheelEvent) {
      e.preventDefault();
      setState(prev => {
        const dir      = e.deltaY < 0 ? 1 : -1;
        const newScale = clamp(prev.scale + dir * SCALE_STEP, MIN_SCALE, MAX_SCALE);
        if (newScale === prev.scale) return prev;

        const rect = el!.getBoundingClientRect();
        const cx   = e.clientX - rect.left;
        const cy   = e.clientY - rect.top;
        const newTX = cx - (cx - prev.translateX) * (newScale / prev.scale);
        const newTY = cy - (cy - prev.translateY) * (newScale / prev.scale);

        userInteractedRef.current = true;
        return { scale: newScale, translateX: newTX, translateY: newTY };
      });
    }

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const stateRef = useRef(state);
  stateRef.current = state;

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    wasDragRef.current = false;
    totalDeltaRef.current = 0;
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      tx: stateRef.current.translateX,
      ty: stateRef.current.translateY,
    };
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    totalDeltaRef.current = Math.abs(dx) + Math.abs(dy);
    if (totalDeltaRef.current < 4) return;

    wasDragRef.current = true;
    userInteractedRef.current = true;
    const { tx, ty } = dragStartRef.current;
    setState(prev => ({ ...prev, translateX: tx + dx, translateY: ty + dy }));
  }, []);

  const onPointerUp = useCallback((_e: React.PointerEvent<HTMLDivElement>) => {
    dragStartRef.current = null;
  }, []);

  const wasDrag = useCallback(() => wasDragRef.current, []);

  return {
    ...state,
    containerRef,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    wasDrag,
    resetToCenter,
    goToNode,
  };
}
