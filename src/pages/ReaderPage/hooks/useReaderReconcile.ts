import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/**
 * 阅读区「自愈层」：
 *  - 禁用阅读区原生滚轮翻页（分页 epubjs 下横向原生滚动会绕过 goNext/goPrev）
 *  - 窗口 resize 期间的 Apple Books 式模糊遮罩（BEV-19），返回 isResizing 供视图渲染
 *  - 进入阅读后「列宽 = 容器宽」核对自愈（BEV-160 根因修复），容器宽度后来突变（阅读区分栏 / 左栏收展）再核对一次
 * 依赖 useEpub 产出的 containerRef/reflowNow——须在 useEpub **之后**调用。
 */
export function useReaderReconcile(params: {
  ready: boolean;
  format: string | undefined;
  containerRef: RefObject<HTMLDivElement | null>;
  readerAreaRef: RefObject<HTMLDivElement | null>;
  reflowNow: (onComplete?: () => void) => void;
}) {
  const { ready, format, containerRef, readerAreaRef, reflowNow } = params;

  // Disable native wheel scrolling over the reader. In paginated epubjs,
  // horizontal native scroll can otherwise move pages without calling goNext/goPrev.
  useEffect(() => {
    if (!ready) return;

    const suppressWheel = (e: WheelEvent) => {
      const readerEl = readerAreaRef.current;
      if (!readerEl) return;

      // 保活藏起来的原文标签（inert、透明叠在当前标签底下）占着和当前标签同一块区域：
      // 不放行的话，按区域判断会把当前标签（总结、文档）的滚轮也吞掉，整页滚不动
      if (readerEl.closest('[inert]')) return;

      // 放行 React Flow 画布（含全屏 overlay 里的画布/知识图谱）：
      // 其滚轮用于缩放，触控板双指用于平移，不能被翻页拦截吞掉。
      if ((e.target as HTMLElement | null)?.closest?.('.react-flow')) return;

      // 放行目录等悬浮浮层：其内部需要原生滚动，不能被翻页拦截吞掉。
      if ((e.target as HTMLElement | null)?.closest?.('[data-wheel-passthrough]')) return;

      const rect = readerEl.getBoundingClientRect();
      if (
        e.clientX < rect.left || e.clientX > rect.right ||
        e.clientY < rect.top  || e.clientY > rect.bottom
      ) return;

      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('wheel', suppressWheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', suppressWheel, { capture: true });
  }, [ready, readerAreaRef]);

  // ── Resize blur overlay (BEV-19) ──────────────────────────────────────────
  const [isResizing, setIsResizing] = useState(false);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleResize = () => {
      setIsResizing(true);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = setTimeout(() => setIsResizing(false), 400);
    };
    window.addEventListener('resize', handleResize, { passive: true });
    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    };
  }, []);

  // 进入阅读后「列宽 = 容器宽」核对自愈（BEV-160 根因修复）。
  //
  // 根因：epubjs 的单页列宽是它排版那一刻按容器宽算死的。容器在布局过渡的中间宽度时
  // epubjs 可能把列宽算错，且自带的 ResizeObserver 不一定自愈（嵌入模式面板拖宽时同理）。
  //
  // 修法：阅读区就绪后，轮询比对「正文实际列宽」与「容器宽」，不一致就 reflowNow 按当前真实宽度
  // 强排，直到对齐或超时。幂等——已经对齐时是空操作，故任何入口、任何 race 都能兜住。
  const readColWidth = useCallback((): number => {
    const c = containerRef.current;
    const iframe = c?.querySelector('iframe') as HTMLIFrameElement | null;
    try {
      const doc = iframe?.contentDocument;
      if (doc?.body) return parseFloat(doc.defaultView!.getComputedStyle(doc.body).columnWidth) || 0;
    } catch { /* not ready */ }
    return 0;
  }, [containerRef]);

  const reconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconcileReaderWidth = useCallback(() => {
    if (reconcileTimerRef.current) { clearTimeout(reconcileTimerRef.current); reconcileTimerRef.current = null; }
    const tick = (tries: number) => {
      const c = containerRef.current;
      if (!c) return;
      const cw = c.offsetWidth;
      const col = readColWidth();
      // 已对齐（容差 2px）→ 收工
      if (cw > 0 && col > 0 && Math.abs(col - cw) <= 2) return;
      if (tries >= 15) return; // 超时保护（~2.5s）
      if (cw > 0 && col > 0) {
        // 量到了、但列宽 ≠ 容器宽 → 强排，留足时间让重排落定再复核
        reflowNow();
        reconcileTimerRef.current = setTimeout(() => tick(tries + 1), 280);
      } else {
        // 容器或 iframe 还没就绪 → 继续等
        reconcileTimerRef.current = setTimeout(() => tick(tries + 1), 100);
      }
    };
    reconcileTimerRef.current = setTimeout(() => tick(0), 60);
  }, [containerRef, readColWidth, reflowNow]);

  useEffect(() => {
    if (format === 'epub') reconcileReaderWidth();
    return () => { if (reconcileTimerRef.current) { clearTimeout(reconcileTimerRef.current); reconcileTimerRef.current = null; } };
  }, [format, reconcileReaderWidth]);

  // 上面那一轮只在挂载时跑；容器宽度后来突变（阅读区分栏 / 取消分栏 / 左栏收展）同样要重新核对，
  // 否则列宽还停在旧宽度上。压一拍再核对，别在拖动与布局过渡的中间宽度上反复触发；
  // reconcile 幂等，已经对齐时是空操作。
  useEffect(() => {
    const container = containerRef.current;
    if (format !== 'epub' || !container || typeof ResizeObserver === 'undefined') return;
    let last = container.offsetWidth;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      const width = containerRef.current?.offsetWidth ?? 0;
      // 抖一两个像素不算宽度变了
      if (width === 0 || Math.abs(width - last) <= 2) return;
      last = width;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; reconcileReaderWidth(); }, 200);
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [ready, format, containerRef, reconcileReaderWidth]);

  return { isResizing };
}
