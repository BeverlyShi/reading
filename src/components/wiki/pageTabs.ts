/**
 * pageTabs — 主题工作区标签页的状态机（浏览器式标签 · 最多左右两栏）
 *
 * 一个标签一个页面，一次只看一页；左栏第一个标签恒是主题页本身（main），钉住、不能关、不能拖走。
 * 状态全在这只纯函数里，hook（usePageTabs）只负责 useReducer、宽屏门与 Esc，UI 全在 TabStrip /
 * WikiPageShell —— 拖拽、右键、快捷键后面几批都只是往这里派动作，不再各自记一份状态。
 *
 * 三条不变量，每个动作出口都靠 normalize 兜住：
 * ① 左栏恒存在，首位恒是 main 标签；右栏空了就整栏消失，回到单栏；
 * ② 每栏的 activeId 必须指向自己的标签；focusedPane 必须指向还在的栏；
 * ③ 同一个 rel 全局只开一个标签——open / navigate 撞上已开的就切过去，不重复开。
 *    back / forward 是沿标签自己的历史走，不做去重（去重会把历史走断）。
 *
 * id 与定位锚点的 seq 都从 state.seq 上取：计数器进状态而不是模块变量，reducer 才是真纯函数，
 * 同样的 state + action 永远给同样的结果。
 */

export type PaneId = 'left' | 'right';

export interface PageTab {
  /** 稳定 id：拖拽与 React key 用，rel 会随标签内跳转变，不能拿来当身份 */
  id: string;
  /** 当前显示的页面 */
  rel: string;
  /** 标签内历史，含当前 */
  history: string[];
  cursor: number;
  /** 资料栏开出来的侧预览只读；正式 wiki 页与关系图预览仍可编辑 */
  readOnly: boolean;
  /** 钉住的标签里点链接开新标签，不在本标签内换页 */
  pinned: boolean;
  /** 主题页标签：不能关、不能拖、永远左栏第一 */
  main?: true;
}

export interface Pane {
  id: PaneId;
  tabs: PageTab[];
  activeId: string;
}

/** 开标签时要定位到的段落：seq 每次点角标都自增，同一段点两次也要重滚一趟 */
export interface PeekAnchor {
  rel: string;
  blockId: string;
  seq: number;
}

export interface TabsState {
  /** 长度 1 或 2，panes[0] 恒为 left */
  panes: Pane[];
  focusedPane: PaneId;
  /** 最近关闭栈（⌘⇧T），新的在前 */
  closed: PageTab[];
  anchor: PeekAnchor | null;
  /** 单调自增：发标签 id 也发锚点 seq */
  seq: number;
}

export type TabsAction =
  /** 换主题页（或窄屏回来）：整套标签重开 */
  | { type: 'reset'; rel: string }
  | { type: 'open'; rel: string; readOnly?: boolean; blockId?: string; background?: boolean; pane?: PaneId }
  /** 标签内跳转：截断 forward 段再压栈 */
  | { type: 'navigate'; tabId: string; rel: string; blockId?: string }
  | { type: 'activate'; pane: PaneId; tabId: string }
  | { type: 'focusPane'; pane: PaneId }
  | { type: 'close'; tabId: string }
  | { type: 'closeOthers'; tabId: string }
  | { type: 'closeRight'; tabId: string }
  | { type: 'togglePin'; tabId: string }
  | { type: 'back'; tabId: string }
  | { type: 'forward'; tabId: string }
  | { type: 'reorder'; pane: PaneId; from: number; to: number }
  | { type: 'moveToPane'; tabId: string; pane: PaneId; index?: number }
  | { type: 'split'; tabId: string; side: PaneId }
  | { type: 'closePane'; pane: PaneId }
  | { type: 'reopenClosed' }
  | { type: 'clearAnchor' };

/** 最近关闭栈上限：再多也没人找得回来，白占内存 */
const CLOSED_LIMIT = 10;

export function createTabsState(rel: string): TabsState {
  const main: PageTab = { id: 'tab-0', rel, history: [rel], cursor: 0, readOnly: false, pinned: true, main: true };
  return {
    panes: [{ id: 'left', tabs: [main], activeId: main.id }],
    focusedPane: 'left',
    closed: [],
    anchor: null,
    seq: 1,
  };
}

export function findTab(state: TabsState, tabId: string): { pane: Pane; index: number; tab: PageTab } | null {
  for (const pane of state.panes) {
    const index = pane.tabs.findIndex(tab => tab.id === tabId);
    if (index !== -1) return { pane, index, tab: pane.tabs[index] };
  }
  return null;
}

export function findByRel(state: TabsState, rel: string): { pane: Pane; index: number; tab: PageTab } | null {
  for (const pane of state.panes) {
    const index = pane.tabs.findIndex(tab => tab.rel === rel);
    if (index !== -1) return { pane, index, tab: pane.tabs[index] };
  }
  return null;
}

/** 某栏当前激活的标签；栏不在（右栏已收）时给 null */
export function activeTab(state: TabsState, paneId: PaneId): PageTab | null {
  const pane = state.panes.find(item => item.id === paneId);
  return pane?.tabs.find(tab => tab.id === pane.activeId) ?? null;
}

/** 聚焦栏当前那一页：右栏元信息、资料栏高亮都跟着它走 */
export function focusedTab(state: TabsState): PageTab | null {
  return activeTab(state, state.focusedPane);
}

function replacePane(state: TabsState, paneId: PaneId, fn: (pane: Pane) => Pane): TabsState {
  return { ...state, panes: state.panes.map(pane => (pane.id === paneId ? fn(pane) : pane)) };
}

function replaceTab(state: TabsState, tabId: string, fn: (tab: PageTab) => PageTab): TabsState {
  return {
    ...state,
    panes: state.panes.map(pane => ({
      ...pane,
      tabs: pane.tabs.map(tab => (tab.id === tabId ? fn(tab) : tab)),
    })),
  };
}

/** 空的右栏就地收掉、activeId 与 focusedPane 都拉回还在的标签上 */
function normalize(state: TabsState): TabsState {
  const panes = state.panes
    .filter(pane => pane.id === 'left' || pane.tabs.length > 0)
    .map(pane => (pane.tabs.some(tab => tab.id === pane.activeId)
      ? pane
      : { ...pane, activeId: pane.tabs[pane.tabs.length - 1]?.id ?? '' }));
  const focusedPane = panes.some(pane => pane.id === state.focusedPane) ? state.focusedPane : 'left';
  return { ...state, panes, focusedPane };
}

function activate(state: TabsState, paneId: PaneId, tabId: string): TabsState {
  return { ...replacePane(state, paneId, pane => ({ ...pane, activeId: tabId })), focusedPane: paneId };
}

/** 关标签统一从这里走：main 关不掉，其余进最近关闭栈 */
function closeTabs(state: TabsState, paneId: PaneId, victims: PageTab[]): TabsState {
  const doomed = victims.filter(tab => !tab.main);
  if (doomed.length === 0) return state;
  const ids = new Set(doomed.map(tab => tab.id));
  const pane = state.panes.find(item => item.id === paneId)!;
  const index = pane.tabs.findIndex(tab => tab.id === pane.activeId);
  const tabs = pane.tabs.filter(tab => !ids.has(tab.id));
  // 关掉的正是激活标签：落到右邻居，右边没活口了就落到最后一个
  const rightward = pane.tabs.find((tab, i) => i > index && !ids.has(tab.id));
  const activeId = ids.has(pane.activeId)
    ? (rightward ?? tabs[tabs.length - 1])?.id ?? ''
    : pane.activeId;
  const closed = [...doomed].reverse().concat(state.closed).slice(0, CLOSED_LIMIT);
  return normalize(replacePane({ ...state, closed }, paneId, () => ({ ...pane, tabs, activeId })));
}

function moveWithin(tabs: PageTab[], from: number, to: number): PageTab[] {
  const next = [...tabs];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

function moveToPane(state: TabsState, tabId: string, targetId: PaneId, index?: number): TabsState {
  const found = findTab(state, tabId);
  if (!found || found.tab.main) return state;
  const target = state.panes.find(pane => pane.id === targetId);
  if (found.pane.id === targetId) {
    // 同栏内挪位就是排序；main 恒在首位，别让人插到它前面
    const to = Math.max(target!.tabs[0]?.main ? 1 : 0, Math.min(index ?? target!.tabs.length - 1, target!.tabs.length - 1));
    return replacePane(state, targetId, pane => ({ ...pane, tabs: moveWithin(pane.tabs, found.index, to) }));
  }
  const without = replacePane(state, found.pane.id, pane => ({ ...pane, tabs: pane.tabs.filter(tab => tab.id !== tabId) }));
  if (!target) {
    // 右栏还不存在：这一下就是分屏
    return normalize({ ...without, panes: [...without.panes, { id: 'right', tabs: [found.tab], activeId: tabId }], focusedPane: 'right' });
  }
  const at = Math.max(target.tabs[0]?.main ? 1 : 0, Math.min(index ?? target.tabs.length, target.tabs.length));
  const moved = replacePane(without, targetId, pane => ({
    ...pane,
    tabs: [...pane.tabs.slice(0, at), found.tab, ...pane.tabs.slice(at)],
    activeId: tabId,
  }));
  return normalize({ ...moved, focusedPane: targetId });
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case 'reset':
      return { ...createTabsState(action.rel), seq: state.seq + 1 };

    case 'clearAnchor':
      return state.anchor ? { ...state, anchor: null } : state;

    case 'open': {
      let seq = state.seq;
      let anchor = state.anchor;
      if (action.blockId) anchor = { rel: action.rel, blockId: action.blockId, seq: seq++ };
      const existing = findByRel(state, action.rel);
      // 已经开着（任一栏）：切过去，不重复开；后台开则连切都不切
      if (existing) {
        const next = { ...state, anchor, seq };
        return action.background ? next : normalize(activate(next, existing.pane.id, existing.tab.id));
      }
      const paneId = state.panes.some(pane => pane.id === action.pane) ? action.pane! : state.focusedPane;
      const tab: PageTab = {
        id: `tab-${seq++}`,
        rel: action.rel,
        history: [action.rel],
        cursor: 0,
        readOnly: !!action.readOnly,
        pinned: false,
      };
      const opened = replacePane({ ...state, anchor, seq }, paneId, pane => ({
        ...pane,
        tabs: [...pane.tabs, tab],
        activeId: action.background ? pane.activeId : tab.id,
      }));
      return normalize(action.background ? opened : { ...opened, focusedPane: paneId });
    }

    case 'navigate': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      let seq = state.seq;
      let anchor = state.anchor;
      if (action.blockId) anchor = { rel: action.rel, blockId: action.blockId, seq: seq++ };
      const base = { ...state, anchor, seq };
      if (found.tab.rel === action.rel) return base;
      // 别的标签已经在讲这一页：切过去，不在本标签里再开一份
      const existing = findByRel(state, action.rel);
      if (existing) return normalize(activate(base, existing.pane.id, existing.tab.id));
      return replaceTab(base, action.tabId, tab => {
        const history = [...tab.history.slice(0, tab.cursor + 1), action.rel];
        return { ...tab, rel: action.rel, history, cursor: history.length - 1 };
      });
    }

    case 'activate': {
      const pane = state.panes.find(item => item.id === action.pane);
      if (!pane || !pane.tabs.some(tab => tab.id === action.tabId)) return state;
      return activate(state, action.pane, action.tabId);
    }

    case 'focusPane':
      return state.panes.some(pane => pane.id === action.pane) ? { ...state, focusedPane: action.pane } : state;

    case 'close': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      return closeTabs(state, found.pane.id, [found.tab]);
    }

    case 'closeOthers': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      const victims = found.pane.tabs.filter(tab => tab.id !== action.tabId);
      return activate(closeTabs(state, found.pane.id, victims), found.pane.id, action.tabId);
    }

    case 'closeRight': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      // 钉住的标签跳过：与浏览器一致，「关闭右侧」不碰钉住的
      const victims = found.pane.tabs.slice(found.index + 1).filter(tab => !tab.pinned);
      return closeTabs(state, found.pane.id, victims);
    }

    case 'togglePin': {
      const found = findTab(state, action.tabId);
      if (!found || found.tab.main) return state;
      return replaceTab(state, action.tabId, tab => ({ ...tab, pinned: !tab.pinned }));
    }

    case 'back':
    case 'forward': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      const cursor = found.tab.cursor + (action.type === 'back' ? -1 : 1);
      if (cursor < 0 || cursor >= found.tab.history.length) return state;
      return replaceTab(state, action.tabId, tab => ({ ...tab, cursor, rel: tab.history[cursor] }));
    }

    case 'reorder': {
      const pane = state.panes.find(item => item.id === action.pane);
      if (!pane) return state;
      const min = pane.tabs[0]?.main ? 1 : 0;
      const from = action.from;
      const to = Math.max(min, Math.min(action.to, pane.tabs.length - 1));
      if (from < min || from >= pane.tabs.length || from === to) return state;
      return replacePane(state, action.pane, item => ({ ...item, tabs: moveWithin(item.tabs, from, to) }));
    }

    case 'moveToPane':
      return moveToPane(state, action.tabId, action.pane, action.index);

    case 'split': {
      const found = findTab(state, action.tabId);
      if (!found || found.tab.main) return state;
      if (state.panes.length > 1) return moveToPane(state, action.tabId, action.side);
      // 主题标签恒在左栏，所以「拖到左缘」= 这一页留在主题这边，其余标签整体让到右栏
      if (action.side === 'left') {
        const rest = found.pane.tabs.filter(tab => !tab.main && tab.id !== action.tabId);
        if (rest.length === 0) return state;
        const restIds = new Set(rest.map(tab => tab.id));
        return normalize({
          ...state,
          panes: [
            { id: 'left', tabs: found.pane.tabs.filter(tab => !restIds.has(tab.id)), activeId: action.tabId },
            { id: 'right', tabs: rest, activeId: rest[rest.length - 1].id },
          ],
          focusedPane: 'left',
        });
      }
      return moveToPane(state, action.tabId, 'right');
    }

    case 'closePane': {
      const pane = state.panes.find(item => item.id === action.pane);
      if (!pane || state.panes.length < 2) return state;
      if (action.pane === 'right') return closeTabs(state, 'right', pane.tabs);
      // 关左栏：main 关不掉，它跟着挪进右栏，右栏就地升格为唯一的左栏
      const right = state.panes.find(item => item.id === 'right')!;
      const main = pane.tabs.find(tab => tab.main)!;
      const closed = [...pane.tabs.filter(tab => !tab.main)].reverse().concat(state.closed).slice(0, CLOSED_LIMIT);
      return normalize({
        ...state,
        panes: [{ id: 'left', tabs: [main, ...right.tabs], activeId: right.activeId }],
        focusedPane: 'left',
        closed,
      });
    }

    case 'reopenClosed': {
      const [tab, ...rest] = state.closed;
      if (!tab) return state;
      // rel 可能已经被别的标签占了：那就只当是切过去
      const existing = findByRel(state, tab.rel);
      if (existing) return normalize(activate({ ...state, closed: rest }, existing.pane.id, existing.tab.id));
      const revived: PageTab = { ...tab, id: `tab-${state.seq}` };
      const reopened = replacePane({ ...state, closed: rest, seq: state.seq + 1 }, state.focusedPane, pane => ({
        ...pane,
        tabs: [...pane.tabs, revived],
        activeId: revived.id,
      }));
      return normalize(reopened);
    }
  }
}
