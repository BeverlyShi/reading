/**
 * pageTabs.test.ts — 标签页状态机（浏览器式标签 · 最多两栏）
 *
 * 钉住方案里列的那几条不变量：同一 rel 全局只一个标签、主题标签关不掉也拖不走、
 * 标签内跳转截断 forward 段、关掉激活标签落到右邻居、分屏与收栏之后主题标签仍是它那栏的第一个、
 * 钉住区与未钉住区不互相插队、最近关闭栈恢复得回来。
 * 栏 id 与位置无关（拖到左缘 = 在最左新开一栏，主题那栏整体让到右边），所以断言一律按 panes 下标。
 * UI 不参与——拖拽、右键、快捷键都只是往这里派同一组动作。
 */
import { describe, it, expect } from 'vitest';
import {
  activeTab, createTabsState, domIndexToTabIndex, findTab, focusedTab, mainPane, tabsReducer,
  type TabsAction, type TabsState,
} from '@/components/wiki/pageTabs';
import { hydrateTabs, serializeTabs } from '@/components/wiki/pageTabsStorage';

const MAIN = 'questions/久期是什么.md';
const A = 'concepts/折现率.md';
const B = 'concepts/久期.md';
const C = 'sources/某篇来源.md';

function run(state: TabsState, ...actions: TabsAction[]): TabsState {
  return actions.reduce(tabsReducer, state);
}

function start(...actions: TabsAction[]): TabsState {
  return run(createTabsState(MAIN), ...actions);
}

/** 第几栏（按位置）里标签的 rel，按顺序 */
function rels(state: TabsState, pane = 0): string[] {
  return state.panes[pane]?.tabs.map(tab => tab.rel) ?? [];
}

function idOf(state: TabsState, rel: string): string {
  return state.panes.flatMap(pane => pane.tabs).find(tab => tab.rel === rel)!.id;
}

/** 主题标签那一栏的 id：分屏后它未必是 panes[0] */
function mainId(state: TabsState): string {
  return mainPane(state).id;
}

describe('标签页状态机', () => {
  it('起手只有主题标签：钉住、不可关、在首位', () => {
    const state = createTabsState(MAIN);
    expect(state.panes).toHaveLength(1);
    expect(rels(state)).toEqual([MAIN]);
    expect(state.panes[0].tabs[0]).toMatchObject({ main: true, pinned: true, cursor: 0 });
    expect(focusedTab(state)?.rel).toBe(MAIN);
  });

  it('open 同一 rel 只开一个标签，再开就是切过去', () => {
    const state = start(
      { type: 'open', rel: A },
      { type: 'open', rel: B },
      { type: 'open', rel: A },
    );
    expect(rels(state)).toEqual([MAIN, A, B]);
    expect(focusedTab(state)?.rel).toBe(A);
  });

  it('open 主题页自己 = 切回主题标签，不重复开', () => {
    const state = start({ type: 'open', rel: A }, { type: 'open', rel: MAIN });
    expect(rels(state)).toEqual([MAIN, A]);
    expect(focusedTab(state)?.main).toBe(true);
  });

  it('background 开的标签排在后面但不抢焦点', () => {
    const state = start({ type: 'open', rel: A }, { type: 'open', rel: B, background: true });
    expect(rels(state)).toEqual([MAIN, A, B]);
    expect(focusedTab(state)?.rel).toBe(A);
  });

  it('正文链接（after）开的标签插在来源标签右边，原标签不动；连着开几个按先后排', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    const fromA = idOf(state, A);
    state = run(state, { type: 'open', rel: C, after: fromA });
    expect(rels(state)).toEqual([MAIN, A, C, B]);
    expect(focusedTab(state)?.rel).toBe(C);
    // 后台再开一个：排在 C 后面，不插到 C 前面
    state = run(state, { type: 'open', rel: 'concepts/丁.md', after: fromA, background: true });
    expect(rels(state)).toEqual([MAIN, A, C, 'concepts/丁.md', B]);
    expect(focusedTab(state)?.rel).toBe(C);
    // 已经开着：切过去，不重复开
    state = run(state, { type: 'open', rel: B, after: fromA });
    expect(rels(state)).toEqual([MAIN, A, C, 'concepts/丁.md', B]);
    expect(focusedTab(state)?.rel).toBe(B);
  });

  it('主题标签里点的链接排在钉住区之后，连着开几个按先后排', () => {
    let state = start({ type: 'open', rel: A });
    state = run(state, { type: 'togglePin', tabId: idOf(state, A) });
    const fromMain = idOf(state, MAIN);
    state = run(state, { type: 'open', rel: B, after: fromMain, background: true }, { type: 'open', rel: C, after: fromMain, background: true });
    expect(rels(state)).toEqual([MAIN, A, B, C]);
  });

  it('navigate 在标签内换页并截断 forward 段；back / forward 沿历史走', () => {
    let state = start({ type: 'open', rel: A });
    const tabId = idOf(state, A);
    const pane = mainId(state);
    state = run(state, { type: 'navigate', tabId, rel: B }, { type: 'navigate', tabId, rel: C });
    expect(activeTab(state, pane)).toMatchObject({ rel: C, history: [A, B, C], cursor: 2 });

    state = run(state, { type: 'back', tabId }, { type: 'back', tabId });
    expect(activeTab(state, pane)).toMatchObject({ rel: A, cursor: 0 });
    // 到头了再按不动
    expect(tabsReducer(state, { type: 'back', tabId })).toBe(state);

    state = run(state, { type: 'forward', tabId });
    expect(activeTab(state, pane)?.rel).toBe(B);
    // 在中间再跳一次：后面那截历史丢掉
    state = run(state, { type: 'navigate', tabId, rel: 'concepts/新的.md' });
    expect(activeTab(state, pane)).toMatchObject({ history: [A, B, 'concepts/新的.md'], cursor: 2 });
    // 标签仍是同一个，没多开
    expect(rels(state)).toEqual([MAIN, 'concepts/新的.md']);
  });

  it('navigate 撞上别的标签已开的页：切过去，不在本标签内再开一份', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'navigate', tabId: idOf(state, B), rel: A });
    expect(rels(state)).toEqual([MAIN, A, B]);
    expect(focusedTab(state)?.rel).toBe(A);
  });

  it('主题标签关不掉、拖不走、取消不了钉', () => {
    const state = start({ type: 'open', rel: A });
    const tabId = idOf(state, MAIN);
    const pane = mainId(state);
    expect(tabsReducer(state, { type: 'close', tabId })).toBe(state);
    expect(tabsReducer(state, { type: 'togglePin', tabId })).toBe(state);
    expect(tabsReducer(state, { type: 'moveToPane', tabId, pane })).toBe(state);
    expect(tabsReducer(state, { type: 'split', tabId, side: 'right' })).toBe(state);
    expect(tabsReducer(state, { type: 'reorder', pane, from: 0, to: 1 })).toBe(state);
  });

  it('关掉激活标签落到右邻居，右边没了才落回左边', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    state = run(state, { type: 'activate', pane: mainId(state), tabId: idOf(state, B) });
    state = run(state, { type: 'close', tabId: idOf(state, B) });
    expect(rels(state)).toEqual([MAIN, A, C]);
    expect(focusedTab(state)?.rel).toBe(C);
    state = run(state, { type: 'close', tabId: idOf(state, C) });
    expect(focusedTab(state)?.rel).toBe(A);
    state = run(state, { type: 'close', tabId: idOf(state, A) });
    expect(focusedTab(state)?.main).toBe(true);
  });

  it('关闭其他 / 关闭右侧都留下主题标签与钉住的标签', () => {
    const state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    const others = run(state, { type: 'closeOthers', tabId: idOf(state, B) });
    expect(rels(others)).toEqual([MAIN, B]);
    expect(focusedTab(others)?.rel).toBe(B);

    // C 钉住后排到未钉住区之前，「关闭右侧」也不碰它
    const pinnedC = run(state, { type: 'togglePin', tabId: idOf(state, C) });
    expect(rels(pinnedC)).toEqual([MAIN, C, A, B]);
    expect(rels(run(pinnedC, { type: 'closeRight', tabId: idOf(state, A) }))).toEqual([MAIN, C, A]);
  });

  it('钉住挪到钉住区末尾，取消钉住落到未钉住区最前', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    state = run(state, { type: 'togglePin', tabId: idOf(state, B) });
    expect(rels(state)).toEqual([MAIN, B, A, C]);
    // 再钉一个：排在已钉住的后面、未钉住的前面
    state = run(state, { type: 'togglePin', tabId: idOf(state, C) });
    expect(rels(state)).toEqual([MAIN, B, C, A]);
    state = run(state, { type: 'togglePin', tabId: idOf(state, B) });
    expect(rels(state)).toEqual([MAIN, C, B, A]);
    expect(state.panes[0].tabs.map(tab => tab.pinned)).toEqual([true, true, false, false]);
  });

  it('reorder 越不过钉住区与主题标签这两条界线', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    const pane = mainId(state);
    // 未钉住的往前拖到底，也只能停在主题标签后面
    state = run(state, { type: 'reorder', pane, from: 3, to: 0 });
    expect(rels(state)).toEqual([MAIN, C, A, B]);
    state = run(state, { type: 'togglePin', tabId: idOf(state, C) });
    // A 想插到钉住的 C 前面：夹回钉住区之后
    state = run(state, { type: 'reorder', pane, from: 2, to: 0 });
    expect(rels(state)).toEqual([MAIN, C, A, B]);
    // 原地没动就原样返回，别让 React 白重渲一次
    expect(tabsReducer(state, { type: 'reorder', pane, from: 2, to: 1 })).toBe(state);
  });

  it('split 到右侧：新栏在右边，主题标签仍是它那栏的第一个；标签移回来就收栏', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'split', tabId: idOf(state, B), side: 'right' });
    expect(state.panes).toHaveLength(2);
    expect(rels(state, 0)).toEqual([MAIN, A]);
    expect(rels(state, 1)).toEqual([B]);
    expect(state.focusedPane).toBe(state.panes[1].id);
    expect(mainId(state)).toBe(state.panes[0].id);

    // 右栏最后一个标签被拖回左栏：右栏自动消失
    const merged = run(state, { type: 'moveToPane', tabId: idOf(state, B), pane: state.panes[0].id });
    expect(merged.panes).toHaveLength(1);
    expect(rels(merged)).toEqual([MAIN, A, B]);
    expect(merged.focusedPane).toBe(merged.panes[0].id);
  });

  it('split 到左侧：新栏在最左，主题标签那栏整体让到右边，栏 id 不变', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    const home = mainId(state);
    state = run(state, { type: 'split', tabId: idOf(state, B), side: 'left' });
    expect(state.panes).toHaveLength(2);
    expect(rels(state, 0)).toEqual([B]);
    expect(rels(state, 1)).toEqual([MAIN, A]);
    // 主题那一栏是同一只栏（React key 不变，编辑器不重挂载）
    expect(state.panes[1].id).toBe(home);
    expect(state.focusedPane).toBe(state.panes[0].id);
  });

  it('已经分屏时 split 就是移到那一侧那栏', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'split', tabId: idOf(state, B), side: 'right' });
    state = run(state, { type: 'split', tabId: idOf(state, A), side: 'right' });
    expect(state.panes).toHaveLength(2);
    expect(rels(state, 0)).toEqual([MAIN]);
    expect(rels(state, 1)).toEqual([B, A]);
  });

  it('关掉没有主题标签的那栏 = 标签全进最近关闭栈；关掉主题那栏 = 主题标签并进另一栏首位', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'split', tabId: idOf(state, B), side: 'right' });

    const closedRight = run(state, { type: 'closePane', pane: state.panes[1].id });
    expect(closedRight.panes).toHaveLength(1);
    expect(rels(closedRight)).toEqual([MAIN, A]);
    expect(closedRight.closed.map(tab => tab.rel)).toEqual([B]);

    const closedMain = run(state, { type: 'closePane', pane: state.panes[0].id });
    expect(closedMain.panes).toHaveLength(1);
    expect(rels(closedMain)).toEqual([MAIN, B]);
    expect(closedMain.closed.map(tab => tab.rel)).toEqual([A]);
    expect(closedMain.focusedPane).toBe(closedMain.panes[0].id);
  });

  it('跨栏移动按下标插进去，钉住区照样不许插队', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    state = run(state, { type: 'split', tabId: idOf(state, C), side: 'right' });
    const home = state.panes[0].id;
    // 未钉住的 C 想插到主题标签前面：夹到它后面
    state = run(state, { type: 'moveToPane', tabId: idOf(state, C), pane: home, index: 0 });
    expect(state.panes).toHaveLength(1);
    expect(rels(state)).toEqual([MAIN, C, A, B]);
    expect(focusedTab(state)?.rel).toBe(C);
  });

  it('reopenClosed 从最近关闭栈里捞回来，捞回来的是新标签', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'close', tabId: idOf(state, A) }, { type: 'close', tabId: idOf(state, B) });
    expect(rels(state)).toEqual([MAIN]);
    state = run(state, { type: 'reopenClosed' });
    expect(rels(state)).toEqual([MAIN, B]);
    state = run(state, { type: 'reopenClosed' });
    expect(rels(state)).toEqual([MAIN, B, A]);
    expect(state.closed).toEqual([]);
    // 栈空了再按不动
    expect(tabsReducer(state, { type: 'reopenClosed' })).toBe(state);
  });

  it('定位锚点用完就清，同一段再点还能滚（seq 自增）', () => {
    let state = start({ type: 'open', rel: A, blockId: 'k3f9a2' });
    expect(state.anchor).toMatchObject({ rel: A, blockId: 'k3f9a2' });
    const seq = state.anchor!.seq;
    state = run(state, { type: 'clearAnchor' });
    expect(state.anchor).toBeNull();
    state = run(state, { type: 'open', rel: A, blockId: 'k3f9a2' });
    expect(state.anchor!.seq).toBeGreaterThan(seq);
  });

  it('reset 换主题页：标签全清，只剩新主题标签', () => {
    const state = run(start({ type: 'open', rel: A }), { type: 'reset', rel: B });
    expect(rels(state)).toEqual([B]);
    expect(state.panes).toHaveLength(1);
    expect(state.closed).toEqual([]);
  });

  it('每栏的 activeId 与 focusedPane 永远指得着东西', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    state = run(state, { type: 'split', tabId: idOf(state, C), side: 'right' });
    state = run(state, { type: 'close', tabId: idOf(state, C) });
    expect(state.panes).toHaveLength(1);
    expect(state.focusedPane).toBe(state.panes[0].id);
    for (const pane of state.panes) {
      expect(pane.tabs.some(tab => tab.id === pane.activeId)).toBe(true);
    }
  });
});

describe('打开即编辑（一次性意图）', () => {
  it('open 带 editing：新开的标签记 startEditing；切到已开的标签也记上；不带就不记', () => {
    const opened = start({ type: 'open', rel: A, editing: true }, { type: 'open', rel: B });
    const tabA = opened.panes[0].tabs.find(tab => tab.rel === A)!;
    const tabB = opened.panes[0].tabs.find(tab => tab.rel === B)!;
    expect(tabA.startEditing).toBe(true);
    expect(tabB).not.toHaveProperty('startEditing');

    const again = run(opened, { type: 'open', rel: B, editing: true });
    expect(focusedTab(again)?.rel).toBe(B);
    expect(focusedTab(again)?.startEditing).toBe(true);
    expect(rels(again)).toEqual([MAIN, A, B]);
  });

  it('clearStartEditing 擦掉意图；没有意图时原样返回', () => {
    const opened = start({ type: 'open', rel: A, editing: true });
    const cleared = run(opened, { type: 'clearStartEditing', tabId: idOf(opened, A) });
    expect(cleared.panes[0].tabs.find(tab => tab.rel === A)).not.toHaveProperty('startEditing');
    expect(tabsReducer(cleared, { type: 'clearStartEditing', tabId: idOf(cleared, A) })).toBe(cleared);
  });

  it('持久化与恢复都不带 startEditing；最近关闭栈重开也不带', () => {
    const opened = start({ type: 'open', rel: A, editing: true });
    const saved = serializeTabs(opened);
    expect(JSON.stringify(saved)).not.toContain('startEditing');
    const withIntent = { ...saved, panes: saved.panes.map(pane => ({ ...pane, tabs: pane.tabs.map(tab => ({ ...tab, startEditing: true })) })) };
    const back = hydrateTabs(withIntent, MAIN, () => true)!;
    expect(back.panes[0].tabs.some(tab => 'startEditing' in tab)).toBe(false);

    const reopened = run(opened, { type: 'close', tabId: idOf(opened, A) }, { type: 'reopenClosed' });
    expect(focusedTab(reopened)?.rel).toBe(A);
    expect(focusedTab(reopened)).not.toHaveProperty('startEditing');
  });
});

describe('按页关标签（closeRel）', () => {
  it('关掉所有栏里当前页是它的标签：落点照 close，被关空的栏收掉，其余标签不动', () => {
    const opened = start({ type: 'open', rel: A });
    const first = idOf(opened, A);
    // 第一个标签跳到 C 之后再开 A 是个新标签；分屏后第一个标签后退回 A——两栏里各有一个 A
    const reopened = run(opened, { type: 'navigate', tabId: first, rel: C }, { type: 'open', rel: A }, { type: 'open', rel: B });
    const second = idOf(reopened, A);
    const split = run(reopened, { type: 'split', tabId: second, side: 'right' });
    const s = run(split, { type: 'activate', pane: split.panes[0].id, tabId: first }, { type: 'back', tabId: first });
    expect(rels(s, 0)).toEqual([MAIN, A, B]);
    expect(rels(s, 1)).toEqual([A]);

    const next = tabsReducer(s, { type: 'closeRel', rel: A });
    expect(next.panes).toHaveLength(1);
    expect(rels(next, 0)).toEqual([MAIN, B]);
    expect(activeTab(next, next.panes[0].id)?.rel).toBe(B);
    expect(next.focusedPane).toBe(next.panes[0].id);
    expect(next.closed.map(tab => tab.rel)).toEqual([A, A]);
  });

  it('单栏里等同 close；没有匹配、宿主页、标签历史里的旧 rel 都原样返回', () => {
    const s = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    const onA = run(s, { type: 'activate', pane: s.panes[0].id, tabId: idOf(s, A) });
    const byRel = tabsReducer(onA, { type: 'closeRel', rel: A });
    expect(byRel).toEqual(tabsReducer(onA, { type: 'close', tabId: idOf(onA, A) }));
    expect(activeTab(byRel, byRel.panes[0].id)?.rel).toBe(B);

    expect(tabsReducer(onA, { type: 'closeRel', rel: 'concepts/不在.md' })).toBe(onA);
    expect(tabsReducer(onA, { type: 'closeRel', rel: MAIN })).toBe(onA);

    const tabB = idOf(byRel, B);
    const walked = run(byRel, { type: 'navigate', tabId: tabB, rel: A }, { type: 'back', tabId: tabB });
    const kept = tabsReducer(walked, { type: 'closeRel', rel: A });
    expect(kept).toBe(walked);
    expect(kept.panes[0].tabs.find(tab => tab.id === tabB)?.history).toEqual([B, A]);
  });
});

describe('聚焦标题意图（focusTitle）', () => {
  it('open 带 focusTitle：新开的标签记上；切到已开的标签也记上并激活；clearStartEditing 擦掉', () => {
    const opened = start({ type: 'open', rel: A, focusTitle: true }, { type: 'open', rel: B });
    const tabA = opened.panes[0].tabs.find(tab => tab.rel === A)!;
    expect(tabA.focusTitle).toBe(true);
    expect(tabA).not.toHaveProperty('startEditing');
    expect(opened.panes[0].tabs.find(tab => tab.rel === B)).not.toHaveProperty('focusTitle');

    const cleared = run(opened, { type: 'clearStartEditing', tabId: tabA.id });
    expect(cleared.panes[0].tabs.find(tab => tab.rel === A)).not.toHaveProperty('focusTitle');
    expect(tabsReducer(cleared, { type: 'clearStartEditing', tabId: tabA.id })).toBe(cleared);

    // 「⋯ → 重命名」：标签已经开着（没激活）也要生效
    const again = run(cleared, { type: 'open', rel: A, focusTitle: true });
    expect(focusedTab(again)?.rel).toBe(A);
    expect(focusedTab(again)?.focusTitle).toBe(true);
  });

  it('持久化不带 focusTitle；最近关闭栈重开也不带', () => {
    const opened = start({ type: 'open', rel: A, focusTitle: true });
    expect(JSON.stringify(serializeTabs(opened))).not.toContain('focusTitle');
    const reopened = run(opened, { type: 'close', tabId: idOf(opened, A) }, { type: 'reopenClosed' });
    expect(reopened.panes[0].tabs.find(tab => tab.rel === A)).not.toHaveProperty('focusTitle');
  });
});

describe('按页换 rel（renameRel）', () => {
  it('多栏里标签的当前页与历史都换成新 rel，最近关闭栈与定位锚点跟着换', () => {
    const X = '输出/新名.md';
    // 第一个标签从 A 跳到 C（历史 [A, C]）；再开 A 是个新标签，分到右栏
    const opened = start({ type: 'open', rel: A });
    const first = idOf(opened, A);
    const s1 = run(opened, { type: 'navigate', tabId: first, rel: C }, { type: 'open', rel: A, blockId: 'blk' }, { type: 'open', rel: B });
    const second = idOf(s1, A);
    const s2 = run(s1, { type: 'split', tabId: second, side: 'right' });
    const s = run(s2, { type: 'close', tabId: idOf(s2, B) });
    s.closed = [{ ...s.closed[0], rel: A, history: [B, A], cursor: 1 }];
    expect(s.panes).toHaveLength(2);

    const next = tabsReducer(s, { type: 'renameRel', from: A, to: X });
    const tab1 = findTab(next, first)!.tab;
    expect(tab1.rel).toBe(C);
    expect(tab1.history).toEqual([X, C]);
    const tab2 = findTab(next, second)!.tab;
    expect(tab2.rel).toBe(X);
    expect(tab2.history).toEqual([X]);
    expect(next.closed[0]).toMatchObject({ rel: X, history: [B, X] });
    expect(next.anchor?.rel).toBe(X);
    expect(next.panes.map(pane => pane.id)).toEqual(s.panes.map(pane => pane.id));
    expect(next.panes.map(pane => pane.activeId)).toEqual(s.panes.map(pane => pane.activeId));

    // 回退到旧位置走的是新 rel
    const walked = run(next, { type: 'back', tabId: first });
    expect(findTab(walked, first)!.tab.rel).toBe(X);
  });

  it('没有标签用到旧 rel、新旧相同：原样返回', () => {
    const s = start({ type: 'open', rel: A });
    expect(tabsReducer(s, { type: 'renameRel', from: 'concepts/不在.md', to: 'concepts/别的.md' })).toBe(s);
    expect(tabsReducer(s, { type: 'renameRel', from: A, to: A })).toBe(s);
  });
});

describe('closeRel 不碰宿主页标签', () => {
  it('误传主题 rel：宿主页标签不关、不进最近关闭栈；恢复数据里同 rel 的普通标签照关', () => {
    const s = start({ type: 'open', rel: A });
    const state: TabsState = {
      ...s,
      panes: [{ ...s.panes[0], tabs: [...s.panes[0].tabs, { id: 'tab-dup', rel: MAIN, history: [MAIN], cursor: 0, readOnly: false, pinned: false }] }],
    };
    const next = tabsReducer(state, { type: 'closeRel', rel: MAIN });
    expect(rels(next, 0)).toEqual([MAIN, A]);
    expect(next.panes[0].tabs[0].main).toBe(true);
    expect(next.closed.map(tab => tab.id)).toEqual(['tab-dup']);
  });
});

describe('藏起 main 时的拖拽落点换算（domIndexToTabIndex）', () => {
  it('主题页藏了 main：DOM 里数出来的下标补回一格，reorder 落点才不偏', () => {
    const state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    const pane = state.panes[0];
    // 把 A 拖过 B：DOM 里（不含 main）数出来是 1，状态机认的是 2
    const to = domIndexToTabIndex(pane, 1, true);
    expect(to).toBe(2);
    expect(rels(run(state, { type: 'reorder', pane: pane.id, from: 1, to }))).toEqual([MAIN, B, A, C]);
    // 同一次拖动不补格就少挪一位：A 还停在原位
    expect(rels(run(state, { type: 'reorder', pane: pane.id, from: 1, to: 1 }))).toEqual([MAIN, A, B, C]);
  });

  it('没藏 main（阅读器）与 main 不在这一栏（分屏右栏）：下标原样', () => {
    const state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    expect(domIndexToTabIndex(state.panes[0], 1, false)).toBe(1);
    const split = run(state, { type: 'split', tabId: idOf(state, B), side: 'right' });
    const right = split.panes[1];
    expect(right.tabs.some(tab => tab.main)).toBe(false);
    expect(domIndexToTabIndex(right, 1, true)).toBe(1);
  });
});

describe('openBeside（引用选取态：来源开在另一栏）', () => {
  it('单栏：在右边新分一栏只放来源，焦点给它；原来那一栏（含正在写的那篇）原样留在左边', () => {
    const before = start({ type: 'open', rel: A });
    const state = run(before, { type: 'openBeside', rel: B, from: before.panes[0].id });
    expect(state.panes).toHaveLength(2);
    expect(rels(state, 0)).toEqual([MAIN, A]);
    expect(activeTab(state, state.panes[0].id)?.rel).toBe(A);
    expect(rels(state, 1)).toEqual([B]);
    expect(state.focusedPane).toBe(state.panes[1].id);
  });

  it('单栏且来源已经开在这一栏：把它挪到新分出的右栏，不重复开', () => {
    const before = start({ type: 'open', rel: B }, { type: 'open', rel: A });
    const state = run(before, { type: 'openBeside', rel: B, from: before.panes[0].id });
    expect(rels(state, 0)).toEqual([MAIN, A]);
    expect(rels(state, 1)).toEqual([B]);
  });

  it('已分屏：开在另一栏；来源在发起那一栏就挪过去', () => {
    const split = start({ type: 'open', rel: A }, { type: 'open', rel: C });
    const twoPanes = run(split, { type: 'split', tabId: idOf(split, C), side: 'right' });
    const left = twoPanes.panes[0].id;
    const opened = run(twoPanes, { type: 'openBeside', rel: B, from: left });
    expect(rels(opened, 1)).toEqual([C, B]);
    expect(activeTab(opened, opened.panes[1].id)?.rel).toBe(B);

    const withB = run(twoPanes, { type: 'open', rel: B, pane: left });
    const moved = run(withB, { type: 'openBeside', rel: B, from: left });
    expect(rels(moved, 0)).not.toContain(B);
    expect(rels(moved, 1)).toContain(B);
  });
});

describe('无变化的激活 / 聚焦不换对象', () => {
  it('已是当前栏的当前标签再 activate、已聚焦的栏再 focusPane：原样返回同一个 state（按下即切每次都会派，换对象会白重绘整片标签区）', () => {
    const state = start({ type: 'open', rel: A });
    const pane = state.panes[0];
    expect(tabsReducer(state, { type: 'activate', pane: pane.id, tabId: pane.activeId })).toBe(state);
    expect(tabsReducer(state, { type: 'focusPane', pane: state.focusedPane })).toBe(state);
    // 真的换了标签照常出新对象
    const main = pane.tabs[0];
    expect(tabsReducer(state, { type: 'activate', pane: pane.id, tabId: main.id })).not.toBe(state);
  });
});

describe('预览标签', () => {
  const open = (state: ReturnType<typeof createTabsState>, rel: string, preview = true) => tabsReducer(state, { type: 'open', rel, preview });
  const rels = (state: ReturnType<typeof createTabsState>) => state.panes[0].tabs.map(tab => tab.rel);

  it('连续单击只留一个预览标签，位置不变', () => {
    let state = createTabsState('主题.md');
    state = open(state, 'keep.md', false);
    state = open(state, 'a.md');
    state = open(state, 'b.md');
    state = open(state, 'c.md');
    expect(rels(state)).toEqual(['主题.md', 'keep.md', 'c.md']);
    expect(state.panes[0].tabs[2].id).toBe(state.panes[0].activeId);
  });

  it('双击文件把预览标签固定下来，下一次单击另开一个', () => {
    let state = open(createTabsState('主题.md'), 'a.md');
    state = open(state, 'a.md', false);
    expect(state.panes[0].tabs[1].preview).toBeUndefined();
    state = open(state, 'b.md');
    expect(rels(state)).toEqual(['主题.md', 'a.md', 'b.md']);
  });

  it('双击标签也能固定；再次单击已开的预览文件不改变它', () => {
    let state = open(createTabsState('主题.md'), 'a.md');
    state = open(state, 'a.md');
    expect(state.panes[0].tabs[1].preview).toBe(true);
    state = tabsReducer(state, { type: 'keepTab', tabId: state.panes[0].tabs[1].id });
    state = open(state, 'b.md');
    expect(rels(state)).toEqual(['主题.md', 'a.md', 'b.md']);
  });
});
