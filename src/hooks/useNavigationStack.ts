/**
 * useNavigationStack — 轻量导航栈（BEV-190 / 评审 P0-3 决策）
 *
 * 原则（评审决策 B）：「返回」永远回到来时那一屏，而不是某个固定页面。
 * 栈记录 [{page, params}]：push 进入新屏、back 弹回上一屏、reset 切根（侧边栏 Tab）。
 * 目前承载整屏阅读（FullScreenReaderPage）与 wiki 页的进出，见 App.tsx。
 */

import { useCallback, useState } from 'react';

export function useNavigationStack<T>(initial: T) {
  const [stack, setStack] = useState<T[]>([initial]);

  const push = useCallback((view: T) => setStack(s => [...s, view]), []);
  /** 弹回上一屏；已是栈底则原地不动（保底不出现空栈） */
  const back = useCallback(() => setStack(s => (s.length > 1 ? s.slice(0, -1) : s)), []);
  /** 替换当前屏（不增加栈深，如 reader 内切书） */
  const replace = useCallback((view: T) => setStack(s => [...s.slice(0, -1), view]), []);
  /** 切根（侧边栏 Tab）：清栈只留新根 */
  const reset = useCallback((view: T) => setStack([view]), []);
  /** 原地改写栈里的每一屏（页面换了路径时把旧 rel 换掉），不增减栈深；一屏都没变就不换栈 */
  const rewrite = useCallback((map: (view: T) => T) => setStack(s => {
    const next = s.map(map);
    return next.every((view, i) => view === s[i]) ? s : next;
  }), []);

  return {
    current: stack[stack.length - 1],
    canBack: stack.length > 1,
    /** 整条栈：外壳要从里面取「最近的那个 tab」给导航栏高亮（见 App） */
    stack,
    push, back, replace, reset, rewrite,
  };
}
