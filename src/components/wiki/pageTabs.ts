/**
 * pageTabs — 标签页的状态机（浏览器式标签 · 最多左右两栏）
 *
 * 一个标签一个页面，一次只看一页；宿主页标签（main）钉住、不能关、不能拖走，永远是它所在那一栏
 * 的第一个。main 是「这套标签的宿主页」这个通用位置：主题工作台用它承载主题页，阅读器用它承载正文。状态全在这只纯函数里，hook（usePageTabs）只负责 useReducer、宽屏门与 Esc，UI 全在
 * TabStrip / WikiPageShell —— 拖拽、右键、快捷键都只是往这里派动作，不再各自记一份状态。
 *
 * 栏的 id 与位置无关（`pane-<n>`），左右由 panes 数组顺序决定：把标签拖到左缘时是在最左边新开一
 * 栏，main 那一栏整体让到右边——栏 id 不变，React key 才不会重挂载（编辑器实例要活下来）。
 *
 * 不变量，每个动作出口都靠 normalize 兜住：
 * ① panes 长度 1 或 2，空栏就地消失；main 所在的栏永远非空，所以至少剩一栏；
 * ② main 恒是它所在栏的首位，reorder / moveToPane 都动不了它；
 * ③ 钉住区与未钉住区不互相插队：钉住的标签只能在 main 之后的钉住区里排，取消钉住就落到未钉住区最前；
 * ④ 每栏的 activeId 必须指向自己的标签；focusedPane 必须指向还在的栏；
 * ⑤ 同一个 rel 全局只开一个标签——open / navigate 撞上已开的就切过去，不重复开。
 *    back / forward 是沿标签自己的历史走，不做去重（去重会把历史走断）。
 *
 * id 与定位锚点的 seq 都从 state.seq 上取：计数器进状态而不是模块变量，reducer 才是真纯函数，
 * 同样的 state + action 永远给同样的结果。
 */

/** 栏 id：与左右位置无关的稳定标识，位置只看它在 panes 数组里的下标 */
export type PaneId = string;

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
  /** 钉住：排在钉住区，⌘W / Esc 关不掉 */
  pinned: boolean;
  /** 宿主页标签：不能关、不能拖、永远是所在栏的第一个 */
  main?: true;
  /** 预览标签：左栏单击开的，下一次单击把它换掉，不会越开越多。双击文件或标签才固定下来 */
  preview?: true;
  /** 一次性意图：卡片挂上后直接进编辑态（新建的概念 / 实体页），卡片消费后派 clearStartEditing 清掉；不持久化 */
  startEditing?: true;
  /** 一次性意图：卡片挂上后聚焦标题框并全选（新建的文档、「⋯ → 重命名」），同样由 clearStartEditing 清掉；不持久化 */
  focusTitle?: true;
  /** 从哪个标签的正文链接开出来的：同一页连着开几个，按点的先后排在它右边（同 Chrome）；不持久化 */
  openerId?: string;
}

export interface Pane {
  id: PaneId;
  tabs: PageTab[];
  activeId: string;
}

/**
 * 开标签时要定位到的地方：seq 每次点都自增，同一处点两次也要重滚一趟。
 * wiki 页给 blockId（滚到那一段），原文标签给 position（阅读器的位置，摘录页的「原文位置」）。
 */
export interface PeekAnchor {
  rel: string;
  blockId?: string;
  position?: string;
  seq: number;
}

export interface TabsState {
  /** 长度 1 或 2，左右看下标；栏 id 不带位置含义 */
  panes: Pane[];
  focusedPane: PaneId;
  /** 最近关闭栈（⌘⇧T），新的在前 */
  closed: PageTab[];
  anchor: PeekAnchor | null;
  /** 单调自增：发标签 id、栏 id，也发锚点 seq */
  seq: number;
}

/** 分屏投放的方位（与栏 id 无关，只说左右） */
export type PaneSide = 'left' | 'right';

export type TabsAction =
  /** 换宿主页（或窄屏回来）：整套标签重开 */
  | { type: 'reset'; rel: string }
  /** 整份换掉：只给「从 localStorage 恢复」用，state 由 pageTabsStorage 的纯函数造好 */
  | { type: 'replace'; state: TabsState }
  /** after：正文链接开的，新标签插在来源标签右边（它之前开过的那几个之后），不加在末尾 */
  | { type: 'open'; rel: string; readOnly?: boolean; blockId?: string; position?: string; background?: boolean; pane?: PaneId; editing?: boolean; focusTitle?: boolean; preview?: boolean; after?: string }
  /** 标签内跳转：截断 forward 段再压栈 */
  /** 预览标签转成固定标签 */
  | { type: 'keepTab'; tabId: string }
  | { type: 'navigate'; tabId: string; rel: string; blockId?: string; position?: string }
  | { type: 'activate'; pane: PaneId; tabId: string }
  | { type: 'focusPane'; pane: PaneId }
  | { type: 'close'; tabId: string }
  /** 页面没了（删掉的文档）：关掉所有栏里当前页是它的标签（宿主页标签除外）；标签历史里的旧 rel 不动 */
  | { type: 'closeRel'; rel: string }
  /** 页面改了名（改名的文档）：所有栏、所有标签的当前页与历史里的旧 rel 换成新 rel，最近关闭栈与定位锚点同样换 */
  | { type: 'renameRel'; from: string; to: string }
  | { type: 'closeOthers'; tabId: string }
  | { type: 'closeRight'; tabId: string }
  | { type: 'togglePin'; tabId: string }
  | { type: 'back'; tabId: string }
  | { type: 'forward'; tabId: string }
  | { type: 'reorder'; pane: PaneId; from: number; to: number }
  | { type: 'moveToPane'; tabId: string; pane: PaneId; index?: number }
  /** 投到内容区左/右缘：单栏时在那一侧新开一栏，已分屏就是移到那一侧那栏 */
  | { type: 'split'; tabId: string; side: PaneSide }
  /**
   * 在 from 之外的那一栏打开 rel（引用选取态）：已分屏就开在另一栏（已开着就挪过去），
   * 单栏就在右边新分一栏只放它。焦点给新开的那一栏。
   */
  | { type: 'openBeside'; rel: string; from: PaneId; position?: string }
  | { type: 'closePane'; pane: PaneId }
  | { type: 'reopenClosed' }
  | { type: 'clearAnchor' }
  /** 卡片已经按 startEditing / focusTitle 处理过：把这个标签的一次性意图擦掉 */
  | { type: 'clearStartEditing'; tabId: string };

/** 最近关闭栈上限：再多也没人找得回来，白占内存 */
const CLOSED_LIMIT = 10;

export function createTabsState(rel: string): TabsState {
  const main: PageTab = { id: 'tab-0', rel, history: [rel], cursor: 0, readOnly: false, pinned: true, main: true };
  return {
    panes: [{ id: 'pane-0', tabs: [main], activeId: main.id }],
    focusedPane: 'pane-0',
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

/** 空栏就地收掉、activeId 与 focusedPane 都拉回还在的标签上 */
function normalize(state: TabsState): TabsState {
  const kept = state.panes.filter(pane => pane.tabs.length > 0);
  // main 关不掉，所以正常不会一栏不剩；真剩不下就把原样退回去，别把状态搞成空的
  const panes = (kept.length > 0 ? kept : state.panes).map(pane => (pane.tabs.some(tab => tab.id === pane.activeId)
    ? pane
    : { ...pane, activeId: pane.tabs[pane.tabs.length - 1]?.id ?? '' }));
  const focusedPane = panes.some(pane => pane.id === state.focusedPane) ? state.focusedPane : panes[0].id;
  return { ...state, panes, focusedPane };
}

/** main 所在的那一栏：宿主页正文那张卡片挂在它下面，开新标签也默认往它里塞 */
export function mainPane(state: TabsState): Pane {
  return state.panes.find(pane => pane.tabs.some(tab => tab.main)) ?? state.panes[0];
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

/**
 * 把 tab 插进 tabs（tabs 里没有它）时合法的下标：main 恒占首位，钉住区在它后面，
 * 未钉住的一律排在钉住区之后——拖动与右键菜单都得守这条，不然钉住就没意义了。
 * 导出给 TabStrip：让位动画要跟真正落点算同一个下标，不然松手会跳一下。
 */
export function insertIndex(tabs: PageTab[], pinned: boolean, index?: number): number {
  const head = tabs.filter(item => item.main || item.pinned).length;
  const first = tabs[0]?.main ? 1 : 0;
  const [min, max] = pinned ? [first, head] : [head, tabs.length];
  return Math.max(min, Math.min(index ?? max, max));
}

/**
 * 标签条把宿主页标签藏起来时（主题页）的落点换算：DOM 里数出来的下标 → 这里认的下标。
 * 拖拽命中判定数的是 `[data-tab-id]`，main 不画出来就比 insertIndex 期望的少一格，
 * 不补回来落点会整体偏左一位。
 */
export function domIndexToTabIndex(pane: Pane, index: number, hideMain?: boolean): number {
  return hideMain && pane.tabs[0]?.main ? index + 1 : index;
}

/** open 动作带的一次性意图 → 标签上的标记 */
function intentOf(action: { editing?: boolean; focusTitle?: boolean }): Pick<PageTab, 'startEditing' | 'focusTitle'> {
  return {
    ...(action.editing ? { startEditing: true as const } : {}),
    ...(action.focusTitle ? { focusTitle: true as const } : {}),
  };
}

function insertTab(tabs: PageTab[], tab: PageTab, index?: number): PageTab[] {
  const at = insertIndex(tabs, tab.pinned, index);
  return [...tabs.slice(0, at), tab, ...tabs.slice(at)];
}

/** 标签被拿走后这一栏该激活谁：右邻居优先，右边没了落到最后一个 */
function fallbackActive(pane: Pane, removedId: string): string {
  if (pane.activeId !== removedId) return pane.activeId;
  const index = pane.tabs.findIndex(tab => tab.id === removedId);
  const rest = pane.tabs.filter(tab => tab.id !== removedId);
  return (pane.tabs.find((tab, i) => i > index && tab.id !== removedId) ?? rest[rest.length - 1])?.id ?? '';
}

function moveToPane(state: TabsState, tabId: string, targetId: PaneId, index?: number): TabsState {
  const found = findTab(state, tabId);
  if (!found || found.tab.main) return state;
  const target = state.panes.find(pane => pane.id === targetId);
  // 目标栏不在（已经收掉了）：什么都不动，开新栏是 split 的活
  if (!target) return state;
  if (found.pane.id === targetId) {
    const rest = found.pane.tabs.filter(tab => tab.id !== tabId);
    return replacePane(state, targetId, pane => ({ ...pane, tabs: insertTab(rest, found.tab, index) }));
  }
  const without = replacePane(state, found.pane.id, pane => ({
    ...pane,
    tabs: pane.tabs.filter(tab => tab.id !== tabId),
    activeId: fallbackActive(pane, tabId),
  }));
  const moved = replacePane(without, targetId, pane => ({
    ...pane,
    tabs: insertTab(pane.tabs, found.tab, index),
    activeId: tabId,
  }));
  return normalize({ ...moved, focusedPane: targetId });
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  switch (action.type) {
    case 'reset':
      return { ...createTabsState(action.rel), seq: state.seq + 1 };

    case 'replace':
      return normalize(action.state);

    case 'clearAnchor':
      return state.anchor ? { ...state, anchor: null } : state;

    case 'clearStartEditing': {
      const found = findTab(state, action.tabId);
      if (!found?.tab.startEditing && !found?.tab.focusTitle) return state;
      return replaceTab(state, action.tabId, ({ startEditing: _, focusTitle: __, ...tab }) => tab);
    }

    case 'open': {
      let seq = state.seq;
      let anchor = state.anchor;
      if (action.blockId || action.position) anchor = { rel: action.rel, blockId: action.blockId, position: action.position, seq: seq++ };
      const existing = findByRel(state, action.rel);
      // 已经开着（任一栏）：切过去，不重复开；后台开则连切都不切
      if (existing) {
        const base = { ...state, anchor, seq };
        const intent = action.editing || action.focusTitle ? replaceTab(base, existing.tab.id, tab => ({ ...tab, ...intentOf(action) })) : base;
        // 不是以预览方式打开（双击文件、地图、正文链接……）：这个标签就固定下来
        const next = existing.tab.preview && !action.preview
          ? replaceTab(intent, existing.tab.id, ({ preview: _, ...tab }) => tab)
          : intent;
        return action.background ? next : normalize(activate(next, existing.pane.id, existing.tab.id));
      }
      const opener = action.after ? findTab(state, action.after) : undefined;
      const paneId = opener ? opener.pane.id : state.panes.some(pane => pane.id === action.pane) ? action.pane! : state.focusedPane;
      const tab: PageTab = {
        id: `tab-${seq++}`,
        rel: action.rel,
        history: [action.rel],
        cursor: 0,
        readOnly: !!action.readOnly,
        pinned: false,
        ...(action.preview ? { preview: true as const } : {}),
        ...(opener ? { openerId: opener.tab.id } : {}),
        ...intentOf(action),
      };
      const opened = replacePane({ ...state, anchor, seq }, paneId, pane => {
        // 这一栏已有预览标签：新的顶替它的位置，这样单击翻文件不会越开越多
        const old = action.preview ? pane.tabs.findIndex(item => item.preview && !item.pinned && !item.main) : -1;
        let tabs: PageTab[];
        if (old !== -1) tabs = pane.tabs.map((item, i) => (i === old ? tab : item));
        else if (opener) {
          // 来源标签右边，跳过它之前已经开出来的那一串，连着点几个链接按先后排
          let at = insertIndex(pane.tabs, false, pane.tabs.findIndex(item => item.id === opener.tab.id) + 1);
          while (at < pane.tabs.length && pane.tabs[at].openerId === opener.tab.id) at++;
          tabs = insertTab(pane.tabs, tab, at);
        } else tabs = [...pane.tabs, tab];
        return {
          ...pane,
          tabs,
          activeId: action.background ? pane.activeId : tab.id,
        };
      });
      return normalize(action.background ? opened : { ...opened, focusedPane: paneId });
    }

    case 'keepTab': {
      const found = findTab(state, action.tabId);
      if (!found?.tab.preview) return state;
      return replaceTab(state, action.tabId, ({ preview: _, ...tab }) => tab);
    }

    case 'navigate': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      let seq = state.seq;
      let anchor = state.anchor;
      if (action.blockId || action.position) anchor = { rel: action.rel, blockId: action.blockId, position: action.position, seq: seq++ };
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
      // 已经是当前栏的当前标签：原样返回。按下即切（mousedown）每点一下都会派一次，
      // 换出新对象会让整片标签区白重绘一遍，按下与松开之间被重建的控件就收不到 click
      if (pane.activeId === action.tabId && state.focusedPane === action.pane) return state;
      return activate(state, action.pane, action.tabId);
    }

    case 'focusPane':
      // 同上：栏区每次按下都会派它（捕获阶段），已经聚焦就不换对象
      if (state.focusedPane === action.pane) return state;
      return state.panes.some(pane => pane.id === action.pane) ? { ...state, focusedPane: action.pane } : state;

    case 'close': {
      const found = findTab(state, action.tabId);
      if (!found) return state;
      return closeTabs(state, found.pane.id, [found.tab]);
    }

    case 'closeRel': {
      // 逐栏走同一套关标签：落点、空栏收掉都照 close；收掉的只会是被关空的那一栏，其余栏 id 还在
      let next = state;
      for (const pane of state.panes) {
        const victims = pane.tabs.filter(tab => !tab.main && tab.rel === action.rel);
        if (victims.length > 0) next = closeTabs(next, pane.id, victims);
      }
      return next;
    }

    case 'renameRel': {
      const { from, to } = action;
      if (from === to) return state;
      const touches = (tab: PageTab) => tab.rel === from || tab.history.includes(from);
      const moved = (tab: PageTab): PageTab => (touches(tab)
        ? { ...tab, rel: tab.rel === from ? to : tab.rel, history: tab.history.map(rel => (rel === from ? to : rel)) }
        : tab);
      const panesTouched = state.panes.some(pane => pane.tabs.some(touches));
      const closedTouched = state.closed.some(touches);
      const anchorTouched = state.anchor?.rel === from;
      if (!panesTouched && !closedTouched && !anchorTouched) return state;
      return {
        ...state,
        panes: panesTouched ? state.panes.map(pane => ({ ...pane, tabs: pane.tabs.map(moved) })) : state.panes,
        closed: closedTouched ? state.closed.map(moved) : state.closed,
        anchor: anchorTouched ? { ...state.anchor!, rel: to } : state.anchor,
      };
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
      const tab = { ...found.tab, pinned: !found.tab.pinned };
      // 钉住 = 挪到钉住区末尾，取消钉住 = 挪到未钉住区最前：两边往分界线那一格靠，夹一下就到位
      const rest = found.pane.tabs.filter(item => item.id !== action.tabId);
      const at = tab.pinned ? rest.length : 0;
      return replacePane(state, found.pane.id, pane => ({ ...pane, tabs: insertTab(rest, tab, at) }));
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
      const tab = pane?.tabs[action.from];
      if (!pane || !tab || tab.main) return state;
      // to 按「拿掉自己之后」的下标算，与拖动时算出来的插入位是同一套
      const rest = pane.tabs.filter(item => item.id !== tab.id);
      const tabs = insertTab(rest, tab, action.to);
      if (tabs.every((item, i) => item === pane.tabs[i])) return state;
      return replacePane(state, action.pane, item => ({ ...item, tabs }));
    }

    case 'moveToPane':
      return moveToPane(state, action.tabId, action.pane, action.index);

    case 'split': {
      const found = findTab(state, action.tabId);
      if (!found || found.tab.main) return state;
      // 已经分屏：投到某一侧 = 移到那一侧那栏（栏 id 不带方位，位置只看下标）
      if (state.panes.length > 1) {
        const target = action.side === 'left' ? state.panes[0] : state.panes[state.panes.length - 1];
        return moveToPane(state, action.tabId, target.id);
      }
      // 单栏：在指定那一侧新开一栏只放这个标签，原来那一栏（含 main）整体让到另一边
      if (found.pane.tabs.length < 2) return state;
      const fresh: Pane = { id: `pane-${state.seq}`, tabs: [found.tab], activeId: found.tab.id };
      const rest: Pane = {
        ...found.pane,
        tabs: found.pane.tabs.filter(tab => tab.id !== action.tabId),
        activeId: fallbackActive(found.pane, action.tabId),
      };
      return normalize({
        ...state,
        panes: action.side === 'left' ? [fresh, rest] : [rest, fresh],
        focusedPane: fresh.id,
        seq: state.seq + 1,
      });
    }

    case 'openBeside': {
      const from = state.panes.find(pane => pane.id === action.from) ?? state.panes[0];
      const other = state.panes.find(pane => pane.id !== from.id);
      const existing = findByRel(state, action.rel);
      if (existing?.tab.main) return state;
      if (other) {
        if (existing && existing.pane.id !== other.id) {
          const moved = normalize({ ...moveToPane(state, existing.tab.id, other.id), focusedPane: other.id });
          return action.position ? tabsReducer(moved, { type: 'open', rel: action.rel, pane: other.id, position: action.position }) : moved;
        }
        return tabsReducer(state, { type: 'open', rel: action.rel, pane: other.id, position: action.position });
      }
      let seq = state.seq;
      const tab: PageTab = existing?.tab ?? { id: `tab-${seq++}`, rel: action.rel, history: [action.rel], cursor: 0, readOnly: false, pinned: false };
      const anchor = action.position ? { rel: action.rel, position: action.position, seq: seq++ } : state.anchor;
      const rest: Pane = existing
        ? { ...from, tabs: from.tabs.filter(item => item.id !== tab.id), activeId: from.activeId === tab.id ? fallbackActive(from, tab.id) : from.activeId }
        : from;
      const fresh: Pane = { id: `pane-${seq++}`, tabs: [tab], activeId: tab.id };
      return normalize({ ...state, anchor, panes: [rest, fresh], focusedPane: fresh.id, seq });
    }

    case 'closePane': {
      const index = state.panes.findIndex(item => item.id === action.pane);
      if (index === -1 || state.panes.length < 2) return state;
      const pane = state.panes[index];
      const other = state.panes[index === 0 ? 1 : 0];
      const main = pane.tabs.find(tab => tab.main);
      if (!main) return closeTabs(state, action.pane, pane.tabs);
      // 关的是 main 那一栏：main 关不掉，它并进另一栏的首位，其余照常进最近关闭栈
      const closed = [...pane.tabs.filter(tab => !tab.main)].reverse().concat(state.closed).slice(0, CLOSED_LIMIT);
      return normalize({
        ...state,
        panes: [{ ...other, tabs: [main, ...other.tabs] }],
        focusedPane: other.id,
        closed,
      });
    }

    case 'reopenClosed': {
      const [tab, ...rest] = state.closed;
      if (!tab) return state;
      // rel 可能已经被别的标签占了：那就只当是切过去
      const existing = findByRel(state, tab.rel);
      if (existing) return normalize(activate({ ...state, closed: rest }, existing.pane.id, existing.tab.id));
      // 一次性意图不跟着复活：重开的标签按只读打开
      const { startEditing: _, focusTitle: __, ...shape } = tab;
      const revived: PageTab = { ...shape, id: `tab-${state.seq}` };
      const reopened = replacePane({ ...state, closed: rest, seq: state.seq + 1 }, state.focusedPane, pane => ({
        ...pane,
        tabs: insertTab(pane.tabs, revived),
        activeId: revived.id,
      }));
      return normalize(reopened);
    }
  }
}
