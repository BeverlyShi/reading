/**
 * originalTabs — 主题工作区「原文」标签（`book:<id>`）的挂载与焦点口径，纯函数。
 *
 * 原文标签里挂的是整只阅读器（EPUB 分页、PDF 渲染），不能像知识页那样开多少挂多少：
 * ① 各栏正在显示的原文标签必挂；
 * ② 另按「最近激活」保活隐藏的原文标签，总数上限 max(2, 正在显示的原文标签数)；
 * ③ 超出上限的隐藏原文标签不渲染阅读器（卸载时阅读器立即存进度），切回来重新挂载，从存下的进度续读。
 * 非原文标签不归这里管，照旧全部保活。
 */

import { bookIdOfTabRel } from './DocCard';
import { focusedTab, type Pane, type TabsState } from './pageTabs';

/** 隐藏的原文标签至少保活到这个总数 */
export const ORIGINAL_KEEP_ALIVE = 2;

type PaneTabs = Pick<Pane, 'id' | 'tabs' | 'activeId'>;

function isOriginal(rel: string): boolean {
  return bookIdOfTabRel(rel) !== null;
}

/** 各栏正在显示的原文标签 id；聚焦栏排在前面（它才是「最近激活」的那个） */
export function visibleOriginalTabIds(panes: PaneTabs[], focusedPane?: string): string[] {
  const ordered = [...panes].sort((a, b) => Number(b.id === focusedPane) - Number(a.id === focusedPane));
  const ids: string[] = [];
  for (const pane of ordered) {
    const tab = pane.tabs.find(item => item.id === pane.activeId);
    if (tab && isOriginal(tab.rel)) ids.push(tab.id);
  }
  return ids;
}

/** 把正在显示的原文标签提到最近激活序列最前；没有变化时原样返回同一个数组（setState 不白触发重渲染） */
export function touchRecentOriginals(recent: string[], visible: string[]): string[] {
  if (visible.length === 0) return recent;
  const next = [...visible, ...recent.filter(id => !visible.includes(id))];
  return next.length === recent.length && next.every((id, i) => id === recent[i]) ? recent : next;
}

/**
 * 应挂载阅读器的原文标签 id。
 * @param panes 各栏标签与当前激活
 * @param recent 原文标签按最近激活排序（新的在前），可以含已关掉的标签，这里按现存标签筛
 */
export function pickMountedOriginalTabs(panes: PaneTabs[], recent: string[]): Set<string> {
  const mounted = new Set(visibleOriginalTabIds(panes));
  const limit = Math.max(ORIGINAL_KEEP_ALIVE, mounted.size);
  const open = new Set(panes.flatMap(pane => pane.tabs.filter(tab => isOriginal(tab.rel)).map(tab => tab.id)));
  for (const id of recent) {
    if (mounted.size >= limit) break;
    if (open.has(id)) mounted.add(id);
  }
  return mounted;
}

/** 这个标签是不是屏幕上的当前焦点：聚焦栏的当前标签就是它 */
export function isFocusedTab(state: TabsState, tabId: string): boolean {
  return focusedTab(state)?.id === tabId;
}
