/**
 * 列表增删的动效（design-spec §7）：新行 150ms 淡入（.motion-enter），删行后下面的行 FLIP 上移 150ms。
 * 删掉的那一行直接消失，不播退场。
 *
 * 和 motion.ts 的 useFlipList 的区别：
 * - 只在「用户点出来的小改动」时动（这次与上次相比增删的 key 不超过 max 条）；首次加载、整表刷新、换排序都不动。
 * - 位置按容器内的相对坐标记，中间滚动过、容器整体挪过都不会误判成行移动。
 *
 *   const { ref, entering } = useListMotion<HTMLUListElement>(items.map(i => i.id), { enabled: loaded });
 *   <ul ref={ref}>{items.map(i => <li data-flip-key={i.id} className={cn(entering.has(i.id) && 'motion-enter')}>…)}</ul>
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { flipFrom, MOTION } from '@/lib/motion';

const EMPTY: ReadonlySet<string> = new Set();

interface Seen {
  sig: string;
  keys: readonly string[];
  /** 这次相对上次是不是小改动（要播 FLIP） */
  small: boolean;
  /** 这次新出现的 key（要淡入） */
  entering: ReadonlySet<string>;
}

export function useListMotion<T extends HTMLElement>(
  keys: readonly string[],
  opts: { enabled?: boolean; max?: number } = {},
) {
  const enabled = opts.enabled ?? true;
  const max = opts.max ?? 3;
  const sig = enabled ? keys.join('\u0000') : null;
  // 派生状态：key 列表一变就在本次渲染里算出「新出现的」与「是不是小改动」（不在渲染中读写 ref）
  const [seen, setSeen] = useState<Seen | null>(null);
  if (sig === null) {
    if (seen !== null) setSeen(null);
  } else if (!seen || seen.sig !== sig) {
    let small = false;
    let entering = EMPTY;
    // seen 为空 = 刚加载出来（或刚恢复可用）：当作基线，不动
    if (seen) {
      const before = new Set(seen.keys);
      const after = new Set(keys);
      const added = keys.filter(k => !before.has(k));
      const removed = seen.keys.filter(k => !after.has(k)).length;
      small = added.length + removed > 0 && added.length + removed <= max;
      if (small && added.length > 0) entering = new Set(added);
    }
    setSeen({ sig, keys, small, entering });
  }

  const ref = useRef<T | null>(null);
  const last = useRef(new Map<string, { x: number; y: number }>());
  const small = seen?.sig === sig ? seen.small : false;
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) {
      last.current = new Map();
      return;
    }
    const origin = root.getBoundingClientRect();
    const viewH = window.innerHeight;
    const next = new Map<string, { x: number; y: number }>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-flip-key]')) {
      const key = el.dataset.flipKey!;
      const rect = el.getBoundingClientRect();
      const pos = { x: rect.left - origin.left, y: rect.top - origin.top };
      next.set(key, pos);
      const prev = last.current.get(key);
      if (!small || !prev) continue;
      // 不在视野里的位移看不见，省得做
      if (rect.bottom <= 0 || rect.top >= viewH) continue;
      const dy = prev.y - pos.y;
      if (Math.abs(dy) >= 1) flipFrom(el, 0, dy, MOTION.micro);
    }
    last.current = next;
  }, [sig, small]);

  return { ref, entering: seen?.sig === sig ? seen.entering : EMPTY };
}
