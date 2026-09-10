/**
 * usePageTabs — 主题工作区标签页的 React 外衣
 *
 * 状态与不变量全在 pageTabs.ts 的纯 reducer 里，这里只管 React 才有的几件事：
 * ① 宽屏门：窄屏（<1024px）不启用标签页，上层退回上下堆叠的老版面，切窄时标签一并清掉；
 * ② 换主题页就重开一套标签，别把上一页的标签带过来；换过去先看 localStorage 里有没有存过；
 * ③ 键盘：Esc 关聚焦栏当前那个没钉住的标签、⌘W 同上（钉住的按不动）、⌘⇧T 恢复最近关闭、
 *    ⌘1…9 跳到聚焦栏第 n 个标签（⌘9 = 最后一个，与浏览器一致）；一处 keydown 全管；
 * ④ 持久化：状态一变就 debounce 300ms 写盘，键是 `pageTabs:<主题rel>`。
 *
 * 快捷键都带 ⌘/Ctrl，在编辑器里照样生效（浏览器就是这样），所以不问 isEditableTarget；只有
 * 光杆 Esc 要让路——正文里的链接候选菜单、斜杠菜单都拿 Esc 收起自己，不能顺手把标签也关了。
 * mac 原生菜单的 File ▸ Close Window 也绑着 ⌘W，会抢在网页前面关窗口，所以 `src-tauri` 里
 * 换掉了默认菜单（去掉两处 close_window），⌘W 才落得到这里。
 */

import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch } from 'react';
import { isEditableTarget } from '@/lib/keyboard';
import type { OpenPeek } from './peekContext';
import { createTabsState, focusedTab, tabsReducer, type TabsAction, type TabsState } from './pageTabs';
import { loadTabs, saveTabs } from './pageTabsStorage';

/** 标签页只在宽屏成立，窄屏保持上下堆叠的老版面 */
export const WIDE_QUERY = '(min-width: 1024px)';

/** 写盘节流：拖标签、来回切标签都在改状态，没必要每一下都落 localStorage */
const SAVE_DELAY = 300;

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

/**
 * @param mainRel 当前主题页
 * @param pageExists 页面还在不在（拿 wiki 索引问）：恢复标签时把已经删掉的页面筛掉。
 *   索引是异步加载的，主题页自己都还查不到时先不恢复，等索引到位那一轮再来。
 */
export function usePageTabs(mainRel: string, pageExists?: (rel: string) => boolean): PageTabsApi {
  const [state, dispatch] = useReducer(tabsReducer, mainRel, createTabsState);
  const [enabled, setEnabled] = useState(matchWide);
  // 首挂载时状态已经是按 mainRel 建的，别再白重置一次
  const lastRel = useRef(mainRel);
  // 已经按哪一页恢复过：没恢复之前不许写盘，否则空标签会把存的那份盖掉
  const restored = useRef<string | null>(null);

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
      // 切窄把标签清掉，同时把「已恢复」记号也擦掉：再拉宽时重新从盘上恢复，
      // 不然拉宽后那份清空的状态会把存着的标签盖掉
      if (!mql.matches) {
        restored.current = null;
        dispatch({ type: 'reset', rel: lastRel.current });
      }
    };
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  // 恢复：换主题页（或索引刚加载出来）时读一次盘
  useEffect(() => {
    if (!enabled || restored.current === mainRel) return;
    if (pageExists && !pageExists(mainRel)) return; // 索引还没到位，下一轮再说
    restored.current = mainRel;
    const saved = loadTabs(mainRel, pageExists ?? (() => true));
    if (saved) dispatch({ type: 'replace', state: saved });
  }, [enabled, mainRel, pageExists]);

  // 写盘：状态一变就压一拍再落，避免拖动过程里疯狂写
  useEffect(() => {
    if (!enabled || restored.current !== mainRel) return;
    const timer = setTimeout(() => saveTabs(mainRel, state), SAVE_DELAY);
    return () => clearTimeout(timer);
  }, [enabled, mainRel, state]);

  // 一处 keydown 管全部标签快捷键
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 编辑器里的 Esc 是收菜单/退选区，让给它
        if (isEditableTarget(e)) return;
        const tab = focusedTab(state);
        if (!tab || tab.pinned) return;
        dispatch({ type: 'close', tabId: tab.id });
        return;
      }
      // mac 是 ⌘，其余平台 Ctrl；带 Alt 的组合另有用途，不认
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'w' && !e.shiftKey) {
        // 钉住的（含主题标签）关不掉，但 ⌘W 一律拦下：不拦会被外面当成「关窗口」
        e.preventDefault();
        const tab = focusedTab(state);
        if (tab && !tab.pinned) dispatch({ type: 'close', tabId: tab.id });
        return;
      }
      if (key === 't' && e.shiftKey) {
        e.preventDefault();
        dispatch({ type: 'reopenClosed' });
        return;
      }
      if (!e.shiftKey && e.key >= '1' && e.key <= '9') {
        e.preventDefault();
        const pane = state.panes.find(item => item.id === state.focusedPane);
        if (!pane) return;
        // ⌘9 恒是最后一个，与浏览器一致；中间没那么多标签就什么也不做
        const index = e.key === '9' ? pane.tabs.length - 1 : Number(e.key) - 1;
        const tab = pane.tabs[index];
        if (tab) dispatch({ type: 'activate', pane: pane.id, tabId: tab.id });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, state]);

  return { state, enabled, openPeek, dispatch };
}
