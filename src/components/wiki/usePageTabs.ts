/**
 * usePageTabs — 主题工作区标签页的 React 外衣
 *
 * 状态与不变量全在 pageTabs.ts 的纯 reducer 里，这里只管三件 React 才有的事：
 * ① 宽屏门：窄屏（<1024px）不启用标签页，上层退回上下堆叠的老版面，切窄时标签一并清掉；
 * ② 换主题页就重开一套标签，别把上一页的标签带过来；
 * ③ Esc 关掉聚焦栏当前那个没钉住的标签（主题标签钉着，按不掉）。
 */

import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch } from 'react';
import type { OpenPeek } from './peekContext';
import { createTabsState, focusedTab, tabsReducer, type TabsAction, type TabsState } from './pageTabs';

/** 标签页只在宽屏成立，窄屏保持上下堆叠的老版面 */
export const WIDE_QUERY = '(min-width: 1024px)';

export interface PageTabsApi {
  state: TabsState;
  /** 宽屏才为 true；false 时上层退回老版面 */
  enabled: boolean;
  /** 开新标签并切过去（同一 rel 已开就切过去）：资料栏、关系图、出处角标都走它 */
  openPeek: OpenPeek;
  dispatch: Dispatch<TabsAction>;
}

function matchWide(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(WIDE_QUERY).matches;
}

export function usePageTabs(mainRel: string): PageTabsApi {
  const [state, dispatch] = useReducer(tabsReducer, mainRel, createTabsState);
  const [enabled, setEnabled] = useState(matchWide);
  // 首挂载时状态已经是按 mainRel 建的，别再白重置一次
  const lastRel = useRef(mainRel);

  useEffect(() => {
    if (lastRel.current === mainRel) return;
    lastRel.current = mainRel;
    dispatch({ type: 'reset', rel: mainRel });
  }, [mainRel]);

  const openPeek = useCallback<OpenPeek>((rel, opts) => {
    dispatch({ type: 'open', rel, readOnly: opts?.readOnly, blockId: opts?.blockId, background: opts?.background });
  }, []);

  // 宽窄切换：窄屏不启用标签页，已开的标签一并清掉
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(WIDE_QUERY);
    const onChange = () => {
      setEnabled(mql.matches);
      if (!mql.matches) dispatch({ type: 'reset', rel: lastRel.current });
    };
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  // Esc 关掉聚焦栏当前那一个没钉住的标签
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tab = focusedTab(state);
      if (!tab || tab.pinned) return;
      dispatch({ type: 'close', tabId: tab.id });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, state]);

  return { state, enabled, openPeek, dispatch };
}
