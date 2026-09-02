/**
 * cluePanelGraph — 输出页线索面板的图数据与布局（输出 tab · 批 3）
 *
 * 面板要回答的是「与我已经引用的东西相关、但我还没引用的页面有哪些」，所以图不是一跳邻域，
 * 而是一棵能生长的树：焦点（某个已引用页）在最左，它的邻居排第二列，点开某个候选再往右长一列。
 *
 * 布局在这里算死，UI 只按坐标绝对定位——列式排版不做力导向、不量 DOM，测试因此能直接断言坐标。
 * 邻居本身仍走 localGraph：关系类型、强弱口径与右侧关系图同一套，不另立标准。
 */

import { buildLocalGraph, KIND_RANK, type RelationKind } from './localGraph';
import type { WikiIndex, WikiPage } from './wikiIndex';

/** 面板的可变状态：焦点是哪一页、点开生长了哪几个候选（有序，先点的先长） */
export interface ClueState {
  focus: string | null;
  grown: string[];
}

export interface ClueNode {
  page: WikiPage;
  /** 本篇输出已经引用过它 */
  cited: boolean;
  /** 它的邻居已经长出来了（焦点自己也算） */
  expanded: boolean;
  focused: boolean;
  /** 距焦点几跳：0 = 焦点 */
  level: number;
  x: number;
  y: number;
}

export interface ClueEdge {
  from: string;
  to: string;
  kind: RelationKind;
  /** 这条边在「焦点 → … → 某个生长节点」的路径上：底下垫一层主色光晕 */
  onPath: boolean;
}

export interface ClueGraph {
  nodes: ClueNode[];
  edges: ClueEdge[];
  /** 图区需要的高度（含上下留白），面板据此设高、超出就纵向滚 */
  height: number;
}

/** 列间距与节点盒子：UI 画节点、算连线都从这里取，别各写各的 */
export const COL = 124;
export const NODE_W = 104;
export const NODE_H = 26;
export const ROW = 34;
/** 图区四周留白 */
export const PAD = 8;

/** 一个节点最多长出几个邻居——再多就成毛球，剩下的去下面的列表里看 */
export const CLUE_PER_NODE = 10;

/** 本篇输出已经引用的页面：正文链接解析后的目标，去重、去自身、只留库里还在的 */
export function citedRels(index: WikiIndex, outputRel: string): string[] {
  const page = index.byRel.get(outputRel);
  if (!page) return [];
  const out: string[] = [];
  for (const rel of page.outLinks) {
    if (rel === outputRel || out.includes(rel) || !index.byRel.has(rel)) continue;
    out.push(rel);
  }
  return out;
}

export interface ClueNeighbor {
  page: WikiPage;
  kind: RelationKind;
}

function compare(a: ClueNeighbor, b: ClueNeighbor): number {
  const ra = KIND_RANK[a.kind];
  const rb = KIND_RANK[b.kind];
  return ra !== rb ? ra - rb : a.page.title.localeCompare(b.page.title, 'zh');
}

/**
 * 一页的全部邻居（不分方向、被截掉的那部分也算），按关系强弱再按标题排，取前 perNode 个。
 * 同一页两侧都占的只留更强的那种关系。
 *
 * exclude 是正在写的这篇输出：它引用了谁，谁的邻居里就有它，但线索面板不该把自己当线索。
 * 先剔再截断，免得白占一个名额。
 */
export function neighborsOf(
  index: WikiIndex,
  rel: string,
  perNode = CLUE_PER_NODE,
  exclude?: string,
): ClueNeighbor[] {
  const graph = buildLocalGraph(index, rel);
  const picked = new Map<string, ClueNeighbor>();
  for (const n of [...graph.incoming, ...graph.outgoing, ...graph.hiddenIn, ...graph.hiddenOut]) {
    if (n.page.rel === exclude) continue;
    const prev = picked.get(n.page.rel);
    if (!prev || KIND_RANK[n.kind] < KIND_RANK[prev.kind]) picked.set(n.page.rel, n);
  }
  return [...picked.values()].sort(compare).slice(0, perNode);
}

/** 布局中间态：坐标算完才成 ClueNode */
interface Placed {
  page: WikiPage;
  level: number;
  y: number;
  parent: string | null;
  kind: RelationKind | null;
}

/**
 * 焦点 + 生长集合 → 一张列式的树。
 *
 * 列内自上而下排、每个孩子群以父节点的 y 为中心铺开，撞上前一个就整体往下推，
 * 所以同一列相邻两点的 y 至少差 ROW。焦点那一列只有它自己，居中对齐第二列。
 * 已引用但没长在树上的页面不进 nodes——它们在面板顶部那排小点里。
 * exclude（正在写的这篇输出）不作为任何人的邻居出现。
 */
export function buildClueGraph(
  index: WikiIndex,
  cited: string[],
  state: ClueState,
  size: { w: number },
  exclude: string,
): ClueGraph {
  const citedSet = new Set(cited);
  const focusRel = state.focus && index.byRel.has(state.focus) ? state.focus : (cited[0] ?? null);
  const focusPage = focusRel ? index.byRel.get(focusRel) : undefined;
  if (!focusPage) return { nodes: [], edges: [], height: NODE_H + PAD * 2 };

  const grown = new Set(state.grown);
  const placed = new Map<string, Placed>();
  placed.set(focusPage.rel, { page: focusPage, level: 0, y: 0, parent: null, kind: null });

  // 逐列生长：只有焦点与被点开的候选才往下长一列
  let frontier: Placed[] = [placed.get(focusPage.rel)!];
  let level = 0;
  while (frontier.length > 0) {
    const next: Placed[] = [];
    // 列内游标：孩子群以父节点 y 为中心，撞上就整体往下推
    let cursor = -Infinity;
    for (const parent of frontier) {
      if (level > 0 && !grown.has(parent.page.rel)) continue;
      const children = neighborsOf(index, parent.page.rel, CLUE_PER_NODE, exclude)
        .filter(n => !placed.has(n.page.rel));
      if (children.length === 0) continue;
      let y = parent.y - ((children.length - 1) * ROW) / 2;
      if (y < cursor + ROW) y = cursor + ROW;
      for (const child of children) {
        const node: Placed = {
          page: child.page,
          level: level + 1,
          y,
          parent: parent.page.rel,
          kind: child.kind,
        };
        placed.set(child.page.rel, node);
        next.push(node);
        cursor = y;
        y += ROW;
      }
    }
    // 焦点那一列排完才知道第二列铺了多高，回头把焦点对到它的中间
    if (level === 0 && next.length > 0) {
      const focus = placed.get(focusPage.rel)!;
      focus.y = (next[0].y + next[next.length - 1].y) / 2;
    }
    frontier = next;
    level += 1;
  }

  const maxLevel = Math.max(...[...placed.values()].map(p => p.level));
  const minY = Math.min(...[...placed.values()].map(p => p.y));
  // 用不满就整体居中，图不至于贴着左边挂着
  const slack = Math.max(0, size.w - (maxLevel * COL + NODE_W)) / 2;
  const xOf = (lv: number) => PAD + slack + lv * COL;

  const nodes: ClueNode[] = [...placed.values()].map(p => ({
    page: p.page,
    cited: citedSet.has(p.page.rel),
    expanded: p.level === 0 || grown.has(p.page.rel),
    focused: p.page.rel === focusPage.rel,
    level: p.level,
    x: xOf(p.level),
    y: p.y - minY + PAD,
  }));

  // 「焦点 → … → 某个生长节点」路径上的边：从每个长开的节点往上回溯一遍
  const onPath = new Set<string>();
  for (const rel of grown) {
    let cur = placed.get(rel);
    while (cur?.parent) {
      onPath.add(`${cur.parent}->${cur.page.rel}`);
      cur = placed.get(cur.parent);
    }
  }

  const edges: ClueEdge[] = [];
  for (const p of placed.values()) {
    if (!p.parent || !p.kind) continue;
    edges.push({
      from: p.parent,
      to: p.page.rel,
      kind: p.kind,
      onPath: onPath.has(`${p.parent}->${p.page.rel}`),
    });
  }

  const maxY = Math.max(...nodes.map(n => n.y));
  return { nodes, edges, height: maxY + NODE_H + PAD };
}

export interface ClueListItem extends ClueNeighbor {
  cited: boolean;
}

/**
 * 焦点节点的全部邻居（不截断，列表自己分页），冲突排最前——那是最该被看见的线索。
 */
export function focusList(
  index: WikiIndex,
  focus: string | null,
  cited: Set<string>,
  exclude: string,
): ClueListItem[] {
  if (!focus) return [];
  return neighborsOf(index, focus, Infinity, exclude)
    .map(n => ({ ...n, cited: cited.has(n.page.rel) }));
}
