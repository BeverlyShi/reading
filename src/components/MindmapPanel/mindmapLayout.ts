import { hierarchy, tree } from 'd3-hierarchy';
import type { HierarchyPointNode } from 'd3-hierarchy';

/** 布局计算只依赖这几个字段，新旧两套节点类型均满足 */
export interface BaseNode {
  id: string;
  parentId: string | null;
  label: string;
  isDeleted: boolean;
  sortOrder: number;
  isLocked: boolean;
}

export interface TreeNodeDatum {
  raw: BaseNode;
}

export type LayoutNode = HierarchyPointNode<TreeNodeDatum>;

export interface LayoutResult {
  nodes: LayoutNode[];
  links: { source: LayoutNode; target: LayoutNode }[];
  treeWidth: number;
  treeHeight: number;
  root: LayoutNode;
  direction: 'top-down' | 'left-right';
}

export interface LayoutOptions {
  containerWidth?: number;
  containerHeight?: number;
  nodeWidth?: number;
  nodeHeight?: number;
  levelHeight?: number;
  siblingGap?: number;
  direction?: 'top-down' | 'left-right';
}

export function flatToHierarchy(
  nodes: BaseNode[],
  collapsedIds: Set<string>,
): ReturnType<typeof hierarchy<TreeNodeDatum>> | null {
  const visible = nodes.filter(n => !n.isDeleted);
  if (visible.length === 0) return null;

  const childrenMap = new Map<string | null, BaseNode[]>();
  for (const n of visible) {
    const key = n.parentId ?? null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(n);
  }

  // Sort all sibling groups by sortOrder
  for (const siblings of childrenMap.values()) {
    siblings.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  // Find root node
  const rootCandidates = childrenMap.get(null) ?? [];
  const rootNode =
    rootCandidates.find(n => (n as any).nodeType === 'root' || (n as any).nodeType === 'core_claim') ??
    rootCandidates[0] ??
    visible[0];

  function buildDatum(node: BaseNode): TreeNodeDatum & { children?: (TreeNodeDatum & { children?: any })[] } {
    const children = collapsedIds.has(node.id)
      ? undefined
      : (childrenMap.get(node.id) ?? []).map(buildDatum);
    return { raw: node, ...(children && children.length > 0 ? { children } : {}) };
  }

  return hierarchy<TreeNodeDatum>(
    buildDatum(rootNode) as TreeNodeDatum,
    (d: any) => d.children,
  );
}

export function computeLayout(
  root: ReturnType<typeof hierarchy<TreeNodeDatum>>,
  options: LayoutOptions = {},
): LayoutResult {
  const {
    containerWidth  = 340,
    containerHeight = 600,
    nodeWidth       = 150,
    nodeHeight      = 36,
    levelHeight     = 56,
    siblingGap      = 12,
    direction       = 'top-down',
  } = options;

  // For left-right: d3.x (sibling axis) → SVG y; d3.y (depth axis) → SVG x.
  // Use nodeSize that produces compact vertical sibling spacing and generous horizontal depth spacing.
  const treeLayout = direction === 'left-right'
    ? tree<TreeNodeDatum>().nodeSize([nodeHeight + siblingGap, nodeWidth + 40])
    : tree<TreeNodeDatum>().nodeSize([nodeWidth + siblingGap, levelHeight]);

  const layoutRoot = treeLayout(root) as LayoutNode;
  const allNodes   = layoutRoot.descendants() as LayoutNode[];
  const links      = layoutRoot.links() as { source: LayoutNode; target: LayoutNode }[];

  if (direction === 'left-right') {
    // Swap axes: depth axis becomes horizontal (x), sibling axis becomes vertical (y).
    // Root starts with a left margin so it isn't clipped at x=0.
    const LEFT_MARGIN = nodeWidth / 2 + 20;
    const offsetY     = containerHeight / 2 - layoutRoot.x;
    for (const n of allNodes) {
      const svgX = n.y + LEFT_MARGIN;  // d3 depth axis → SVG horizontal, with margin
      const svgY = n.x + offsetY;      // d3 sibling axis → SVG vertical, root centered
      n.x = svgX;
      n.y = svgY;
    }
    const xs = allNodes.map(n => n.x);
    const ys = allNodes.map(n => n.y);
    const treeWidth  = Math.max(containerWidth,  Math.max(...xs) + nodeWidth / 2 + 20);
    const treeHeight = Math.max(containerHeight, Math.max(...ys) - Math.min(...ys) + nodeHeight + 40);
    return { nodes: allNodes, links, treeWidth, treeHeight, root: layoutRoot, direction };
  }

  // top-down: center root horizontally within containerWidth
  const offsetX = containerWidth / 2 - layoutRoot.x;
  for (const n of allNodes) {
    n.x += offsetX;
  }
  const xs       = allNodes.map(n => n.x);
  const xMin     = Math.min(...xs);
  const xMax     = Math.max(...xs);
  const maxDepth = Math.max(...allNodes.map(n => n.depth));
  const treeWidth  = Math.max(containerWidth, xMax - xMin + nodeWidth);
  const treeHeight = maxDepth * levelHeight + nodeHeight + 40;
  return { nodes: allNodes, links, treeWidth, treeHeight, root: layoutRoot, direction };
}
