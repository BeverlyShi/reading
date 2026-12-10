/**
 * 动效的单一真源（design-spec §7）：时长档、缓动曲线、减少动态效果判断、退场挂载钩子、FLIP 小工具。
 * CSS 一侧对应 App.css 里的 --motion-* / --ease-* 变量与 .motion-* 工具类，两边数字保持一致。
 *
 * 规矩：
 * - 只动 transform / opacity（lint：local/no-layout-transition）。尺寸变化一步到位，再用 FLIP 补位移。
 * - 退场比进场快，约为进场的 2/3：进 150 → 退 100，进 300 → 退 200。
 * - 系统开了「减少动态效果」：位移、缩放、FLIP 全部跳过，只留 ≤100ms 的透明度变化。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export const MOTION = {
  /** 微反馈、小弹层进场、标签 */
  micro: 150,
  /** 面板、浮条展开 */
  panel: 300,
  /** 入场揭晓（文件夹翻盖、地图揭晓） */
  reveal: 450,
  /** 微反馈退场 */
  exitMicro: 100,
  /** 面板、浮条退场 */
  exitPanel: 200,
  /** 减少动态效果时唯一保留的淡入淡出 */
  reduced: 100,
} as const;

/** 标准（进场、FLIP 位移） */
export const EASE_OUT = 'cubic-bezier(.22,1,.36,1)';
/** 退场：先慢后快地离开 */
export const EASE_IN = 'cubic-bezier(.4,0,1,1)';
/** 回弹「盖章」：只用于一次性确认时刻 */
export const EASE_STAMP = 'cubic-bezier(.34,1.56,.64,1)';

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 按「减少动态效果」折算时长：开了就统一成很短的淡入淡出 */
export function motionMs(ms: number): number {
  return prefersReducedMotion() ? Math.min(ms, MOTION.reduced) : ms;
}

export type PresenceState = 'open' | 'closed';

/**
 * 退场挂载：open 变 false 后保持挂载 exitMs，期间 state = 'closed'，让 CSS 播退场；时间到再卸载。
 * 用法：
 *   const { mounted, state } = usePresence(open, MOTION.exitMicro);
 *   {mounted && <div data-state={state} className="motion-pop">…</div>}
 * 动画中途再打开：直接回到 open，不重挂。
 */
export function usePresence(open: boolean, exitMs: number = MOTION.exitMicro): { mounted: boolean; state: PresenceState } {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState<PresenceState>(open ? 'open' : 'closed');
  // 打开：同一次提交里挂上（不等 effect，免得晚一帧）
  if (open && (!mounted || state !== 'open')) {
    setMounted(true);
    setState('open');
  }
  if (!open && mounted && state === 'open') setState('closed');
  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), motionMs(exitMs));
    return () => clearTimeout(timer);
  }, [open, mounted, exitMs]);
  return { mounted, state };
}

/**
 * FLIP：元素已经在新位置，从旧位置（dx, dy 像素的偏移）滑回来。返回动画，调用方可 cancel。
 * 减少动态效果时不播，返回 null。
 */
export function flipFrom(el: Element, dx: number, dy = 0, duration: number = MOTION.micro, easing = EASE_OUT): Animation | null {
  if (prefersReducedMotion() || (dx === 0 && dy === 0) || typeof (el as HTMLElement).animate !== 'function') return null;
  return (el as HTMLElement).animate(
    [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
    { duration, easing },
  );
}

/**
 * 列表 FLIP：渲染前记下每个 key 对应元素的位置，渲染后把挪了位置的元素从旧位置滑过去。
 * 只处理传入容器里带 data-flip-key 的直接/间接子元素；只动视野里的（不在视野里的位移看不见，省得做）。
 *   const ref = useFlipList<HTMLDivElement>([items]);
 *   <div ref={ref}>{items.map(i => <Row data-flip-key={i.id} …/>)}</div>
 */
export function useFlipList<T extends HTMLElement>(deps: readonly unknown[], opts: { axis?: 'x' | 'y'; duration?: number } = {}) {
  const ref = useRef<T | null>(null);
  const last = useRef(new Map<string, { left: number; top: number }>());
  const axis = opts.axis ?? 'y';
  const duration = opts.duration ?? MOTION.micro;
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    // 位置记成相对容器的：两次变化之间滚动过，整列不会跟着滚动距离乱飞
    const base = root.getBoundingClientRect();
    const next = new Map<string, { left: number; top: number }>();
    const viewH = typeof window === 'undefined' ? 0 : window.innerHeight;
    const viewW = typeof window === 'undefined' ? 0 : window.innerWidth;
    for (const el of root.querySelectorAll<HTMLElement>('[data-flip-key]')) {
      const key = el.dataset.flipKey!;
      const rect = el.getBoundingClientRect();
      const rel = { left: rect.left - base.left, top: rect.top - base.top };
      next.set(key, rel);
      const prev = last.current.get(key);
      if (!prev) continue;
      const inView = rect.bottom > 0 && rect.top < viewH && rect.right > 0 && rect.left < viewW;
      if (!inView) continue;
      const dx = axis === 'x' ? prev.left - rel.left : 0;
      const dy = axis === 'y' ? prev.top - rel.top : 0;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) flipFrom(el, dx, dy, duration);
    }
    last.current = next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

/**
 * 弹簧 → WAAPI 的 linear() 缓动（照 motion.dev 共享布局动画的手感：带一点惯性、微微过冲再回正）。
 * 不引 motion/react：侧栏在首包里，为一个底块把 motion 的组件运行时拉进首包不划算（见 design-patterns「首包按需加载」）。
 * 数值模拟一遍从 0 到 1 的弹簧，采样成 linear() 的折线；duration 是落定（误差 <0.3%、速度近 0）的时间。
 *   const { easing, duration } = springEasing(SPRING.snappy);
 *   el.animate(keyframes, { duration, easing });
 */
export interface SpringOptions {
  stiffness: number;
  damping: number;
  mass?: number;
}

export const SPRING = {
  /** 选中底块、指示条：阻尼比约 0.75，110ms 走完九成、过冲约 2% 再回正，约 310ms 落定 */
  snappy: { stiffness: 700, damping: 40 },
  /** 页面进场的小位移：临界阻尼不过冲，约 160ms 走完九成 */
  settle: { stiffness: 600, damping: 49 },
} as const satisfies Record<string, SpringOptions>;

const springCache = new Map<string, { easing: string; duration: number }>();

export function springEasing({ stiffness, damping, mass = 1 }: SpringOptions): { easing: string; duration: number } {
  const cacheKey = `${stiffness}/${damping}/${mass}`;
  const cached = springCache.get(cacheKey);
  if (cached) return cached;
  const dt = 1 / 240;
  let x = 0;
  let v = 0;
  let t = 0;
  const samples: number[] = [0];
  // 最多模拟 2 秒；每 1/60 秒采一个点
  for (let step = 1; step <= 480; step++) {
    const a = (stiffness * (1 - x) - damping * v) / mass;
    v += a * dt;
    x += v * dt;
    t += dt;
    if (step % 4 === 0) samples.push(x);
    if (Math.abs(1 - x) < 0.003 && Math.abs(v) < 0.05) break;
  }
  samples[samples.length - 1] = 1;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const result = { easing: `linear(${samples.map(round).join(', ')})`, duration: Math.round(t * 1000) };
  springCache.set(cacheKey, result);
  return result;
}
