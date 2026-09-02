/**
 * cluePanelGraph — 输出页线索面板「星图」的图数据与布局（输出 tab · 批 4）
 *
 * 本篇在圆心，已经引用过的页面围成内圈；点内圈某一页，它的邻居再围成外圈——一次只展开一条
 * 支线，图才不会长成毛球。「以它为中心」把某页推进 stack、换掉圆心，面包屑记着回得去的路。
 *
 * 坐标在这里算死（极坐标 → 绝对定位），UI 只按坐标摆节点，测试因此能直接断言角度与位置。
 * 邻居仍走 localGraph：关系类型、强弱口径与右侧关系图同一套，不另立标准。
 */

import { buildLocalGraph, KIND_RANK, type RelationKind } from './localGraph';
import { resolveName, type WikiNameIndex } from './pageView';
import type { WikiIndex, WikiPage } from './wikiIndex';

/** 图区高度定死，宽度由面板量出来传进来（面板可窄可宽，圆心跟着走） */
export const STAR_H = 330;
export const RING1_R = 76;
export const RING2_R = 128;
/** 节点半径与贴边留白：坐标 clamp 到 [EDGE_PAD, 边长 - EDGE_PAD]，节点不出图 */
export const NODE_R = 10;
export const EDGE_PAD = 13;
/** 内圈标签挂在节点外侧多远 */
export const LABEL_R_OFFSET = 21;
/** 一圈最多几个：超出的最后一位换成「+N」，剩下的进溢出列表 */
export const RING1_MAX = 8;
export const RING2_MAX = 6;
/** 外圈铺在 active 角度两侧的扇形张角 */
export const RING2_SPAN = 80;
/** 节点标题截几个字 */
export const TITLE_CLIP = 6;

/** 一个节点最多长出几个邻居——再多就成毛球，剩下的去溢出列表里看 */
export const CLUE_PER_NODE = 10;

/**
 * 面板上的关系文案：一律说人话。
 * 关系图那边的 RELATION_KIND_LABEL 照磁盘键名写（`depends_on` / `conflicts_with`），
 * 那是给「对着页头找关系」的人看的；线索面板是写作时扫一眼的东西，键名在这儿只添噪音。
 */
export const STAR_KIND_LABEL: Record<RelationKind, string> = {
  parent: '父级',
  related: '相关',
  depends: '依赖',
  conflict: '冲突',
  link: '链接',
};

const RAD = Math.PI / 180;

/** 正文里的出处角标：`[[页面#^块id]]`，抽出「引用了谁的哪一段」 */
const CITED_BLOCK_RE = /\[\[([^\]#|]+)#\^([a-z0-9]{4,12})/g;

/** 面板的可变状态：stack[0] 永远是本篇，末位是当前圆心 */
export interface StarState {
  stack: string[];
  /** 内圈上正在展开外圈的那一页 */
  active: string | null;
  /** 回忆卡正在讲的那一页 */
  sel: string | null;
}

export interface StarNode {
  page: WikiPage;
  /** 0 = 圆心，1 = 内圈，2 = 外圈 */
  ring: 0 | 1 | 2;
  x: number;
  y: number;
  /** 极角（度），外圈按内圈那一位的角度铺扇形 */
  angle: number;
  /** 本篇输出已经引用过它 */
  cited: boolean;
  /** 它与上一环的关系；圆心与溢出位没有 */
  kind: RelationKind | null;
  conflict: boolean;
  /** 内圈才有标签，外圈只有点 */
  label: string | null;
  /** 「+N」溢出位：page 是圆心页的占位，别当成一页真的线索 */
  overflow?: number;
}

export interface StarEdge {
  from: string;
  to: string;
  kind: RelationKind | null;
  /** 走过的路径（圆心 → active、active → sel）：底下垫一层主色光晕 */
  halo: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface StarGraph {
  nodes: StarNode[];
  edges: StarEdge[];
  /** 内 / 外圈没铺下的那些页，点「+N」在回忆卡位置列出来 */
  overflowRing1: WikiPage[];
  overflowRing2: WikiPage[];
}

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

/** 标题截断：最后一位留给省略号，节点旁边那行只有一行的位置 */
export function clipTitle(title: string, max = TITLE_CLIP): string {
  return title.length > max ? `${title.slice(0, max - 1)}…` : title;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** 一圈铺不下就把最后一位让给「+N」：前 max-1 个照常，其余进溢出 */
function capRing<T>(list: T[], max: number): { shown: T[]; overflow: T[] } {
  if (list.length <= max) return { shown: list, overflow: [] };
  return { shown: list.slice(0, max - 1), overflow: list.slice(max - 1) };
}

/** 一圈 n 个的第 i 个角度：从正上方偏半格起步，均分一整圈，节点不压在中轴线上 */
function angleAt(i: number, n: number): number {
  return -90 + 180 / n + (360 * i) / n;
}

/**
 * 状态 + 图区尺寸 → 一张星图。
 *
 * 内圈：圆心是本篇时铺「已引用」（正文出现顺序），下钻之后铺圆心页的邻居——本篇与栈上走过的
 * 页都剔掉，免得原地打转。外圈只给 active 那一位，在它的角度两侧铺扇形。
 */
export function buildStarGraph(
  index: WikiIndex,
  outputRel: string,
  state: StarState,
  size: { w: number; h: number },
): StarGraph {
  const stack = state.stack.length > 0 ? state.stack : [outputRel];
  const centerRel = stack[stack.length - 1];
  const center = index.byRel.get(centerRel);
  if (!center) return { nodes: [], edges: [], overflowRing1: [], overflowRing2: [] };

  const cited = citedRels(index, outputRel);
  const citedSet = new Set(cited);
  const cx = size.w / 2;
  const cy = size.h / 2;
  const place = (angle: number, r: number) => ({
    x: clamp(cx + r * Math.cos(angle * RAD), EDGE_PAD, size.w - EDGE_PAD),
    y: clamp(cy + r * Math.sin(angle * RAD), EDGE_PAD, size.h - EDGE_PAD),
  });

  const nodes: StarNode[] = [{
    page: center,
    ring: 0,
    x: cx,
    y: cy,
    angle: 0,
    cited: citedSet.has(centerRel),
    kind: null,
    conflict: false,
    label: clipTitle(center.title),
  }];
  const edges: StarEdge[] = [];

  const walked = new Set([outputRel, ...stack]);
  const kids: ClueNeighbor[] = centerRel === outputRel
    ? cited.flatMap(rel => {
        const page = index.byRel.get(rel);
        return page ? [{ page, kind: 'link' as RelationKind }] : [];
      })
    : neighborsOf(index, centerRel, Infinity, outputRel).filter(n => !walked.has(n.page.rel));

  const ring1 = capRing(kids, RING1_MAX);
  const n1 = ring1.shown.length + (ring1.overflow.length > 0 ? 1 : 0);

  ring1.shown.forEach((kid, i) => {
    const angle = angleAt(i, n1);
    const pos = place(angle, RING1_R);
    nodes.push({
      page: kid.page,
      ring: 1,
      ...pos,
      angle,
      cited: citedSet.has(kid.page.rel),
      kind: kid.kind,
      conflict: kid.kind === 'conflict',
      label: clipTitle(kid.page.title),
    });
    edges.push({
      from: centerRel,
      to: kid.page.rel,
      kind: kid.kind,
      halo: kid.page.rel === state.active,
      x1: cx,
      y1: cy,
      x2: pos.x,
      y2: pos.y,
    });
  });

  // 溢出位不连线：它不是一页，只是「还有 N 个」的入口
  if (ring1.overflow.length > 0) {
    const angle = angleAt(n1 - 1, n1);
    nodes.push({
      page: center,
      ring: 1,
      ...place(angle, RING1_R),
      angle,
      cited: false,
      kind: null,
      conflict: false,
      label: null,
      overflow: ring1.overflow.length,
    });
  }

  const activeNode = state.active
    ? nodes.find(n => n.ring === 1 && n.overflow === undefined && n.page.rel === state.active)
    : undefined;
  const overflowRing2: WikiPage[] = [];

  if (activeNode) {
    const reached = new Set([outputRel, centerRel, ...stack]);
    const nbs = neighborsOf(index, activeNode.page.rel, Infinity, outputRel)
      .filter(n => !reached.has(n.page.rel));
    const ring2 = capRing(nbs, RING2_MAX);
    const n2 = ring2.shown.length + (ring2.overflow.length > 0 ? 1 : 0);
    // 只有一个邻居时正对 active，多个才铺开扇形
    const span = n2 > 1 ? RING2_SPAN : 0;
    const angle2 = (j: number) => activeNode.angle - span / 2 + (n2 > 1 ? (span * j) / (n2 - 1) : 0);

    ring2.shown.forEach((nb, j) => {
      const angle = angle2(j);
      const pos = place(angle, RING2_R);
      nodes.push({
        page: nb.page,
        ring: 2,
        ...pos,
        angle,
        cited: citedSet.has(nb.page.rel),
        kind: nb.kind,
        conflict: nb.kind === 'conflict',
        label: null,
      });
      edges.push({
        from: activeNode.page.rel,
        to: nb.page.rel,
        kind: nb.kind,
        halo: nb.page.rel === state.sel,
        x1: activeNode.x,
        y1: activeNode.y,
        x2: pos.x,
        y2: pos.y,
      });
    });

    if (ring2.overflow.length > 0) {
      const angle = angle2(n2 - 1);
      nodes.push({
        page: center,
        ring: 2,
        ...place(angle, RING2_R),
        angle,
        cited: false,
        kind: null,
        conflict: false,
        label: null,
        overflow: ring2.overflow.length,
      });
    }
    overflowRing2.push(...ring2.overflow.map(n => n.page));
  }

  return {
    nodes,
    edges,
    overflowRing1: ring1.overflow.map(n => n.page),
    overflowRing2,
  };
}

export interface StarRecall {
  page: WikiPage;
  /** 本篇已经引用过它 */
  cited: boolean;
  neighbors: ClueNeighbor[];
  /** 本篇是带出处引的它：回忆卡把那一段原话读出来 */
  blockId: string | null;
}

/** 回忆卡要的一页：谁、引没引、几个邻居、引的是哪一段。页面不在索引里返回 null（UI 出空） */
export function recallData(
  index: WikiIndex,
  outputRel: string,
  rel: string | null,
  citedBlocks: Map<string, string[]>,
): StarRecall | null {
  if (!rel) return null;
  const page = index.byRel.get(rel);
  if (!page) return null;
  return {
    page,
    cited: citedRels(index, outputRel).includes(rel),
    neighbors: neighborsOf(index, rel, Infinity, outputRel),
    blockId: citedBlocks.get(rel)?.[0] ?? null,
  };
}

/**
 * 本篇正文里的出处角标：rel → 块 id[]（按出现顺序去重）。
 * 索引只记「引用了哪一页」，引的是哪一段只有原文里有，所以现读本篇 markdown 抽一遍。
 */
export function parseCitedBlocks(markdown: string, names: WikiNameIndex): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of markdown.matchAll(CITED_BLOCK_RE)) {
    const page = resolveName(names, m[1], 'output');
    if (!page) continue;
    const bucket = out.get(page.rel);
    if (!bucket) out.set(page.rel, [m[2]]);
    else if (!bucket.includes(m[2])) bucket.push(m[2]);
  }
  return out;
}
