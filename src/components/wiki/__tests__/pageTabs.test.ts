/**
 * pageTabs.test.ts — 标签页状态机（浏览器式标签 · 最多两栏）
 *
 * 钉住方案里列的那几条不变量：同一 rel 全局只一个标签、主题标签关不掉也拖不走、
 * 标签内跳转截断 forward 段、关掉激活标签落到右邻居、分屏与收栏之后左栏首位仍是主题标签、
 * 最近关闭栈恢复得回来。UI 不参与——拖拽、右键、快捷键后面几批都只是往这里派同一组动作。
 */
import { describe, it, expect } from 'vitest';
import {
  activeTab, createTabsState, focusedTab, tabsReducer,
  type TabsAction, type TabsState,
} from '@/components/wiki/pageTabs';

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

/** 某栏标签的 rel，按顺序 */
function rels(state: TabsState, pane: 'left' | 'right' = 'left'): string[] {
  return state.panes.find(item => item.id === pane)?.tabs.map(tab => tab.rel) ?? [];
}

function idOf(state: TabsState, rel: string): string {
  return state.panes.flatMap(pane => pane.tabs).find(tab => tab.rel === rel)!.id;
}

describe('标签页状态机', () => {
  it('起手只有主题标签：钉住、不可关、在左栏首位', () => {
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

  it('navigate 在标签内换页并截断 forward 段；back / forward 沿历史走', () => {
    let state = start({ type: 'open', rel: A });
    const tabId = idOf(state, A);
    state = run(state, { type: 'navigate', tabId, rel: B }, { type: 'navigate', tabId, rel: C });
    expect(activeTab(state, 'left')).toMatchObject({ rel: C, history: [A, B, C], cursor: 2 });

    state = run(state, { type: 'back', tabId }, { type: 'back', tabId });
    expect(activeTab(state, 'left')).toMatchObject({ rel: A, cursor: 0 });
    // 到头了再按不动
    expect(tabsReducer(state, { type: 'back', tabId })).toBe(state);

    state = run(state, { type: 'forward', tabId });
    expect(activeTab(state, 'left')?.rel).toBe(B);
    // 在中间再跳一次：后面那截历史丢掉
    state = run(state, { type: 'navigate', tabId, rel: 'concepts/新的.md' });
    expect(activeTab(state, 'left')).toMatchObject({ history: [A, B, 'concepts/新的.md'], cursor: 2 });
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
    expect(tabsReducer(state, { type: 'close', tabId })).toBe(state);
    expect(tabsReducer(state, { type: 'togglePin', tabId })).toBe(state);
    expect(tabsReducer(state, { type: 'moveToPane', tabId, pane: 'right' })).toBe(state);
    expect(tabsReducer(state, { type: 'split', tabId, side: 'right' })).toBe(state);
    expect(tabsReducer(state, { type: 'reorder', pane: 'left', from: 0, to: 1 })).toBe(state);
  });

  it('关掉激活标签落到右邻居，右边没了才落回左边', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B }, { type: 'open', rel: C });
    state = run(state, { type: 'activate', pane: 'left', tabId: idOf(state, B) });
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

    const pinnedC = run(state, { type: 'togglePin', tabId: idOf(state, C) });
    expect(rels(run(pinnedC, { type: 'closeRight', tabId: idOf(state, A) }))).toEqual([MAIN, A, C]);
  });

  it('split 到右栏：右栏出现，主题标签仍在左栏首位；收栏回单栏', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'split', tabId: idOf(state, B), side: 'right' });
    expect(state.panes.map(pane => pane.id)).toEqual(['left', 'right']);
    expect(rels(state)).toEqual([MAIN, A]);
    expect(rels(state, 'right')).toEqual([B]);
    expect(state.focusedPane).toBe('right');

    // 右栏最后一个标签被拖回左栏：右栏自动消失
    const merged = run(state, { type: 'moveToPane', tabId: idOf(state, B), pane: 'left' });
    expect(merged.panes).toHaveLength(1);
    expect(rels(merged)).toEqual([MAIN, A, B]);
    expect(merged.focusedPane).toBe('left');
  });

  it('关右栏把它的标签一并关掉；关左栏把主题标签并进右栏后回到单栏', () => {
    let state = start({ type: 'open', rel: A }, { type: 'open', rel: B });
    state = run(state, { type: 'split', tabId: idOf(state, B), side: 'right' });

    const closedRight = run(state, { type: 'closePane', pane: 'right' });
    expect(closedRight.panes).toHaveLength(1);
    expect(rels(closedRight)).toEqual([MAIN, A]);
    expect(closedRight.closed.map(tab => tab.rel)).toEqual([B]);

    const closedLeft = run(state, { type: 'closePane', pane: 'left' });
    expect(closedLeft.panes).toHaveLength(1);
    expect(rels(closedLeft)).toEqual([MAIN, B]);
    expect(closedLeft.closed.map(tab => tab.rel)).toEqual([A]);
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
    expect(state.focusedPane).toBe('left');
    for (const pane of state.panes) {
      expect(pane.tabs.some(tab => tab.id === pane.activeId)).toBe(true);
    }
  });
});
