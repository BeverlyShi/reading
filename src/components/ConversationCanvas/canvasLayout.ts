/**
 * canvasLayout.ts — 对话驱动画布（C2-S1 BEV-122）布局工具
 *
 * 簇 = React Flow group 父节点（浅色背景包围盒）；
 * 簇内节点 = child 节点，position 为相对簇原点的偏移（C1 写库时已按网格生成）。
 * 本文件负责：① 由子节点 bbox 算 group 的尺寸/原点偏移；② 多簇兜底错位。
 *
 * 注：真实"避让已有簇 bbox 的自动摆放"在 S2（BEV-123）。本期仅对位置仍为
 * 原点 (0,0) 的新簇做确定性 stagger，避免多簇全叠在一起（评审方案 A）。
 */

import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

/** 旧（迁移前）小标签节点的固定尺寸（CanvasNode 回退渲染：w-28 + 单行高度估值） */
export const NODE_W = 112; // tailwind w-28 = 7rem = 112px
export const NODE_H = 34;
/** 包围盒内边距 */
export const CLUSTER_PADDING = 24;

// 富卡片折叠态尺寸常量（与 CanvasNode 富卡片样式对齐；原型 .node 250 / .node.concept 262）
const CARD_W_CONCEPT = 262;
const CARD_W_POINT = 230;
const CARD_HEAD = 38;    // 标题行高度
const CARD_LINE = 18;    // 摘要每行高度
const CARD_PAD = 16;     // 卡片上下留白
const CARD_CHAR_PX = 13; // 中文字宽估值
const MAX_SUMMARY_LINES = 3;
/** 多簇兜底竖向错位步长（仅对未摆放的新簇生效，过渡用） */
export const STAGGER_STEP_Y = 220;
/** 自动摆放时簇与簇之间的竖向间距 */
export const CLUSTER_GAP_Y = 40;

export interface ClusterBox {
  /** group 节点尺寸 */
  width: number;
  height: number;
  /**
   * 子节点相对 group 的偏移修正：C1 写的相对坐标可能含负值或从非 0 起，
   * 这里把最小角归一到 padding，保证节点不溢出包围盒左/上边。
   */
  offsetX: number;
  offsetY: number;
}

/**
 * 折叠态尺寸估算（决策 A）：富节点按 role + summary 文本长度估算折叠卡片宽高；
 * 旧（detail===null）节点回退小标签固定尺寸。布局只吃折叠态尺寸——展开后实测高度
 * 由 RF 自行测量、与本估算无关（保住「浮起不挤位」）。本函数是 S4（BEV-131）布局输入契约。
 */
export function estimateCollapsedSize(node: CanvasNode): { w: number; h: number } {
  if (!node.detail) return { w: NODE_W, h: NODE_H };
  const w = node.detail.role === 'concept' ? CARD_W_CONCEPT : CARD_W_POINT;
  const summary = node.detail.summary ?? '';
  const charsPerLine = Math.max(1, Math.floor((w - 26) / CARD_CHAR_PX));
  const lines = Math.min(MAX_SUMMARY_LINES, Math.max(1, Math.ceil(summary.length / charsPerLine)));
  const h = CARD_HEAD + lines * CARD_LINE + CARD_PAD;
  return { w, h };
}

/**
 * 由簇内节点（相对坐标）计算 group 的包围盒尺寸与归一偏移。
 * 节点尺寸按折叠态估算（estimateCollapsedSize），富卡片远大于旧小标签。
 * 空簇返回一个最小盒。
 */
export function computeClusterBox(nodes: CanvasNode[]): ClusterBox {
  if (nodes.length === 0) {
    return { width: NODE_W + CLUSTER_PADDING * 2, height: NODE_H + CLUSTER_PADDING * 2, offsetX: 0, offsetY: 0 };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const { w, h } = estimateCollapsedSize(n);
    minX = Math.min(minX, n.positionX);
    minY = Math.min(minY, n.positionY);
    maxX = Math.max(maxX, n.positionX + w);
    maxY = Math.max(maxY, n.positionY + h);
  }
  return {
    width: maxX - minX + CLUSTER_PADDING * 2,
    height: maxY - minY + CLUSTER_PADDING * 2,
    // 把最小角平移到 (padding, padding)
    offsetX: CLUSTER_PADDING - minX,
    offsetY: CLUSTER_PADDING - minY,
  };
}

/**
 * 兜底错位（过渡用）：自动摆放（computeAutoPlacement）落库前的那一帧，
 * 对仍在原点且未锁定的新簇按序号竖向错开，避免多簇全叠在 (0,0)。
 * 已摆放（locked 或非原点）的簇保持其落库位置。
 */
export function staggerPosition(
  cluster: { positionX: number; positionY: number; positionLocked: boolean },
  index: number,
): { x: number; y: number } {
  if (cluster.positionLocked || cluster.positionX !== 0 || cluster.positionY !== 0) {
    return { x: cluster.positionX, y: cluster.positionY };
  }
  return { x: 0, y: index * STAGGER_STEP_Y };
}

/**
 * 自动摆放：对仍在原点 (0,0) 且未锁定的新簇，竖向堆叠到已落位簇的下方，
 * 互不重叠。返回需落库的 clusterId → 位置（簇原点坐标）。
 * 真实落库由调用方用 updateClusterPosition(locked=true) 完成。
 */
export function computeAutoPlacement(
  clusters: CanvasCluster[],
  nodesByCluster: Map<string, CanvasNode[]>,
): Map<string, { x: number; y: number }> {
  const isUnplaced = (c: CanvasCluster) => !c.positionLocked && c.positionX === 0 && c.positionY === 0;

  // 已落位簇决定当前竖向占用的最低边
  let cursorY = 0;
  for (const c of clusters) {
    if (isUnplaced(c)) continue;
    const box = computeClusterBox(nodesByCluster.get(c.id) ?? []);
    cursorY = Math.max(cursorY, c.positionY + box.height + CLUSTER_GAP_Y);
  }

  const result = new Map<string, { x: number; y: number }>();
  const unplaced = clusters.filter(isUnplaced).sort((a, b) => a.createdAt - b.createdAt);
  for (const c of unplaced) {
    const box = computeClusterBox(nodesByCluster.get(c.id) ?? []);
    result.set(c.id, { x: 0, y: cursorY });
    cursorY += box.height + CLUSTER_GAP_Y;
  }
  return result;
}
