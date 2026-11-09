/**
 * topicTreeSelection — 主题文件树的多选规则（照 Finder）：普通单击只留这一行，Cmd 加选 / 取消，
 * Shift 从起点连成一段（之前 Cmd 点选的保留）。范围按树上现在看得见的顺序算。
 */

import type { TopicTreeNode } from './topicTreeModel';

export interface TreeSelection {
  rels: ReadonlySet<string>;
  /** Shift 扩选的底：最近一次普通单击 / Cmd 点选后的集合，Shift 选的那一段总是叠在它上面 */
  base: ReadonlySet<string>;
  anchor: string | null;
  /** Shift+方向键走到哪一行 */
  cursor: string | null;
  /** 用 Cmd / Shift / 键盘选出来的：这种才垫蓝底，普通单击的那一行只是「当前行」 */
  multi: boolean;
}

export const NO_SELECTION: TreeSelection = { rels: new Set(), base: new Set(), anchor: null, cursor: null, multi: false };

export function selectOne(rel: string): TreeSelection {
  const rels = new Set([rel]);
  return { rels, base: rels, anchor: rel, cursor: rel, multi: false };
}

export function toggleOne(state: TreeSelection, rel: string): TreeSelection {
  const rels = new Set(state.rels);
  if (!rels.delete(rel)) rels.add(rel);
  return { rels, base: rels, anchor: rel, cursor: rel, multi: true };
}

function withRange(state: TreeSelection, anchor: string, to: string, order: readonly string[]): TreeSelection {
  const end = order.indexOf(to);
  if (end === -1) return state;
  const start = order.indexOf(anchor);
  const from = start === -1 ? end : start;
  const rels = new Set(state.base);
  for (const rel of order.slice(Math.min(from, end), Math.max(from, end) + 1)) rels.add(rel);
  return { rels, base: state.base, anchor: start === -1 ? to : anchor, cursor: to, multi: true };
}

export function selectRange(state: TreeSelection, rel: string, order: readonly string[]): TreeSelection {
  return withRange(state, state.anchor ?? rel, rel, order);
}

/** Shift+↑↓：从上次走到的那一行往外扩一行 */
export function stepRange(state: TreeSelection, step: 1 | -1, order: readonly string[]): TreeSelection {
  const from = state.cursor ?? state.anchor;
  if (!from) return state;
  const at = order.indexOf(from);
  if (at === -1) return state;
  const next = order[Math.max(0, Math.min(order.length - 1, at + step))];
  return withRange(state, state.anchor ?? from, next, order);
}

export function selectAll(order: readonly string[]): TreeSelection {
  const rels = new Set(order);
  return { rels, base: rels, anchor: order[0] ?? null, cursor: order[order.length - 1] ?? null, multi: true };
}

/** 文件夹和它里面的东西同时选中：只算文件夹，里面的跟着走 */
export function topLevelNodes(nodes: readonly TopicTreeNode[]): TopicTreeNode[] {
  const folders = nodes.filter(node => node.kind === 'folder').map(node => `${node.rel}/`);
  return nodes.filter(node => !folders.some(prefix => node.rel.startsWith(prefix)));
}
