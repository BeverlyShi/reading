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

import { clusterOrder } from '@/services/canvas/order';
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

/**
 * 该簇在群岛概览是否直接复用完整 CanvasNode 卡片。
 * 单书旧群岛维持「只有顶层 card 是完整卡」的兼容口径；研究主题的大纲镜头里，
 * 所有 card（含子级）以及缺少 archetype 的存量大纲簇都必须走完整卡片，不能退回旧 pill。
 * 渲染（useCanvasNodes）、布局占位（useIslandLayout）、连线端点（useCanvasEdges）
 * 三处必须用同一判定，否则边挂错节点 / 槽位与实际渲染不符。
 */
export function isCardStack(c: CanvasCluster, outlineMode = false): boolean {
  if (outlineMode) return c.archetype === 'card' || c.archetype == null;
  return c.archetype === 'card' && c.parentClusterId == null;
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
  // BEV-295：显式排序键优先（parallel 插目标簇下方），未设置回退 createdAt 旧序；同键再按 createdAt 稳定。
  // 大纲 2.0：口径收敛到共享比较器 clusterOrder（services/canvas/order.ts）。
  const byOrder = clusterOrder;
  const build = (c: CanvasCluster, ancestors: ReadonlySet<string>): ClusterTreeNode => {
    const path = new Set(ancestors).add(c.id);
    const kids = (childrenOf.get(c.id) ?? [])
      .filter(k => !path.has(k.id)) // 切断环
      .sort(byOrder);
    return { id: c.id, children: kids.map(k => build(k, path)) };
  };
  return roots.sort(byOrder).map(r => build(r, new Set<string>()));
}

/** 沿 parentClusterId 上溯到顶层祖先 id（防环、悬空父即止）。用于把子簇定位到它所属整棵树的根。 */
export function topAncestorId(clusters: CanvasCluster[], id: string): string {
  const byId = new Map(clusters.map(c => [c.id, c]));
  const seen = new Set<string>();
  let cur: string | null = id;
  let root = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    root = cur;
    const pid: string | null = byId.get(cur)?.parentClusterId ?? null;
    cur = pid && byId.has(pid) ? pid : null;
  }
  return root;
}

/** 在森林里按 id 深度优先找到节点（承载整棵子树）。 */
export function findForestNode(forest: ClusterTreeNode[], id: string): ClusterTreeNode | null {
  for (const n of forest) {
    if (n.id === id) return n;
    const r = findForestNode(n.children, id);
    if (r) return r;
  }
  return null;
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
/** 列间水平间距 / 兄弟竖向间距 / 起始 y / 主题→首层间隙（BEV-266，比 col 紧，把四向拉近中心） */
export const TREE_GAP = { col: 92, row: 22, top: 0, root: 56 };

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

// ── 正交四向（上下左右）平衡树布局（BEV-266）──────────────────────────────────
// 主题居中（坐标原点），顶层森林根按「渲染叶子数」均衡分到 右/左/上/下 四组：
//   · 右/左：水平展开（深度沿 ±x，兄弟沿 y），左组镜像。
//   · 上/下：旋转 90°（深度沿 ∓y，兄弟沿 x）；文字卡尺寸不变、仍横排，只有连线方向变竖。
// 分组 = 按 createdAt 顺序「首次适配 + 水平优先」：分支少时自动只用左右；新分支只塞进当前
//   最空的桶、已分配的不动（稳定优先于绝对均衡，对应锁定原则「稳定性 > 视觉平衡」）。
// React Flow 侧有 fitView，绝对坐标可为负 / 任意象限，自动框住。

/** 朝向：深度轴正方向。horizontal = right|left（深度沿 x）；否则 down|up（深度沿 y）。 */
export type Dir = 'right' | 'left' | 'down' | 'up';

/** 单分支在抽象 (main=深度 / cross=兄弟) frame 下的布局块。main 自 0（根在 main=0）。 */
export interface AbstractBlock {
  crossExtent: number;       // 沿 cross 轴的总跨度
  rootCross: number;         // 根节点沿 cross 的中心
  nodes: Array<{ id: string; main: number; cross: number; w: number; h: number }>;
  links: Array<[string, string]>;
}

/** 渲染叶子数（收起簇按 1 计，其子树不渲染不计）= 一个分支的视觉体量。 */
function renderedLeafCount(node: ClusterTreeNode, collapse: CollapseState): number {
  if (collapse.collapsedClusters.has(node.id) || node.children.length === 0) return 1;
  return node.children.reduce((s, c) => s + renderedLeafCount(c, collapse), 0);
}

/**
 * 顶层森林根按体量分四向。按 createdAt 顺序（forest 已排序）首次适配：每个根塞进当前体量
 * 最小的桶，平局按 右→左→下→上 优先（分支少时自动只用左右）。已分配的根不重排 → 新分支
 * 只追加、不打乱既有方向，保护空间记忆（稳定 > 绝对均衡）。
 * P1 预留：未来可在此并入语义亲和度（相似根偏向同方向）。
 */
export function partitionBranches(
  forest: ClusterTreeNode[],
  massOf: (n: ClusterTreeNode) => number,
): Record<Dir, ClusterTreeNode[]> {
  const order: Dir[] = ['right', 'left', 'down', 'up'];
  const horizontalOnly: Dir[] = ['right', 'left'];
  const groups: Record<Dir, ClusterTreeNode[]> = { right: [], left: [], down: [], up: [] };
  const load: Record<Dir, number> = { right: 0, left: 0, down: 0, up: 0 };
  for (const root of forest) {
    // 「深」分支（有子树）偏好水平向：深度横排更易读，且不会让画布竖向拔得过高。
    // 叶子分支可去任意方向，用于填满四向。
    const cands = root.children.length > 0 ? horizontalOnly : order;
    let best: Dir = cands[0];
    for (const d of cands) if (load[d] < load[best]) best = d; // 严格小于 → 平局保留更高优先
    groups[best].push(root);
    load[best] += Math.max(1, massOf(root));
  }
  return groups;
}

/** 抽象 frame 下的 tidy 子树布局（朝向无关，main=深度、cross=兄弟）。等价于原右展递归。
 *  BEV-273 群岛布局复用：岛内每个主题簇子树用 horizontal=true 排布、再竖向堆叠。 */
export function layoutBranchAbstract(
  node: ClusterTreeNode,
  mainStart: number,
  horizontal: boolean,
  collapse: CollapseState,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
): AbstractBlock {
  const collapsed = collapse.collapsedClusters.has(node.id);
  const sz = collapsed ? TREE_SIZE.cluster : boxSizeOf(node.id);
  const w = sz.w, h = sz.h;
  const mainSize = horizontal ? w : h;   // 深度方向占用
  const crossSize = horizontal ? h : w;  // 兄弟方向占用
  const id = cluNodeId(node.id);
  const children = collapsed ? [] : node.children;
  if (children.length === 0) {
    return { crossExtent: crossSize, rootCross: crossSize / 2, nodes: [{ id, main: mainStart, cross: 0, w, h }], links: [] };
  }
  const childMain = mainStart + mainSize + TREE_GAP.col;
  const blocks: Array<{ block: AbstractBlock; offset: number; childId: string }> = [];
  let cursor = 0;
  for (const ch of children) {
    const block = layoutBranchAbstract(ch, childMain, horizontal, collapse, boxSizeOf);
    blocks.push({ block, offset: cursor, childId: ch.id });
    cursor += block.crossExtent + TREE_GAP.row;
  }
  const childrenExtent = cursor - TREE_GAP.row;
  const first = blocks[0], last = blocks[blocks.length - 1];
  const center = (first.offset + first.block.rootCross + last.offset + last.block.rootCross) / 2;
  const topShift = Math.max(0, crossSize / 2 - center); // 父比子树「窄」时整体外推，父端不超带端
  const rootCross = center + topShift;
  const nodes = [{ id, main: mainStart, cross: rootCross - crossSize / 2, w, h }];
  const links: Array<[string, string]> = [];
  for (const { block, offset, childId } of blocks) {
    for (const n of block.nodes) nodes.push({ ...n, cross: n.cross + offset + topShift });
    links.push(...block.links);
    links.push([id, cluNodeId(childId)]);
  }
  const crossExtent = Math.max(childrenExtent + topShift, rootCross + crossSize / 2);
  return { crossExtent, rootCross, nodes, links };
}

export function buildForestLayout(
  forest: ClusterTreeNode[],
  collapse: CollapseState,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
): TreeLayout {
  const pos = new Map<string, PlacedBox>();
  const links: Array<[string, string]> = [];
  const topicW = TREE_SIZE.topic.w, topicH = TREE_SIZE.topic.h;

  // 主题居中于坐标原点（四向围绕其铺开；fitView 负责框住负坐标）
  pos.set(TOPIC_ID, { x: -topicW / 2, y: -topicH / 2, w: topicW, h: topicH });
  if (collapse.topicCollapsed || forest.length === 0) return { pos, links };

  const groups = partitionBranches(forest, n => renderedLeafCount(n, collapse));

  const placeGroup = (branches: ClusterTreeNode[], dir: Dir): void => {
    if (branches.length === 0) return;
    const horizontal = dir === 'right' || dir === 'left';
    const mainGap = (horizontal ? topicW / 2 : topicH / 2) + TREE_GAP.root; // 主题边 → 首层间隙（收紧）
    const blocks = branches.map(b => layoutBranchAbstract(b, 0, horizontal, collapse, boxSizeOf));
    const total = blocks.reduce((s, b) => s + b.crossExtent, 0) + TREE_GAP.row * (blocks.length - 1);
    let cursor = -total / 2; // 整组沿 cross 居中于原点
    branches.forEach((root, i) => {
      const blk = blocks[i];
      for (const n of blk.nodes) {
        const cross = cursor + n.cross;
        let x: number, y: number;
        if (dir === 'right')     { x = mainGap + n.main;        y = cross; }
        else if (dir === 'left') { x = -mainGap - n.main - n.w; y = cross; }
        else if (dir === 'down') { y = mainGap + n.main;        x = cross; }
        else /* up */            { y = -mainGap - n.main - n.h; x = cross; }
        pos.set(n.id, { x, y, w: n.w, h: n.h });
      }
      links.push(...blk.links);
      links.push([TOPIC_ID, cluNodeId(root.id)]);
      cursor += blk.crossExtent + TREE_GAP.row;
    });
  };

  (['right', 'left', 'down', 'up'] as Dir[]).forEach(d => placeGroup(groups[d], d));
  return { pos, links };
}
