/**
 * pageTabsStorage — 标签页持久化（localStorage，键由调用方给）
 *
 * 关 app 重开同一个宿主页，标签与分屏形状还在。键不在这里拼：主题工作台一套键、阅读器另一套，
 * 各自的入口函数自己定（见 `topicTabsStorageKey`），这里只认一个字符串。存的是「形状」不是
 * 「实例」：id 与 seq 都不写盘，恢复时重发一套；`closed`（最近关闭栈）与 `anchor`（段落定位）
 * 都是一次性的，也不存。
 *
 * 盘上的东西随时可能过期——页面被删、被改名、被合并——所以恢复时拿当前索引逐条筛：标签当前
 * 那一页不在了就整条丢掉，历史里不在的条目剔掉再把 cursor 拉回去。main 的 rel 永远以现在
 * 打开的这一页为准，不从盘上取（重名/改名时盘上的可能已经不是它了）。
 *
 * 序列化与恢复都是纯函数，好测；读写 localStorage 的两只薄壳负责兜住坏 JSON 与写不进去。
 */

import type { PageTab, Pane, TabsState } from './pageTabs';

export interface SavedTab {
  rel: string;
  history: string[];
  cursor: number;
  readOnly: boolean;
  pinned: boolean;
  main?: true;
  preview?: true;
}

export interface SavedPane {
  tabs: SavedTab[];
  /** 激活标签在 tabs 里的下标：id 不写盘，只能靠位置对上 */
  active: number;
}

export interface SavedTabs {
  panes: SavedPane[];
  /** 聚焦栏在 panes 里的下标 */
  focusedPane: number;
}

/** 主题工作台的键：保持 `pageTabs:<主题rel>` 原样，换了键会让已存的标签布局全部失效 */
export function topicTabsStorageKey(mainRel: string): string {
  return `pageTabs:${mainRel}`;
}

export function serializeTabs(state: TabsState): SavedTabs {
  return {
    panes: state.panes.map(pane => ({
      tabs: pane.tabs.map(tab => ({
        rel: tab.rel,
        history: tab.history,
        cursor: tab.cursor,
        readOnly: tab.readOnly,
        pinned: tab.pinned,
        ...(tab.main ? { main: true as const } : {}),
        ...(tab.preview ? { preview: true as const } : {}),
      })),
      active: Math.max(0, pane.tabs.findIndex(tab => tab.id === pane.activeId)),
    })),
    focusedPane: Math.max(0, state.panes.findIndex(pane => pane.id === state.focusedPane)),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readTab(value: unknown): SavedTab | null {
  if (!isRecord(value)) return null;
  const { rel, history, cursor } = value;
  if (typeof rel !== 'string' || !rel) return null;
  const trail = Array.isArray(history) && history.every(item => typeof item === 'string')
    ? (history as string[])
    : [rel];
  return {
    rel,
    history: trail.length > 0 ? trail : [rel],
    cursor: typeof cursor === 'number' && Number.isInteger(cursor) ? cursor : 0,
    readOnly: value.readOnly === true,
    pinned: value.pinned === true,
    ...(value.main === true ? { main: true as const } : {}),
    ...(value.preview === true ? { preview: true as const } : {}),
  };
}

/** 历史里已经不存在的页面剔掉，cursor 落到「原位置或它左边最近还活着的那一条」 */
function reviveHistory(saved: SavedTab, exists: (rel: string) => boolean): { history: string[]; cursor: number } {
  const history: string[] = [];
  let cursor = 0;
  saved.history.forEach((rel, i) => {
    if (!exists(rel)) return;
    if (i <= saved.cursor) cursor = history.length;
    history.push(rel);
  });
  // 剔完对不上当前那一页（cursor 本来就越界，或当前页不在历史里）：退化成只有当前这一页
  if (history[cursor] !== saved.rel) return { history: [saved.rel], cursor: 0 };
  return { history, cursor };
}

/** main 恒是所在栏的第一个，钉住区排在它后面——盘上顺序若不合规，这里排回来（稳定排序） */
function rank(tab: PageTab): number {
  if (tab.main) return 0;
  return tab.pinned ? 1 : 2;
}

/**
 * 把盘上的形状变回一份完整状态；盘上是坏数据（结构不对、页面全没了）就给 null，由调用方
 * 退回 `createTabsState`。`exists` 用当前 wiki 索引问，宿主页自己不问（它一定在）。
 */
export function hydrateTabs(saved: unknown, mainRel: string, exists: (rel: string) => boolean): TabsState | null {
  if (!isRecord(saved) || !Array.isArray(saved.panes)) return null;
  let seq = 0;
  const seen = new Set<string>();
  // main 只能有一个：用数组装是为了在 forEach 闭包里改了之后，外面读到的还是最新的
  const mainSlot: PageTab[] = [];
  const panes: Pane[] = [];
  let focused = -1;

  saved.panes.slice(0, 2).forEach((rawPane, paneIndex) => {
    if (!isRecord(rawPane) || !Array.isArray(rawPane.tabs)) return;
    const active = typeof rawPane.active === 'number' ? rawPane.active : 0;
    const tabs: PageTab[] = [];
    let activeId = '';
    rawPane.tabs.forEach((raw, tabIndex) => {
      const savedTab = readTab(raw);
      if (!savedTab) return;
      let tab: PageTab;
      if (savedTab.main && mainSlot.length === 0) {
        // main 只认位置不认盘上的 rel：现在打开的是哪一页，它就是哪一页
        tab = { id: `tab-${seq++}`, rel: mainRel, history: [mainRel], cursor: 0, readOnly: false, pinned: true, main: true };
        mainSlot.push(tab);
      } else {
        if (savedTab.main || !exists(savedTab.rel) || seen.has(savedTab.rel)) return;
        const { history, cursor } = reviveHistory(savedTab, exists);
        tab = {
          id: `tab-${seq++}`,
          rel: savedTab.rel,
          history,
          cursor,
          readOnly: savedTab.readOnly,
          pinned: savedTab.pinned,
          ...(savedTab.preview ? { preview: true as const } : {}),
        };
      }
      if (seen.has(tab.rel)) return;
      seen.add(tab.rel);
      tabs.push(tab);
      if (tabIndex === active) activeId = tab.id;
    });
    if (tabs.length === 0) return;
    tabs.sort((a, b) => rank(a) - rank(b));
    panes.push({
      id: `pane-${seq++}`,
      tabs,
      activeId: activeId || tabs[tabs.length - 1].id,
    });
    if (paneIndex === (typeof saved.focusedPane === 'number' ? saved.focusedPane : 0)) focused = panes.length - 1;
  });

  if (panes.length === 0) return null;
  // 盘上没有 main（旧格式或被改坏）：补一个回首栏首位，不然「关不掉的那一页」就丢了
  if (mainSlot.length === 0) {
    const tab: PageTab = { id: `tab-${seq++}`, rel: mainRel, history: [mainRel], cursor: 0, readOnly: false, pinned: true, main: true };
    panes[0] = { ...panes[0], tabs: [tab, ...panes[0].tabs.filter(item => item.rel !== mainRel)] };
    if (!panes[0].tabs.some(item => item.id === panes[0].activeId)) panes[0] = { ...panes[0], activeId: tab.id };
  }
  return {
    panes,
    focusedPane: panes[focused >= 0 ? focused : 0].id,
    closed: [],
    anchor: null,
    seq,
  };
}

/** @param mainRel 现在打开的宿主页：盘上那条 main 一律改挂到它身上 */
export function loadTabs(storageKey: string, mainRel: string, exists: (rel: string) => boolean): TabsState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    return hydrateTabs(JSON.parse(raw), mainRel, exists);
  } catch {
    // 坏 JSON / 读不到：当没存过，重开一套干净的标签
    return null;
  }
}

export function saveTabs(storageKey: string, state: TabsState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKey, JSON.stringify(serializeTabs(state)));
  } catch {
    // 无痕模式 / 配额满：存不下就算了，标签页本身照常用
  }
}

const TOPIC_TABS_PREFIX = topicTabsStorageKey('');

/** 存下来的一套标签里旧 rel 换成新 rel（当前页与历史都换）；没碰到就原样返回同一个对象 */
export function renameSavedTabsRel(saved: unknown, from: string, to: string): unknown {
  return remapSavedTabsRels(saved, rel => (rel === from ? to : null));
}

/**
 * 存下来的一套标签里的 rel 按 map 换（当前页与历史都换）：map 返回新 rel 就换，返回 null 不动。
 * 原文标签（`book:<id>`）不是 wiki 路径，map 碰不到它们。没碰到就原样返回同一个对象
 */
export function remapSavedTabsRels(saved: unknown, map: (rel: string) => string | null): unknown {
  if (!isRecord(saved) || !Array.isArray(saved.panes)) return saved;
  const swap = (rel: unknown) => (typeof rel === 'string' ? map(rel) : null);
  let changed = false;
  const panes = saved.panes.map(pane => {
    if (!isRecord(pane) || !Array.isArray(pane.tabs)) return pane;
    const tabs = pane.tabs.map(tab => {
      if (!isRecord(tab)) return tab;
      const rel = swap(tab.rel);
      const history = Array.isArray(tab.history) ? tab.history.map(item => swap(item) ?? item) : null;
      const hitHistory = history !== null && history.some((item, i) => item !== (tab.history as unknown[])[i]);
      if (rel === null && !hitHistory) return tab;
      changed = true;
      return {
        ...tab,
        ...(rel !== null ? { rel } : {}),
        ...(hitHistory ? { history } : {}),
      };
    });
    return { ...pane, tabs };
  });
  return changed ? { ...saved, panes } : saved;
}

/**
 * 一批页面换了路径（relocate，文件夹按前缀）：localStorage 里所有工作台的标签布局跟着改。
 * map 返回新 rel = 换，null = 不动，`false` = 这一页被删了：以它为宿主的那一套整份丢掉（套里引到它的标签恢复时自会筛掉）。
 * 以挪走的页为宿主的那一套整份挪到新键下（新键已有就留新键那份）。
 */
export function remapAllSavedTabs(map: (rel: string) => string | null | false): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(TOPIC_TABS_PREFIX)) keys.push(key);
    }
    const inner = (rel: string) => {
      const to = map(rel);
      return typeof to === 'string' ? to : null;
    };
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const host = map(key.slice(TOPIC_TABS_PREFIX.length));
      if (host === false) {
        localStorage.removeItem(key);
        continue;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { continue; }
      const next = remapSavedTabsRels(parsed, inner);
      if (host !== null) {
        if (localStorage.getItem(topicTabsStorageKey(host)) === null) localStorage.setItem(topicTabsStorageKey(host), JSON.stringify(next));
        localStorage.removeItem(key);
      } else if (next !== parsed) {
        localStorage.setItem(key, JSON.stringify(next));
      }
    }
  } catch {
    // 读写不了就算了：恢复时会把找不到的页面筛掉，标签布局只是少几条
  }
}

/**
 * 页面换了路径（内容总结迁成总结）：localStorage 里所有工作台的标签布局跟着改——
 * 各套标签里的旧 rel 换新 rel；以旧页为宿主的那一套整份挪到新键下（新键已有就留新键那份）。
 */
export function renameRelInAllSavedTabs(from: string, to: string): void {
  if (typeof localStorage === 'undefined' || from === to) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(TOPIC_TABS_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { continue; }
      const next = renameSavedTabsRel(parsed, from, to);
      if (key === topicTabsStorageKey(from)) {
        if (localStorage.getItem(topicTabsStorageKey(to)) === null) localStorage.setItem(topicTabsStorageKey(to), JSON.stringify(next));
        localStorage.removeItem(key);
      } else if (next !== parsed) {
        localStorage.setItem(key, JSON.stringify(next));
      }
    }
  } catch {
    // 读写不了就算了：恢复时会把找不到的页面筛掉，标签布局只是少几条
  }
}
