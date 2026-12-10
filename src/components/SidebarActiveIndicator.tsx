/**
 * 侧栏一级项（概览 / 订阅 / 主题）的选中底块：一块白底卡片用弹簧从上一项滑到新的一项（只动 transform）。
 *
 * 为什么单独一块而不是每个按钮自己亮：按钮各自换底色是「这一项灭、那一项亮」的跳变；一块底块滑过去，
 * 点下去的那一帧就有明确的去向。配合 App 里「先亮侧栏、换页放进可打断渲染」（见 App 的 switchFromSidebar），
 * 点击后第一帧底块就开始滑，新页面在后台建好后接上。
 *
 * 用法：菜单容器（ul）relative，底块（li）放在第一个子元素（定位元素按 DOM 顺序绘制，排在前面才压在按钮下面）；
 * 每个一级项外层带 data-indicator-key。activeKey 为 null（停在置顶主题、待整理等别处）时底块淡出。
 * 减少动态效果：不滑，直接换位置。
 */
import { useLayoutEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { EASE_OUT, MOTION, motionMs, prefersReducedMotion, SPRING, springEasing } from '@/lib/motion';

export function SidebarActiveIndicator({ activeKey, className }: {
  activeKey: string | null;
  className?: string;
}) {
  const ref = useRef<HTMLLIElement>(null);
  /** 上一次停在哪：key 与相对菜单的坐标 */
  const last = useRef<{ key: string; x: number; y: number } | null>(null);
  const running = useRef<Animation | null>(null);

  const keyRef = useRef(activeKey);

  /** 把底块摆到 activeKey 那一项上；animate = 从上一项滑过来（或从无到有淡入） */
  const place = (animate: boolean) => {
    // 菜单直接取父元素：子组件的 layout effect 先于父级 ref 挂上，读父级传下来的 ref 首次会是 null
    const pill = ref.current;
    const menu = pill?.parentElement;
    if (!pill || !menu) return;
    const key = keyRef.current;
    const target = key ? menu.querySelector<HTMLElement>(`[data-indicator-key="${key}"]`) : null;
    const prev = last.current;
    if (!target || !key) {
      running.current?.cancel();
      running.current = null;
      pill.style.opacity = '0';
      last.current = null;
      return;
    }
    const base = menu.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const x = rect.left - base.left;
    const y = rect.top - base.top;
    last.current = { key, x, y };
    // 位置没变（尺寸回调重复报）：别打断正在播的滑动
    if (!animate && prev?.key === key && prev.x === x && prev.y === y && pill.style.opacity === '1') return;
    // 滑到一半又点了别的：从底块此刻实际所在的位置接着滑，不先跳回上一个落点
    const from = running.current && running.current.playState === 'running' ? currentTranslate(pill) : prev && { x: prev.x, y: prev.y };
    running.current?.cancel();
    running.current = null;
    const to = `translate(${x}px, ${y}px)`;
    pill.style.width = `${rect.width}px`;
    pill.style.height = `${rect.height}px`;
    pill.style.transform = to;
    pill.style.opacity = '1';
    if (!animate || typeof pill.animate !== 'function') return;
    if (prev && from && prev.key !== key) {
      if (prefersReducedMotion()) return;
      // 弹簧（SPRING.snappy）：九成路程约 110ms，微微过冲再回正，照 motion.dev 共享布局动画的手感
      const { easing, duration } = springEasing(SPRING.snappy);
      running.current = pill.animate(
        [{ transform: `translate(${from.x}px, ${from.y}px)` }, { transform: to }],
        { duration, easing },
      );
    } else if (!prev) {
      // 从别处（置顶主题、待整理）回到一级项：原地淡入
      running.current = pill.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionMs(MOTION.micro), easing: EASE_OUT });
    }
  };
  const placeRef = useRef(place);
  useLayoutEffect(() => { placeRef.current = place; });

  // 选中项变了：滑过去。第一次挂上（启动、换界面语言整棵重挂）直接摆好，不淡入（design-spec §7：首次启动不动）
  const mounted = useRef(false);
  useLayoutEffect(() => {
    keyRef.current = activeKey;
    placeRef.current(mounted.current);
    mounted.current = true;
  }, [activeKey]);

  // 侧栏收起 / 展开、拖宽：按钮位置尺寸变了，跟着换位置，不播动画。观察者只建一次，
  // 不随选中项重建——新观察者一挂上就先报一次尺寸，会把刚开始的滑动打断
  useLayoutEffect(() => {
    const menu = ref.current?.parentElement;
    if (!menu || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => placeRef.current(false));
    observer.observe(menu);
    return () => observer.disconnect();
  }, []);

  return (
    // 菜单是 ul：底块也得是 li，role="none" 不进可访问性树
    <li
      ref={ref}
      role="none"
      aria-hidden="true"
      data-sidebar-indicator=""
      className={cn('pointer-events-none absolute top-0 left-0 rounded-md bg-background opacity-0 shadow-card', className)}
    />
  );
}

/** 底块此刻（动画中）实际的平移量 */
function currentTranslate(el: HTMLElement): { x: number; y: number } | null {
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === 'none') return { x: 0, y: 0 };
  const m = transform.match(/matrix\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1].split(',').map(Number);
  return { x: parts[4], y: parts[5] };
}
