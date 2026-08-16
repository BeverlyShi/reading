/**
 * canvasIslands.ts — 群岛模型布局（BEV-271 / BEV-273 · P2）
 *
 * 布局三段式的 ②③（① 语义分组在 P1 islandGroupingService）：纯函数、零 UI、可单测。
 *   ② 岛内：每个成员主题簇连同其子树用 layoutBranchAbstract 横向排布（复用 S2 资产）；
 *           窄块 ≥4 时贪心分两列、否则竖向堆叠（PR2）→ 算出岛的内容 bbox。
 *   ③ 岛间：按岛 bbox 做 shelf 装箱（离散 / 确定 / 不重叠 / 稳定），行宽按目标宽高比
 *           横向优先铺满（PR2）。已 pin / 手动定位的岛作为固定障碍先就位、
 *           其余岛绕开它们顺序铺开（稳定 > 绝对均衡）。
 *
 * 输出绝对坐标，key 用 cluNodeId（与 S2 buildForestLayout 同口径）→ P3 渲染层可同样消费。
 * 软轮廓本期取**矩形**（装箱本就按 bbox 矩形；凸包推迟，见 BEV-271 待确认）。
 */

import {
  buildClusterForest, layoutBranchAbstract,
  TREE_GAP, cluNodeId, type AbstractBlock, type CollapseState, type PlacedBox,
} from './canvasTree';
import { layoutSpineTree } from './canvasSpine';
import { CARD_NODE_W } from './canvasLayout';
import { clusterOrder } from '../../services/canvas/order';
import type { CanvasCluster } from '../../services/canvasService';

// ── 间距常量 ──────────────────────────────────────────────────────────────────
/** 软轮廓内边距（四周）。 */
export const ISLAND_PAD = 20;
/** 岛名 header 带高（轮廓顶部留给岛名 + 簇数角标，P3 渲染）。 */
export const ISLAND_HEADER = 40;
/** 岛与岛之间的最小间隙（装箱保证 ≥ 此值，绝不重叠）。 */
export const ISLAND_GAP = 64;
/** 空岛（无成员簇）的最小内容尺寸，避免轮廓塌成 0。 */
const EMPTY_ISLAND = { w: 160, h: 40 };

// ── 对外类型 ──────────────────────────────────────────────────────────────────

export interface IslandInput {
  id: string;
  title: string;
  /** pin 或用户手动定位 → 固定不动；为 true 时必须给 x/y。 */
  fixed?: boolean;
  x?: number;
  y?: number;
}

export interface IslandBox extends PlacedBox {
  id: string;
  title: string;
}

export interface IslandLayout {
  /** cluNodeId(clusterId) → 绝对坐标框（已含岛内偏移）。 */
  pos: Map<string, PlacedBox>;
  /** 簇 → 子簇 树枝（cluNodeId 对），岛内连线；岛之间无连线。 */
  links: Array<[string, string]>;
  /** 树形布局：cluNodeId(clusterId) → 站点圆心坐标（相对、仅树形岛有）。 */
  stations?: Map<string, { x: number; y: number }>;
  /** 树形布局：cluNodeId(clusterId) → 被隐藏后代数（相对、仅树形岛有）。 */
  hiddenCounts?: Map<string, number>;
  /** 岛软轮廓矩形 + 岛名（按输入顺序）。 */
  islands: IslandBox[];
}

// ── ② 岛内布局 ────────────────────────────────────────────────────────────────

interface InteriorNode { id: string; x: number; y: number; w: number; h: number }
interface Interior {
  nodes: InteriorNode[];
  links: Array<[string, string]>;
  stations?: Map<string, { x: number; y: number }>; // 树形布局：簇站点位置（BEV-305）
  hiddenCounts?: Map<string, number>; // 树形布局：折叠簇的隐藏后代数（BEV-305）
  w: number;
  h: number;
}

/** 根块宽度（main 轴从 0 起，horizontal=true 时即 x 向总宽）。 */
function blockWidth(b: AbstractBlock): number {
  return Math.max(...b.nodes.map(n => n.main + n.w));
}

/**
 * 树形布局（BEV-305）：岛内多级簇的干支脉络布局。
 */
function layoutInteriorSpine(
  clusters: CanvasCluster[],
  collapse: CollapseState, // 支持旧的 CollapseState（测试兼容）和新的 cluster.collapsed
  boxSizeOf: (clusterId: string) => { w: number; h: number },
): Interior {
  // 构建顶层簇和子簇映射
  const byId = new Map(clusters.map(c => [c.id, c]));
  const topClusters: CanvasCluster[] = [];
  const childrenByParent = new Map<string, CanvasCluster[]>();

  for (const c of clusters) {
    if (c.parentClusterId == null || !byId.has(c.parentClusterId)) {
      topClusters.push(c);
    }
    if (c.parentClusterId != null) {
      const arr = childrenByParent.get(c.parentClusterId);
      if (arr) arr.push(c);
      else childrenByParent.set(c.parentClusterId, [c]);
    }
  }

  // 排序顶层簇（共享比较器：sortKey 优先、缺失回退 createdAt）
  topClusters.sort(clusterOrder);

  // 构建已折叠簇集合（同时支持新的 cluster.collapsed 和旧的 CollapseState）
  const collapsedIds = new Set(
    clusters.filter(c => c.collapsed || collapse.collapsedClusters?.has(c.id)).map(c => c.id),
  );

  // 调用树布局
  const spine = layoutSpineTree(topClusters, childrenByParent, collapsedIds, boxSizeOf);

  // 转换为 Interior 格式（加 cluNodeId 前缀）
  const nodes: InteriorNode[] = [];
  for (const [clusterId, pos] of spine.positions) {
    const box = boxSizeOf(clusterId);
    nodes.push({
      id: cluNodeId(clusterId),
      x: pos.x,
      y: pos.y,
      // 宽度取 layoutSpineTree 的按深度收窄值（pill 右缘对齐），兜底原始估宽
      w: spine.widths.get(clusterId) ?? box.w,
      h: box.h,
    });
  }

  // 转换连线（加 cluNodeId 前缀）
  const links: Array<[string, string]> = spine.links.map(([parent, child]) => [
    cluNodeId(parent),
    cluNodeId(child),
  ]);

  // 转换站点和隐藏计数（不加前缀，因为在外层会用到）
  const stations = new Map<string, { x: number; y: number }>();
  for (const [clusterId, pos] of spine.stations) {
    stations.set(cluNodeId(clusterId), pos);
  }
  const hiddenCounts = new Map<string, number>();
  for (const [clusterId, count] of spine.hiddenCounts) {
    hiddenCounts.set(cluNodeId(clusterId), count);
  }

  if (nodes.length === 0) return { nodes, links, w: EMPTY_ISLAND.w, h: EMPTY_ISLAND.h };

  return {
    nodes,
    links,
    stations,
    hiddenCounts,
    w: spine.bounds.w,
    h: spine.bounds.h,
  };
}

/**
 * 岛内排布：成员主题簇（含子树）各自横向 tidy 布局。原点归一到 (0,0)。
 * clusters 须含该岛的全部簇（顶层主题簇 + 其后代子簇），由 buildClusterForest 还原层级。
 *
 * 堆叠策略：
 * - 如有多级簇（parentClusterId 非空）→ 树形干支脉络（BEV-305）：竖排、深度缩进、展开/折叠
 * - 否则大纲镜头固定单列；旧群岛走原有平铺策略（PR2 两列流式或单列）
 */
function layoutInterior(
  clusters: CanvasCluster[],
  collapse: CollapseState,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
  outlineMode: boolean,
): Interior {
  // 检测是否有多级簇
  const hasMultiLevel = clusters.some(c => c.parentClusterId != null);

  if (hasMultiLevel) {
    // 树形布局（BEV-305）
    return layoutInteriorSpine(clusters, collapse, boxSizeOf);
  }

  // 原有平铺布局
  const forest = buildClusterForest(clusters);
  const nodes: InteriorNode[] = [];
  const links: Array<[string, string]> = [];
  const blocks = forest.map(root => layoutBranchAbstract(root, 0, true, collapse, boxSizeOf));

  const twoCol = !outlineMode && blocks.length >= 4 && blocks.every(b => blockWidth(b) <= CARD_NODE_W + 1);
  if (twoCol) {
    const GAP = 16;
    const colX = [0, CARD_NODE_W + GAP];
    const colY = [0, 0];
    for (const block of blocks) {
      const col = colY[0] <= colY[1] ? 0 : 1;
      for (const n of block.nodes) {
        nodes.push({ id: n.id, x: colX[col] + n.main, y: colY[col] + n.cross, w: n.w, h: n.h });
      }
      links.push(...block.links);
      colY[col] += block.crossExtent + GAP;
    }
  } else {
    let cursor = 0; // 竖向堆叠游标（cross 轴 = y，因 horizontal=true）
    for (const block of blocks) {
      for (const n of block.nodes) {
        nodes.push({ id: n.id, x: n.main, y: n.cross + cursor, w: n.w, h: n.h });
      }
      links.push(...block.links);
      cursor += block.crossExtent + TREE_GAP.row;
    }
  }

  if (nodes.length === 0) return { nodes, links, w: EMPTY_ISLAND.w, h: EMPTY_ISLAND.h };

  const minX = Math.min(...nodes.map(n => n.x));
  const minY = Math.min(...nodes.map(n => n.y));
  for (const n of nodes) { n.x -= minX; n.y -= minY; }
  const w = Math.max(...nodes.map(n => n.x + n.w));
  const h = Math.max(...nodes.map(n => n.y + n.h));
  return { nodes, links, w, h };
}

// ── ③ 岛间装箱（shelf packing + 固定障碍）─────────────────────────────────────

interface PackItem { id: string; w: number; h: number; fixed: boolean; x?: number; y?: number }

/** 两矩形（含 ISLAND_GAP 间隙）是否相交。相隔 ≥ GAP 即不相交。 */
function overlapsWithGap(a: PlacedBox, b: PlacedBox): boolean {
  return !(
    a.x + a.w + ISLAND_GAP <= b.x ||
    b.x + b.w + ISLAND_GAP <= a.x ||
    a.y + a.h + ISLAND_GAP <= b.y ||
    b.y + b.h + ISLAND_GAP <= a.y
  );
}

/**
 * 装箱：固定岛先按各自坐标占位（障碍），其余岛按输入顺序 shelf 铺开、绕开所有已放矩形。
 * 确定性 + 与输入顺序一致 → 重跑稳定。岛数很少（2–7），朴素实现足够。
 */
function packIslands(items: PackItem[]): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();
  const placed: PlacedBox[] = [];

  for (const it of items) {
    if (it.fixed && it.x != null && it.y != null) {
      const r = { x: it.x, y: it.y, w: it.w, h: it.h };
      placed.push(r);
      result.set(it.id, { x: r.x, y: r.y });
    }
  }

  const autos = items.filter(it => !(it.fixed && it.x != null && it.y != null));
  if (autos.length === 0) return result;

  // 横向优先（PR2）：行宽按目标宽高比由总面积推算——先把一行铺满、放不下才换行，
  // 替代原「每行 ≈ √n 个」的方形目标（岛窄而高时观感成竖排一条）。仍只依赖输入尺寸 → 确定、可单测。
  const ASPECT = 2.4; // 目标整体 宽:高（画布视口普遍是宽屏）
  const maxW = Math.max(...items.map(i => i.w));
  const totalArea = autos.reduce((s, it) => s + (it.w + ISLAND_GAP) * (it.h + ISLAND_GAP), 0);
  const rowWidth = Math.max(maxW, Math.sqrt(totalArea * ASPECT));

  let shelfX = 0, shelfY = 0, shelfH = 0;
  for (const it of autos) {
    // 当前行放不下 → 换行
    if (shelfX > 0 && shelfX + it.w > rowWidth) { shelfY += shelfH + ISLAND_GAP; shelfX = 0; shelfH = 0; }
    let x = shelfX, y = shelfY;

    // 绕开已放矩形（固定岛 / 已放自动岛）：撞上就右移到障碍右侧；越行宽则换行。
    for (let guard = 0; guard < items.length * 4 + 16; guard++) {
      const hit = placed.find(p => overlapsWithGap({ x, y, w: it.w, h: it.h }, p));
      if (!hit) break;
      x = hit.x + hit.w + ISLAND_GAP;
      if (x + it.w > rowWidth) { shelfY += shelfH + ISLAND_GAP; shelfH = 0; shelfX = 0; x = 0; y = shelfY; }
      else { y = shelfY; }
    }

    placed.push({ x, y, w: it.w, h: it.h });
    result.set(it.id, { x, y });
    shelfX = x + it.w + ISLAND_GAP;
    shelfH = Math.max(shelfH, it.h);
  }
  return result;
}

// ── 主入口 ────────────────────────────────────────────────────────────────────

/**
 * 群岛布局：算出每个岛的软轮廓矩形 + 岛内全部簇/子簇的绝对坐标 + 岛内树枝。
 * @param islands          岛（按渲染顺序；fixed 岛需带 x/y）
 * @param clustersByIsland islandId → 该岛全部簇（顶层主题簇 + 后代子簇）
 * @param collapse         收展状态（复用 S2）
 * @param boxSizeOf        展开簇的节点块尺寸（复用 S2 computeClusterBox）
 * @param outlineMode      大纲镜头：纯一级章节固定单列；有父子关系仍走树形脉络
 */
export function buildIslandLayout(
  islands: IslandInput[],
  clustersByIsland: Map<string, CanvasCluster[]>,
  collapse: CollapseState,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
  outlineMode = false,
): IslandLayout {
  // 1) 各岛内部布局 + 外框尺寸
  const interiors = new Map<string, Interior>();
  const packItems: PackItem[] = islands.map(isl => {
    const interior = layoutInterior(clustersByIsland.get(isl.id) ?? [], collapse, boxSizeOf, outlineMode);
    interiors.set(isl.id, interior);
    return {
      id: isl.id,
      w: interior.w + ISLAND_PAD * 2,
      h: interior.h + ISLAND_HEADER + ISLAND_PAD * 2,
      fixed: !!isl.fixed,
      x: isl.x,
      y: isl.y,
    };
  });

  // 2) 岛间装箱
  const placement = packIslands(packItems);

  // 3) 拼绝对坐标
  const pos = new Map<string, PlacedBox>();
  const links: Array<[string, string]> = [];
  const stations = new Map<string, { x: number; y: number }>();
  const hiddenCounts = new Map<string, number>();
  const outBoxes: IslandBox[] = [];

  for (const isl of islands) {
    const interior = interiors.get(isl.id)!;
    const at = placement.get(isl.id) ?? { x: 0, y: 0 };
    const box: IslandBox = {
      id: isl.id,
      title: isl.title,
      x: at.x,
      y: at.y,
      w: interior.w + ISLAND_PAD * 2,
      h: interior.h + ISLAND_HEADER + ISLAND_PAD * 2,
    };
    outBoxes.push(box);

    const contentX = at.x + ISLAND_PAD;
    const contentY = at.y + ISLAND_HEADER + ISLAND_PAD;
    // n.id 已是 layoutBranchAbstract 产出的 cluNodeId（'clu:'+clusterId），勿再包一层
    for (const n of interior.nodes) {
      pos.set(n.id, { x: contentX + n.x, y: contentY + n.y, w: n.w, h: n.h });
    }
    links.push(...interior.links);

    // 树形布局的站点和隐藏计数
    if (interior.stations) {
      for (const [cluId, st] of interior.stations) {
        stations.set(cluId, { x: contentX + st.x, y: contentY + st.y });
      }
    }
    if (interior.hiddenCounts) {
      for (const [cluId, count] of interior.hiddenCounts) {
        hiddenCounts.set(cluId, count);
      }
    }
  }

  const result: IslandLayout = { pos, links, islands: outBoxes };
  if (stations.size > 0) result.stations = stations;
  if (hiddenCounts.size > 0) result.hiddenCounts = hiddenCounts;
  return result;
}

/** 两岛轮廓是否真正重叠（严格相交，不含间隙）——单测 / 自检用。 */
export function islandBoxesOverlap(a: PlacedBox, b: PlacedBox): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// ── 连线感知装箱顺序（排列功能用）──────────────────────────────────────────────

/**
 * 连线感知的装箱顺序（排列功能用）：把有连线的岛在 shelf 输入序中排相邻 →
 * 装箱后大概率落在同邻域。best-effort：换行仍可能拆散一对；一岛连多岛时只保证权重高的更近。
 * 确定性：全部平手按输入下标定序。整体保持「首次出现序」——岛的既有相对顺序尽量不动（稳定 > 最优）。
 * @param weights 岛对连线权重（跨岛边数），key 为 pairKey(a,b)（id 字典序小者在前，'a|b'）
 */
export function orderIslandsByLinks(inputs: IslandInput[], weights: Map<string, number>): IslandInput[] {
  if (inputs.length === 0 || weights.size === 0) return inputs;

  const idx = new Map<string, number>();
  inputs.forEach((it, i) => idx.set(it.id, i));

  // 邻接表：id → Map(neighborId → weight)，两个方向都挂。
  const adjacency = new Map<string, Map<string, number>>();
  const addEdge = (a: string, b: string, w: number) => {
    if (!idx.has(a) || !idx.has(b)) return;
    let m = adjacency.get(a);
    if (!m) { m = new Map(); adjacency.set(a, m); }
    m.set(b, (m.get(b) ?? 0) + w);
  };
  for (const [key, w] of weights) {
    const sep = key.indexOf('|');
    if (sep < 0) continue;
    const a = key.slice(0, sep);
    const b = key.slice(sep + 1);
    addEdge(a, b, w);
    addEdge(b, a, w);
  }

  const byId = new Map(inputs.map(it => [it.id, it]));
  const visited = new Set<string>();
  const out: IslandInput[] = [];

  const weightSum = (id: string) => {
    const m = adjacency.get(id);
    if (!m) return 0;
    let s = 0;
    for (const w of m.values()) s += w;
    return s;
  };

  for (const start of inputs) {
    if (visited.has(start.id)) continue;
    const neighbors = adjacency.get(start.id);
    if (!neighbors || neighbors.size === 0) {
      visited.add(start.id);
      out.push(start);
      continue;
    }

    // 找出整个连通分量（不管权重，只找成员）。
    const compIds: string[] = [];
    const compSeen = new Set<string>([start.id]);
    const stack = [start.id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      compIds.push(cur);
      const m = adjacency.get(cur);
      if (m) for (const nb of m.keys()) {
        if (!compSeen.has(nb)) { compSeen.add(nb); stack.push(nb); }
      }
    }

    // 分量内起步点：度权和最大，平手取 idx 小者。
    let root = compIds[0];
    let rootW = weightSum(root);
    for (const id of compIds) {
      const w = weightSum(id);
      if (w > rootW || (w === rootW && idx.get(id)! < idx.get(root)!)) { root = id; rootW = w; }
    }

    // 加权 BFS：出队 append，未访问邻居按（边权降序，idx 升序）入队。
    const queue: string[] = [root];
    const queued = new Set<string>([root]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      out.push(byId.get(cur)!);
      const m = adjacency.get(cur);
      if (m) {
        const nbs = [...m.entries()].filter(([nid]) => !visited.has(nid) && !queued.has(nid));
        nbs.sort((a, b) => (b[1] - a[1]) || (idx.get(a[0])! - idx.get(b[0])!));
        for (const [nid] of nbs) { queue.push(nid); queued.add(nid); }
      }
    }
  }

  return out;
}
