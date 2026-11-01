import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

/**
 * 页面里只有滚到眼前（上下各留 400px 余量）的模块才真正挂 iframe 运行，同时最多 MAX_LIVE 个；
 * 其余留一块同高的占位，不重新排版。超过上限时，最早进入视野的那个先退回占位。
 * 一页放十几个模块也只跑眼前这几个，页面越长也不会越卡。
 */
const MAX_LIVE = 6;
const ROOT_MARGIN = '400px 0px';

/** 在视野里的模块，按进入视野的先后排，最后的最新 */
let visibleOrder: string[] = [];
const listeners = new Set<() => void>();

function setVisible(id: string, visible: boolean) {
  const rest = visibleOrder.filter(item => item !== id);
  visibleOrder = visible ? [...rest, id] : rest;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function isLive(id: string) {
  return visibleOrder.slice(-MAX_LIVE).includes(id);
}

export function LiveModuleSlot({ children, fallbackHeight = 180 }: { children: ReactNode; fallbackHeight?: number }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(fallbackHeight);
  const live = useSyncExternalStore(subscribe, () => isLive(id));

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    // jsdom 等没有 IntersectionObserver 的环境：一律当作在视野里
    if (typeof IntersectionObserver === 'undefined') { setVisible(id, true); return () => setVisible(id, false); }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) setVisible(id, entry.isIntersecting);
    }, { rootMargin: ROOT_MARGIN });
    observer.observe(node);
    return () => { observer.disconnect(); setVisible(id, false); };
  }, [id]);

  // 运行中记下真实高度，退回占位时照这个高度留空
  useEffect(() => {
    const node = ref.current;
    if (!node || !live || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (node.offsetHeight > 0) setHeight(node.offsetHeight); });
    observer.observe(node);
    return () => observer.disconnect();
  }, [live]);

  return (
    <div ref={ref}>
      {live ? children : <div aria-hidden="true" className="rounded-lg bg-hover" style={{ height }} />}
    </div>
  );
}
