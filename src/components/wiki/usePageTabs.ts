/**
 * usePageTabs — 标签页的 React 外衣
 *
 * 状态与不变量全在 pageTabs.ts 的纯 reducer 里，这里只管 React 才有的几件事：
 * ① 宽屏门：窄屏（<1024px）不启用标签页，上层退回上下堆叠的老版面，切窄时标签一并清掉；
 * ② 换宿主页就重开一套标签，别把上一页的标签带过来；换过去先看 localStorage 里有没有存过；
 * ③ 键盘：Esc 关聚焦栏当前那个没钉住的标签、⌘W 同上（钉住的按不动）、⌘⇧T 恢复最近关闭、
 *    ⌘1…9 跳到聚焦栏第 n 个标签（⌘9 = 最后一个，与浏览器一致）；一处 keydown 全管；
 * ④ 持久化：状态一变就 debounce 300ms 写盘，键由调用方给（不给就整个不落盘）；
 * ⑤ 报现场：状态一变就按宿主 rel 发布给 MCP 的 get_app_context（appContextService），未启用 / 卸载时清掉自己那份。
 *
 * 快捷键都带 ⌘/Ctrl，在编辑器里照样生效（浏览器就是这样），所以不问 isEditableTarget；只有
 * 光杆 Esc 要让路——正文里的链接候选菜单、斜杠菜单都拿 Esc 收起自己，不能顺手把标签也关了。
 * mac 原生菜单的 File ▸ Close Window 也绑着 ⌘W，会抢在网页前面关窗口，所以主进程
 * （packages/desktop/src/main.ts 的 buildMenu）换掉了默认菜单、去掉 Close Window，⌘W 才落得到这里。
 */

import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch } from 'react';
import { isEditableTarget } from '@/lib/keyboard';
import { publishPageTabs } from '@/services/appContextService';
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
  /**
   * 存下来的那套标签已经恢复完（不落盘就恒为 true）。
   * 恢复是等索引到位后才做的一次异步回填，会把上次的活动标签重新激活——
   * 想在「标签定下来之后」再动焦点的调用方得等它（见 FullScreenReaderPage 的待跳转位置）。
   */
  restored: boolean;
  /** 开新标签并切过去（同一 rel 已开就切过去）：资料栏、关系图、出处角标都走它 */
  openPeek: OpenPeek;
  dispatch: Dispatch<TabsAction>;
}

function matchWide(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(WIDE_QUERY).matches;
}

/** 宽屏（≥1024，有标签页）与否，跟着窗口宽度变 */
export function useIsWide(): boolean {
  const [wide, setWide] = useState(matchWide);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return wide;
}

export interface PageTabsOptions {
  /** 这套标签存在哪个键下；不给就不持久化 */
  storageKey?: string;
  /**
   * 页面还在不在（拿 wiki 索引问）：恢复标签时把已经删掉的页面筛掉。
   * 索引是异步加载的，宿主页自己都还查不到时先不恢复，等索引到位那一轮再来。
   */
  pageExists?: (rel: string) => boolean;
  /**
   * 不分宽窄都开标签页：主题工作区用。主题页没有右栏，窄屏也放得下一栏标签；
   * 窄屏要是关掉标签，点文档只能整页跳到旧版输出编辑页（右栏关系图、页头当正文显示还会被改写）。
   */
  anyWidth?: boolean;
}

/** @param mainRel 当前宿主页：main 标签挂的就是它 */
export function usePageTabs(mainRel: string, options?: PageTabsOptions): PageTabsApi {
  const { storageKey, pageExists, anyWidth = false } = options ?? {};
  const [state, dispatch] = useReducer(tabsReducer, mainRel, createTabsState);
  const [wide, setWide] = useState(matchWide);
  const enabled = anyWidth || wide;
  // 首挂载时状态已经是按 mainRel 建的，别再白重置一次
  const lastRel = useRef(mainRel);
  // 已经按哪个键恢复过：没恢复之前不许写盘，否则空标签会把存的那份盖掉。
  // 记键不记页，换页与换键才都算「另一套标签」；不落盘时它恒是 null，读写两头都被挡掉。
  // 同一件事另存一份 state：ref 变了不触发渲染，外面等不到「恢复完了」这一下
  const restored = useRef<string | null>(null);
  const [restoredKey, setRestoredKey] = useState<string | null>(null);

  useEffect(() => {
    if (lastRel.current === mainRel) return;
    lastRel.current = mainRel;
    dispatch({ type: 'reset', rel: mainRel });
  }, [mainRel]);

  const openPeek = useCallback<OpenPeek>((rel, opts) => {
    dispatch({ type: 'open', rel, readOnly: opts?.readOnly, blockId: opts?.blockId, position: opts?.position, background: opts?.background, editing: opts?.editing, focusTitle: opts?.focusTitle, preview: opts?.preview });
  }, []);

  // 宽窄切换：窄屏不启用标签页，已开的标签一并清掉（anyWidth 的不管宽窄，标签照旧）
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(WIDE_QUERY);
    const onChange = () => {
      setWide(mql.matches);
      // 切窄把标签清掉，同时把「已恢复」记号也擦掉：再拉宽时重新从盘上恢复，
      // 不然拉宽后那份清空的状态会把存着的标签盖掉
      if (!mql.matches && !anyWidth) {
        restored.current = null;
        setRestoredKey(null);
        dispatch({ type: 'reset', rel: lastRel.current });
      }
    };
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [anyWidth]);

  // 恢复：换宿主页（或索引刚加载出来）时读一次盘
  useEffect(() => {
    if (!enabled || !storageKey || restored.current === storageKey) return;
    if (pageExists && !pageExists(mainRel)) return; // 索引还没到位，下一轮再说
    restored.current = storageKey;
    const saved = loadTabs(storageKey, mainRel, pageExists ?? (() => true));
    if (saved) dispatch({ type: 'replace', state: saved });
    setRestoredKey(storageKey);
  }, [enabled, storageKey, mainRel, pageExists]);

  // 写盘：状态一变就压一拍再落，避免拖动过程里疯狂写
  const pendingSave = useRef<{ key: string; state: TabsState } | null>(null);
  useEffect(() => {
    if (!enabled || !storageKey || restored.current !== storageKey) return;
    pendingSave.current = { key: storageKey, state };
    const timer = setTimeout(() => {
      pendingSave.current = null;
      saveTabs(storageKey, state);
    }, SAVE_DELAY);
    return () => clearTimeout(timer);
  }, [enabled, storageKey, state]);
  // 换主题或离开时还没落盘的那一拍要补上，否则刚关的标签下次回来又开着
  useEffect(() => () => {
    const pending = pendingSave.current;
    pendingSave.current = null;
    if (pending) saveTabs(pending.key, pending.state);
  }, [storageKey]);

  // 报给 MCP 的 get_app_context：开着哪些标签、眼前是哪一个；窄屏没有标签就不报。
  // 带上本实例的身份，同一宿主新挂的那份先发布时，旧的清理不会把它擦掉
  const publisher = useRef({});
  const published = enabled ? state : null;
  useEffect(() => {
    const owner = publisher.current;
    publishPageTabs(mainRel, published, owner);
    return () => publishPageTabs(mainRel, null, owner);
  }, [mainRel, published]);

  // 一处 keydown 管全部标签快捷键
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 谁先用掉这次 Esc 并 preventDefault，工作区就不再连带关标签；属于防御，项目的 Base UI 弹层自己会截断传播
        if (e.defaultPrevented) return;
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
        // 钉住的（含 main）关不掉，但 ⌘W 一律拦下：不拦会被外面当成「关窗口」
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

  return { state, enabled, restored: !storageKey || restoredKey === storageKey, openPeek, dispatch };
}
