import { describe, it, expect, beforeEach } from 'vitest';

import { createTabsState, tabsReducer, type TabsState } from '../pageTabs';
import { hydrateTabs, loadTabs, saveTabs, serializeTabs, topicTabsStorageKey } from '../pageTabsStorage';

const MAIN = 'questions/久期是什么.md';
const A = 'concepts/某个概念.md';
const B = 'entities/某个人.md';
const C = '输出/文章.md';

const all = () => true;
const only = (...rels: string[]) => (rel: string) => rels.includes(rel);

/** 主题页 + 三个标签，最后一个钉住并分屏到第二栏 */
function sample(): TabsState {
  let state = createTabsState(MAIN);
  state = tabsReducer(state, { type: 'open', rel: A });
  state = tabsReducer(state, { type: 'open', rel: B });
  state = tabsReducer(state, { type: 'open', rel: C, readOnly: true });
  return state;
}

/** 各栏标签的 rel，按栏与标签顺序 */
function rels(state: TabsState): string[][] {
  return state.panes.map(pane => pane.tabs.map(tab => tab.rel));
}

describe('pageTabsStorage', () => {
  beforeEach(() => localStorage.clear());

  it('往返：标签、顺序、历史、激活与聚焦栏都回得来', () => {
    let state = sample();
    // 在 A 那个标签里翻两页再退一步：历史与 cursor 都要存回来
    const tab = state.panes[0].tabs.find(item => item.rel === A)!;
    state = tabsReducer(state, { type: 'close', tabId: state.panes[0].tabs.find(item => item.rel === C)!.id });
    state = tabsReducer(state, { type: 'navigate', tabId: tab.id, rel: C });
    state = tabsReducer(state, { type: 'back', tabId: tab.id });
    state = tabsReducer(state, { type: 'togglePin', tabId: tab.id });
    state = tabsReducer(state, { type: 'split', tabId: state.panes[0].tabs.find(item => item.rel === B)!.id, side: 'right' });

    const back = hydrateTabs(serializeTabs(state), MAIN, all)!;
    expect(rels(back)).toEqual(rels(state));
    const revived = back.panes[0].tabs.find(item => item.rel === A)!;
    expect(revived.history).toEqual([A, C]);
    expect(revived.cursor).toBe(0);
    expect(revived.pinned).toBe(true);
    expect(back.panes[0].tabs[0].main).toBe(true);
    // 分屏那一下把焦点给了新栏：恢复回来还在新栏上
    expect(back.focusedPane).toBe(back.panes[1].id);
    expect(back.panes[1].activeId).toBe(back.panes[1].tabs[0].id);
    // 一次性的东西不写盘
    expect(back.closed).toEqual([]);
    expect(back.anchor).toBeNull();
  });

  it('只读标签的只读位存得住', () => {
    const state = tabsReducer(createTabsState(MAIN), { type: 'open', rel: A, readOnly: true });
    const back = hydrateTabs(serializeTabs(state), MAIN, all)!;
    expect(back.panes[0].tabs[1].readOnly).toBe(true);
  });

  it('页面已经没了：整条标签丢掉，历史里的也剔掉并修 cursor', () => {
    let state = createTabsState(MAIN);
    state = tabsReducer(state, { type: 'open', rel: A });
    state = tabsReducer(state, { type: 'open', rel: B });
    const tab = state.panes[0].tabs.find(item => item.rel === A)!;
    state = tabsReducer(state, { type: 'navigate', tabId: tab.id, rel: C });

    // B 与 A 都删了：B 那条整条丢掉，C 那条的历史里 A 被剔掉
    const back = hydrateTabs(serializeTabs(state), MAIN, only(MAIN, C))!;
    expect(rels(back)).toEqual([[MAIN, C]]);
    const revived = back.panes[0].tabs[1];
    expect(revived.history).toEqual([C]);
    expect(revived.cursor).toBe(0);
  });

  it('主题标签的 rel 以当前打开的这一页为准，不从盘上取', () => {
    const saved = serializeTabs(sample());
    saved.panes[0].tabs[0].rel = 'questions/旧的名字.md';
    const back = hydrateTabs(saved, MAIN, only(A, B, C))!;
    expect(back.panes[0].tabs[0].rel).toBe(MAIN);
    expect(back.panes[0].tabs[0].main).toBe(true);
  });

  it('被删的标签落在激活位上：激活落到本栏还活着的标签', () => {
    const state = sample();
    const back = hydrateTabs(serializeTabs(state), MAIN, only(MAIN, A))!;
    expect(rels(back)).toEqual([[MAIN, A]]);
    expect(back.panes[0].activeId).toBe(back.panes[0].tabs[1].id);
  });

  it('盘上是坏数据：直接当没存过', () => {
    expect(hydrateTabs(null, MAIN, all)).toBeNull();
    expect(hydrateTabs({}, MAIN, all)).toBeNull();
    expect(hydrateTabs({ panes: [{ tabs: [{ rel: 42 }] }] }, MAIN, all)).toBeNull();
    localStorage.setItem(topicTabsStorageKey(MAIN), '{ 不是 JSON');
    expect(loadTabs(topicTabsStorageKey(MAIN), MAIN, all)).toBeNull();
  });

  it('盘上没有 main：补一个回首栏首位', () => {
    const back = hydrateTabs({ panes: [{ tabs: [{ rel: A, history: [A], cursor: 0 }], active: 0 }], focusedPane: 0 }, MAIN, all)!;
    expect(rels(back)).toEqual([[MAIN, A]]);
    expect(back.panes[0].tabs[0].main).toBe(true);
  });

  it('写盘读盘按键分家，没存过就给 null', () => {
    const state = sample();
    saveTabs(topicTabsStorageKey(MAIN), state);
    expect(localStorage.getItem(topicTabsStorageKey(MAIN))).toContain(A);
    expect(rels(loadTabs(topicTabsStorageKey(MAIN), MAIN, all)!)).toEqual(rels(state));
    expect(loadTabs(topicTabsStorageKey('questions/别的主题.md'), MAIN, all)).toBeNull();
  });

  it('主题工作台的键仍是 `pageTabs:<rel>`：换了键会让已存的布局全部失效', () => {
    expect(topicTabsStorageKey(MAIN)).toBe(`pageTabs:${MAIN}`);
    saveTabs(topicTabsStorageKey(MAIN), sample());
    expect(localStorage.getItem(`pageTabs:${MAIN}`)).not.toBeNull();
  });

  it('两个键各存一套，互不干扰', () => {
    const topic = sample();
    let other = createTabsState(MAIN);
    other = tabsReducer(other, { type: 'open', rel: B });
    saveTabs(topicTabsStorageKey(MAIN), topic);
    saveTabs('readerTabs:book-1', other);
    expect(rels(loadTabs(topicTabsStorageKey(MAIN), MAIN, all)!)).toEqual(rels(topic));
    expect(rels(loadTabs('readerTabs:book-1', MAIN, all)!)).toEqual(rels(other));
  });
});
