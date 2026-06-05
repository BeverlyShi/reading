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

import type { CanvasNode } from '@/services/canvasService';

/** 只读节点的固定尺寸（与 CanvasNode 组件样式一致：w-28 + 单行高度估值） */
export const NODE_W = 112; // tailwind w-28 = 7rem = 112px
export const NODE_H = 34;
/** 包围盒内边距 */
export const CLUSTER_PADDING = 24;
/** 多簇兜底错位步长（仅对未摆放的新簇生效） */
export const STAGGER_STEP_X = 400;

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
 * 由簇内节点（相对坐标）计算 group 的包围盒尺寸与归一偏移。
 * 空簇返回一个最小盒。
 */
export function computeClusterBox(nodes: CanvasNode[]): ClusterBox {
  if (nodes.length === 0) {
    return { width: NODE_W + CLUSTER_PADDING * 2, height: NODE_H + CLUSTER_PADDING * 2, offsetX: 0, offsetY: 0 };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.positionX);
    minY = Math.min(minY, n.positionY);
    maxX = Math.max(maxX, n.positionX + NODE_W);
    maxY = Math.max(maxY, n.positionY + NODE_H);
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
 * 兜底摆放：对 position 仍为原点 (0,0) 的新簇按其在列表中的序号横向错开，
 * 已被 S2 落库过位置（非 0,0）的簇保持原位。仅用于显示，不落库。
 */
export function staggerPosition(
  cluster: { positionX: number; positionY: number },
  index: number,
): { x: number; y: number } {
  if (cluster.positionX !== 0 || cluster.positionY !== 0) {
    return { x: cluster.positionX, y: cluster.positionY };
  }
  return { x: index * STAGGER_STEP_X, y: 0 };
}
