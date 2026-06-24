/**
 * canvasTree.ts — 主题画布「可逐级收展层级树」的派生与布局（BEV-251）
 *
 * 把平铺的簇（CanvasCluster）组织成一棵 主题 → 来源 → 簇 的树，并给出
 * 左→右 tidy tree 的绝对坐标。纯函数、无 DOM/React 依赖，便于单测。
 *
 * - buildCanvasTree：按「来源书」聚合簇 → 来源分组（综合区单列、排最后）。
 * - buildTreeLayout：递归 tidy tree 定位 主题/来源/簇标题 pill 与展开簇的「节点块」，
 *   并产出归属树枝（links）。簇内内容节点不在此定位——其绝对坐标 = 节点块原点 + 簇内相对坐标。
 *
 * 本期（BEV-251 一期）树为全自动布局；手动拖动锁定延后（见 issue 技术方案）。
 */

import type { CanvasCluster } from '@/services/canvasService';

/** 无来源书（综合区 / 用户自建簇）归入的来源键 */
export const SYNTHESIS_SOURCE = '__synthesis__';
/** 主题根节点的固定 id */
export const TOPIC_ID = '__topic__';

/** 簇的来源分组键：来源书 id（BEV-207 sourceBookId 优先），退回锚点书 bookId，再退回综合区。
 *  BEV-260：来源已从结构层降级为内容标签；此键保留供来源着色/过滤镜头用，不再决定树形。 */
export function sourceKeyOf(c: CanvasCluster): string {
  return c.sourceBookId ?? c.bookId ?? SYNTHESIS_SOURCE;
}

// ── 多级簇森林（BEV-259 / BEV-260）─────────────────────────────────────────────
// 按 parentClusterId 把平铺的簇组织成「主题 → 多级簇」森林（来源不再是结构层）。
// 纯数据派生，与布局/渲染解耦，便于单测。

/** 簇森林节点：只携带 id 与子节点，几何由布局层另算。 */
export interface ClusterTreeNode {
  id: string;
  children: ClusterTreeNode[];
}

/**
 * 把平铺簇按 parentClusterId 组织成森林（roots = 一级簇）。
 * 容错（BEV-260 迁移口径）：
 *  - parentClusterId 为 null，或指向不存在/已删的簇（悬空）→ 视为一级簇（root）。
 *  - 环（A→B→A，脏数据）→ 沿当前路径已访问的节点不再展开，避免无限递归。
 * 同层按 createdAt 升序（与既有来源内排序一致，保证落地顺序稳定）。
 */
export function buildClusterForest(clusters: CanvasCluster[]): ClusterTreeNode[] {
  const byId = new Map(clusters.map(c => [c.id, c]));
  const childrenOf = new Map<string, CanvasCluster[]>();
  const roots: CanvasCluster[] = [];
  for (const c of clusters) {
    const pid = c.parentClusterId;
    if (pid == null || pid === c.id || !byId.has(pid)) {
      roots.push(c); // 一级 / 自引用 / 悬空父 → 一级
    } else {
      const arr = childrenOf.get(pid);
      if (arr) arr.push(c); else childrenOf.set(pid, [c]);
    }
  }
  const byCreated = (a: CanvasCluster, b: CanvasCluster) => a.createdAt - b.createdAt;
  const build = (c: CanvasCluster, ancestors: ReadonlySet<string>): ClusterTreeNode => {
    const path = new Set(ancestors).add(c.id);
    const kids = (childrenOf.get(c.id) ?? [])
      .filter(k => !path.has(k.id)) // 切断环
      .sort(byCreated);
    return { id: c.id, children: kids.map(k => build(k, path)) };
  };
  return roots.sort(byCreated).map(r => build(r, new Set<string>()));
}

export interface TreeSource {
  /** 来源键：bookId 或 SYNTHESIS_SOURCE */
  key: string;
  /** 关联书 id（综合来源为 null） */
  bookId: string | null;
  /** 该来源下的簇 id（按 createdAt 升序） */
  clusterIds: string[];
}
export interface CanvasTree {
  /** 来源分组（综合区排最后；其余按各自最早簇的 createdAt 升序） */
  sources: TreeSource[];
}

/** 把簇按来源聚合成树。综合区（无来源书）单列、排在最后。 */
export function buildCanvasTree(clusters: CanvasCluster[]): CanvasTree {
  const byKey = new Map<string, CanvasCluster[]>();
  for (const c of clusters) {
    const k = sourceKeyOf(c);
    const arr = byKey.get(k);
    if (arr) arr.push(c); else byKey.set(k, [c]);
  }
  const sources: TreeSource[] = [];
  for (const [key, cs] of byKey) {
    cs.sort((a, b) => a.createdAt - b.createdAt);
    sources.push({
      key,
      bookId: key === SYNTHESIS_SOURCE ? null : (cs[0].sourceBookId ?? cs[0].bookId),
      clusterIds: cs.map(c => c.id),
    });
  }
  // 每个来源的最早簇 createdAt（用于来源间排序）
  const minCreatedAt = new Map<string, number>();
  for (const [key, cs] of byKey) minCreatedAt.set(key, cs[0].createdAt);
  sources.sort((a, b) => {
    if (a.key === SYNTHESIS_SOURCE) return 1;
    if (b.key === SYNTHESIS_SOURCE) return -1;
    return (minCreatedAt.get(a.key) ?? 0) - (minCreatedAt.get(b.key) ?? 0);
  });
  return { sources };
}

// ── 布局 ────────────────────────────────────────────────────────────────────

/** 收展状态：主题整体、来源（按 key）、簇（按 id） */
export interface CollapseState {
  topicCollapsed: boolean;
  collapsedSources: ReadonlySet<string>;
  collapsedClusters: ReadonlySet<string>;
}

export interface PlacedBox { x: number; y: number; w: number; h: number }
export interface TreeLayout {
  /** id → 矩形。id 取值：TOPIC_ID | 'src:'+key | 'clp:'+clusterId（簇标题 pill） | 'box:'+clusterId（节点块） */
  pos: Map<string, PlacedBox>;
  /** 归属树枝：[父 id, 子 id]，按可见性裁剪后 */
  links: Array<[string, string]>;
}

/** 各层 pill 尺寸（须与对应 RF 节点组件 DOM 尺寸保持一致）。
 *  高度按「标题最多两行 + 换行」预留（BEV-251）：来源含 meta 行更高，簇两行，主题两行。 */
export const TREE_SIZE = {
  topic: { w: 210, h: 84 },
  source: { w: 234, h: 84 },
  cluster: { w: 226, h: 66 },
};
/** 列间水平间距 / 兄弟竖向间距 / 起始 y */
export const TREE_GAP = { col: 92, row: 22, top: 0 };

export const treeColX = (() => {
  const x0 = 0;
  const x1 = x0 + TREE_SIZE.topic.w + TREE_GAP.col;
  const x2 = x1 + TREE_SIZE.source.w + TREE_GAP.col;
  const x3 = x2 + TREE_SIZE.cluster.w + TREE_GAP.col;
  return { topic: x0, source: x1, cluster: x2, box: x3 };
})();

export const srcNodeId = (key: string) => 'src:' + key;
export const cluPillId = (id: string) => 'clp:' + id;
export const cluBoxId = (id: string) => 'box:' + id;
/** BEV-260：多级布局里每个簇只有一个节点（收起=pill / 展开=box，同位同 id）。 */
export const cluNodeId = (id: string) => 'clu:' + id;

/**
 * 左→右 tidy tree 布局。父节点竖直居中于其可见子树；子级出现在右侧列。
 * - 簇收起 → 仅一个 pill（COLX.cluster）。
 * - 簇展开 → 节点块（COLX.box，尺寸取 boxSizeOf）+ pill 竖直居中于块，并连 pill→block 树枝。
 * - 来源/主题收起 → 其子级不参与布局（不占空间）。
 * boxSizeOf 仅对「展开的簇」调用，返回该簇节点块尺寸（= computeClusterBox 结果）。
 */
export function buildTreeLayout(
  tree: CanvasTree,
  collapse: CollapseState,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
): TreeLayout {
  const pos = new Map<string, PlacedBox>();
  const links: Array<[string, string]> = [];
  const cur = { y: TREE_GAP.top };

  const placeCluster = (clusterId: string): void => {
    const pillId = cluPillId(clusterId);
    if (collapse.collapsedClusters.has(clusterId)) {
      pos.set(pillId, { x: treeColX.cluster, y: cur.y, w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h });
      cur.y += TREE_SIZE.cluster.h + TREE_GAP.row;
      return;
    }
    const box = boxSizeOf(clusterId);
    const top = cur.y;
    pos.set(cluBoxId(clusterId), { x: treeColX.box, y: top, w: box.w, h: box.h });
    pos.set(pillId, {
      x: treeColX.cluster,
      y: top + box.h / 2 - TREE_SIZE.cluster.h / 2,
      w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h,
    });
    links.push([pillId, cluBoxId(clusterId)]);
    cur.y += box.h + TREE_GAP.row;
  };

  const placeSource = (s: TreeSource): void => {
    const id = srcNodeId(s.key);
    if (collapse.collapsedSources.has(s.key) || s.clusterIds.length === 0) {
      pos.set(id, { x: treeColX.source, y: cur.y, w: TREE_SIZE.source.w, h: TREE_SIZE.source.h });
      cur.y += TREE_SIZE.source.h + TREE_GAP.row;
      return;
    }
    const centers: number[] = [];
    for (const cid of s.clusterIds) {
      placeCluster(cid);
      const p = pos.get(cluPillId(cid))!;
      centers.push(p.y + p.h / 2);
      links.push([id, cluPillId(cid)]);
    }
    const cy = (centers[0] + centers[centers.length - 1]) / 2 - TREE_SIZE.source.h / 2;
    pos.set(id, { x: treeColX.source, y: cy, w: TREE_SIZE.source.w, h: TREE_SIZE.source.h });
  };

  if (collapse.topicCollapsed || tree.sources.length === 0) {
    pos.set(TOPIC_ID, { x: treeColX.topic, y: cur.y, w: TREE_SIZE.topic.w, h: TREE_SIZE.topic.h });
  } else {
    const centers: number[] = [];
    for (const s of tree.sources) {
      placeSource(s);
      const p = pos.get(srcNodeId(s.key))!;
      centers.push(p.y + p.h / 2);
      links.push([TOPIC_ID, srcNodeId(s.key)]);
    }
    const cy = (centers[0] + centers[centers.length - 1]) / 2 - TREE_SIZE.topic.h / 2;
    pos.set(TOPIC_ID, { x: treeColX.topic, y: cy, w: TREE_SIZE.topic.w, h: TREE_SIZE.topic.h });
  }

  return { pos, links };
}

// ── 多级变尺寸 tidy 布局（BEV-260 阶段1·2，方案甲）──────────────────────────────
// 主题 → 多级簇森林。层级 = 横向列（列距随父节点实际宽度递推，pill/box 宽度不同）；
// 纵向：父节点居中于其可见子树；父比子树高时整体下推子树（父不超出本子树带顶）。
// 收起的簇只占一个 pill、其子树不参与布局。节点 id 统一用 cluNodeId（收起/展开同位）。

interface SubBlock {
  /** 本子树带的总高 */
  height: number;
  /** 本子树根节点在带内的中心 y */
  rootCenterY: number;
  /** 带内节点（x 为绝对列坐标，y 相对带顶） */
  nodes: Array<{ id: string; x: number; y: number; w: number; h: number }>;
  links: Array<[string, string]>;
}

export function buildForestLayout(
  forest: ClusterTreeNode[],
  collapse: CollapseState,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
): TreeLayout {
  const layoutSubtree = (node: ClusterTreeNode, x: number): SubBlock => {
    const collapsed = collapse.collapsedClusters.has(node.id);
    const sz = collapsed ? TREE_SIZE.cluster : boxSizeOf(node.id);
    const w = sz.w, h = sz.h;
    const id = cluNodeId(node.id);
    const children = collapsed ? [] : node.children;
    if (children.length === 0) {
      return { height: h, rootCenterY: h / 2, nodes: [{ id, x, y: 0, w, h }], links: [] };
    }
    const childX = x + w + TREE_GAP.col;
    const childBlocks: Array<{ block: SubBlock; offset: number; childId: string }> = [];
    let cursor = 0;
    for (const ch of children) {
      const block = layoutSubtree(ch, childX);
      childBlocks.push({ block, offset: cursor, childId: ch.id });
      cursor += block.height + TREE_GAP.row;
    }
    const childrenHeight = cursor - TREE_GAP.row;
    const first = childBlocks[0];
    const last = childBlocks[childBlocks.length - 1];
    const center = (first.offset + first.block.rootCenterY + last.offset + last.block.rootCenterY) / 2;
    // 父比子树高、顶超出带顶 → 整体下推子树，保证父顶 = 带顶
    const topShift = Math.max(0, h / 2 - center);
    const nodeCenter = center + topShift;
    const nodes = [{ id, x, y: nodeCenter - h / 2, w, h }];
    const links: Array<[string, string]> = [];
    for (const { block, offset, childId } of childBlocks) {
      for (const n of block.nodes) nodes.push({ ...n, y: n.y + offset + topShift });
      links.push(...block.links);
      links.push([id, cluNodeId(childId)]);
    }
    const height = Math.max(childrenHeight + topShift, nodeCenter + h / 2);
    return { height, rootCenterY: nodeCenter, nodes, links };
  };

  const pos = new Map<string, PlacedBox>();
  const links: Array<[string, string]> = [];
  const topicW = TREE_SIZE.topic.w, topicH = TREE_SIZE.topic.h;

  if (collapse.topicCollapsed || forest.length === 0) {
    pos.set(TOPIC_ID, { x: treeColX.topic, y: TREE_GAP.top, w: topicW, h: topicH });
    return { pos, links };
  }

  const rootX = treeColX.topic + topicW + TREE_GAP.col;
  const rootBlocks: Array<{ block: SubBlock; offset: number; rootId: string }> = [];
  let cursor = 0;
  for (const r of forest) {
    const block = layoutSubtree(r, rootX);
    rootBlocks.push({ block, offset: cursor, rootId: r.id });
    cursor += block.height + TREE_GAP.row;
  }
  const first = rootBlocks[0];
  const last = rootBlocks[rootBlocks.length - 1];
  const center = (first.offset + first.block.rootCenterY + last.offset + last.block.rootCenterY) / 2;
  const topShift = Math.max(0, topicH / 2 - center);
  const topicCenter = center + topShift;

  pos.set(TOPIC_ID, { x: treeColX.topic, y: TREE_GAP.top + topicCenter - topicH / 2, w: topicW, h: topicH });
  for (const { block, offset, rootId } of rootBlocks) {
    for (const n of block.nodes) {
      pos.set(n.id, { x: n.x, y: TREE_GAP.top + n.y + offset + topShift, w: n.w, h: n.h });
    }
    links.push(...block.links);
    links.push([TOPIC_ID, cluNodeId(rootId)]);
  }
  return { pos, links };
}
