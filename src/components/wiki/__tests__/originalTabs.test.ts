import { describe, expect, it, vi } from 'vitest';
// bookStore 连着解析器与 pdfjs（jsdom 里没有 DOMMatrix）；这里用不到书，桩成空
vi.mock('@/stores/bookStore', () => ({ useBookStore: () => undefined }));

import {
  isFocusedTab, pickMountedOriginalTabs, touchRecentOriginals, visibleOriginalTabIds,
} from '../originalTabs';
import { createTabsState, tabsReducer, type Pane, type PageTab, type TabsState } from '../pageTabs';

function tab(id: string, rel: string): PageTab {
  return { id, rel, history: [rel], cursor: 0, readOnly: false, pinned: false };
}

const main: PageTab = { ...tab('main', 'questions/主题.md'), pinned: true, main: true };

function pane(id: string, tabs: PageTab[], activeId: string): Pane {
  return { id, tabs, activeId };
}

describe('visibleOriginalTabIds', () => {
  it('只取各栏当前激活且是原文的标签，聚焦栏在前', () => {
    const panes = [
      pane('pane-0', [main, tab('a', 'book:a')], 'a'),
      pane('pane-1', [tab('note', 'concepts/x.md'), tab('b', 'book:b')], 'b'),
    ];
    expect(visibleOriginalTabIds(panes, 'pane-0')).toEqual(['a', 'b']);
    expect(visibleOriginalTabIds(panes, 'pane-1')).toEqual(['b', 'a']);
    expect(visibleOriginalTabIds([pane('pane-0', [main, tab('a', 'book:a')], 'main')])).toEqual([]);
  });
});

describe('touchRecentOriginals', () => {
  it('正在显示的提到最前，其余保持原顺序', () => {
    expect(touchRecentOriginals(['a', 'b', 'c'], ['c'])).toEqual(['c', 'a', 'b']);
    expect(touchRecentOriginals([], ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('没有变化时原样返回同一个数组', () => {
    const recent = ['a', 'b'];
    expect(touchRecentOriginals(recent, ['a'])).toBe(recent);
    expect(touchRecentOriginals(recent, [])).toBe(recent);
  });
});

describe('pickMountedOriginalTabs', () => {
  const books = ['a', 'b', 'c', 'd'].map(id => tab(id, `book:${id}`));

  it('显示中的原文标签必挂，哪怕它不在最近激活序列里', () => {
    const panes = [pane('pane-0', [main, ...books], 'd')];
    expect(pickMountedOriginalTabs(panes, [])).toEqual(new Set(['d']));
  });

  it('另按最近激活保活隐藏的原文标签，总数不超过 2', () => {
    const panes = [pane('pane-0', [main, ...books], 'd')];
    expect(pickMountedOriginalTabs(panes, ['c', 'b', 'a'])).toEqual(new Set(['d', 'c']));
  });

  it('停在非原文标签上：按最近激活保活两个，其余卸载', () => {
    const panes = [pane('pane-0', [main, ...books], 'main')];
    expect(pickMountedOriginalTabs(panes, ['b', 'd', 'a', 'c'])).toEqual(new Set(['b', 'd']));
  });

  it('已关掉的标签留在最近激活序列里也不算数', () => {
    const panes = [pane('pane-0', [main, books[0], books[1]], 'main')];
    expect(pickMountedOriginalTabs(panes, ['gone', 'b', 'a'])).toEqual(new Set(['b', 'a']));
  });

  it('非原文标签不归这里管，不占名额', () => {
    const panes = [pane('pane-0', [main, tab('note', 'concepts/x.md'), ...books], 'note')];
    expect(pickMountedOriginalTabs(panes, ['note', 'a', 'b', 'c'])).toEqual(new Set(['a', 'b']));
  });

  it('分屏两栏各显示一个原文：两个都挂，上限就是 2，不再额外保活', () => {
    const panes = [
      pane('pane-0', [main, books[0], books[2]], 'a'),
      pane('pane-1', [books[1], books[3]], 'b'),
    ];
    expect(pickMountedOriginalTabs(panes, ['c', 'd', 'a', 'b'])).toEqual(new Set(['a', 'b']));
  });

  it('分屏只有一栏显示原文：另保活一个最近的', () => {
    const panes = [
      pane('pane-0', [main, books[0]], 'main'),
      pane('pane-1', [books[1], books[2]], 'b'),
    ];
    expect(pickMountedOriginalTabs(panes, ['c', 'a'])).toEqual(new Set(['b', 'c']));
  });
});

describe('isFocusedTab', () => {
  function withOriginalSplit(): TabsState {
    let state = createTabsState('questions/主题.md');
    state = tabsReducer(state, { type: 'open', rel: 'book:a' });
    const original = state.panes[0].tabs.find(item => item.rel === 'book:a')!;
    return tabsReducer(state, { type: 'split', tabId: original.id, side: 'right' });
  }

  it('聚焦栏的当前标签就是它才算', () => {
    let state = createTabsState('questions/主题.md');
    state = tabsReducer(state, { type: 'open', rel: 'book:a' });
    const original = state.panes[0].tabs.find(item => item.rel === 'book:a')!;
    expect(isFocusedTab(state, original.id)).toBe(true);

    const mainTab = state.panes[0].tabs[0];
    state = tabsReducer(state, { type: 'activate', pane: state.panes[0].id, tabId: mainTab.id });
    expect(isFocusedTab(state, original.id)).toBe(false);
  });

  it('分屏：原文仍是自己那栏的当前标签，但焦点在另一栏时不算；点回那一栏立即算', () => {
    let state = withOriginalSplit();
    const originalPane = state.panes.find(item => item.tabs.some(t => t.rel === 'book:a'))!;
    const otherPane = state.panes.find(item => item.id !== originalPane.id)!;
    const original = originalPane.tabs.find(t => t.rel === 'book:a')!;

    state = tabsReducer(state, { type: 'focusPane', pane: otherPane.id });
    expect(isFocusedTab(state, original.id)).toBe(false);
    state = tabsReducer(state, { type: 'focusPane', pane: originalPane.id });
    expect(isFocusedTab(state, original.id)).toBe(true);
  });
});
