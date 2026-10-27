/**
 * useMarqueeSelect — 照片网格的框选。
 *
 * 在 container 里按下（圆圈、日期行、格子以外的按钮不算）、拖动 ≥6px 进入框选：框画在 container 里（绝对定位，
 * 坐标跟着 container 的内容走，滚动时不漂），与框相交的 `[data-select-key]` 都选中——按下时按着 Shift / Cmd / Ctrl
 * 是在原选择上追加，否则替换。指针离滚动容器上下边 24px 以内自动滚（rAF）。松开后吞掉随之而来的那一次 click，
 * 免得框选完落点的格子又被切换或开了大图。按下没拖动、落在空白处、没按修饰键 = onBlankClick（清空选择）。
 */

import { useEffect, useRef, useState, type RefObject } from 'react';

const DRAG_THRESHOLD = 6;
const EDGE = 24;
const MAX_SPEED = 14;

export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 按下落在这些上面不起框：选择圆圈、日期行、页面上别的按钮 / 菜单 / 输入框 */
const IGNORE = '[data-select-circle], [data-day-row], [role="menu"], input, textarea, a';

export function useMarqueeSelect({ container, scrollerRef, enabled, getSelected, onChange, onBlankClick }: {
  /** 框画在它里面（需相对定位），命中判定只数它里面的格子 */
  container: HTMLElement | null;
  scrollerRef: RefObject<HTMLElement | null>;
  /** 大图、确认框开着时关掉 */
  enabled: boolean;
  getSelected: () => ReadonlySet<string>;
  onChange: (keys: Set<string>) => void;
  onBlankClick: () => void;
}): MarqueeBox | null {
  const [box, setBox] = useState<MarqueeBox | null>(null);
  const latest = useRef({ getSelected, onChange, onBlankClick });
  latest.current = { getSelected, onChange, onBlankClick };

  useEffect(() => {
    if (!container || !enabled) return;

    let drag: {
      pointerId: number;
      sx: number; sy: number; cx: number; cy: number;
      /** 起点在 container 内容坐标里 */
      x0: number; y0: number;
      add: boolean;
      base: ReadonlySet<string>;
      onCell: boolean;
      moved: boolean;
    } | null = null;
    let raf = 0;

    const update = () => {
      if (!drag) return;
      const r = container.getBoundingClientRect();
      const x1 = drag.cx - r.left;
      const y1 = drag.cy - r.top;
      const left = Math.min(drag.x0, x1);
      const top = Math.min(drag.y0, y1);
      const width = Math.abs(x1 - drag.x0);
      const height = Math.abs(y1 - drag.y0);
      const next = new Set(drag.add ? drag.base : []);
      container.querySelectorAll<HTMLElement>('[data-select-key]').forEach(el => {
        const q = el.getBoundingClientRect();
        const qx = q.left - r.left;
        const qy = q.top - r.top;
        if (qx < left + width && qx + q.width > left && qy < top + height && qy + q.height > top) {
          next.add(el.dataset.selectKey!);
        }
      });
      setBox({ left, top, width, height });
      latest.current.onChange(next);
    };

    const tick = () => {
      raf = 0;
      const scroller = scrollerRef.current;
      if (!drag?.moved || !scroller) return;
      const sr = scroller.getBoundingClientRect();
      let speed = 0;
      if (drag.cy < sr.top + EDGE) speed = -MAX_SPEED * Math.min(1, (sr.top + EDGE - drag.cy) / EDGE);
      else if (drag.cy > sr.bottom - EDGE) speed = MAX_SPEED * Math.min(1, (drag.cy - (sr.bottom - EDGE)) / EDGE);
      if (speed === 0) return;
      const before = scroller.scrollTop;
      scroller.scrollTop = before + speed;
      if (scroller.scrollTop !== before) update();
      raf = requestAnimationFrame(tick);
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      const target = e.target as Element | null;
      if (!target || target.closest(IGNORE)) return;
      const onCell = !!target.closest('[data-select-key]');
      // 格子本身是按钮，从格子上起手也能框；格子以外的按钮（添加 ▾ 等）不起框
      if (!onCell && target.closest('button')) return;
      const r = container.getBoundingClientRect();
      drag = {
        pointerId: e.pointerId,
        sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY,
        x0: e.clientX - r.left, y0: e.clientY - r.top,
        add: e.shiftKey || e.metaKey || e.ctrlKey,
        base: latest.current.getSelected(),
        onCell,
        moved: false,
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    };

    const onMove = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      drag.cx = e.clientX;
      drag.cy = e.clientY;
      if (!drag.moved && Math.abs(drag.cx - drag.sx) + Math.abs(drag.cy - drag.sy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      update();
      if (!raf) raf = requestAnimationFrame(tick);
    };

    const swallowClick = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };

    const onUp = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const ended = drag;
      drag = null;
      stopListening();
      if (ended.moved) {
        setBox(null);
        // 松开后的那一次 click 不算：落点上的格子不切换、不开大图
        window.addEventListener('click', swallowClick, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallowClick, { capture: true }), 0);
      } else if (!ended.onCell && !ended.add && e.type === 'pointerup') {
        latest.current.onBlankClick();
      }
    };

    const stopListening = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    container.addEventListener('pointerdown', onDown);
    return () => {
      container.removeEventListener('pointerdown', onDown);
      stopListening();
      if (drag?.moved) setBox(null);
      drag = null;
    };
  }, [container, scrollerRef, enabled]);

  return box;
}
