/**
 * canvasSpine.ts — 岛内多级簇树形干支脉络布局（BEV-305）
 *
 * 纯函数、零副作用、无 DOM/React 依赖。对岛内树形簇做竖排布局：
 * - 深度缩进 34px/级
 * - 竖排，行距沿用 TREE_GAP.row (22px)
 * - 每个簇左侧一个圆形站点，父→子用贝塞尔连线
 * - collapsed 簇的子树完全隐藏，不参与坐标计算
 * - 计算隐藏的后代计数（用于「+N」徽章）
 */

import type { CanvasCluster } from '../../services/canvasService';
import { TREE_GAP } from './canvasTree';

/** 深度缩进量（像素/级） */
export const DEPTH_INDENT = 34;

/** 站点圆形直径 */
const STATION_DIAMETER = 22; // 一级站点
const STATION_DIAMETER_CHILD = 20; // 子级站点

/**
 * 站点垂直对齐上限：boxSizeOf 给的是「估算盒高」（卡片堆/展开卡可能远高于折叠态实际渲染高），
 * 站点若对齐估算盒中心会下坠到卡片下方。实际卡头/胶囊渲染高约 66px，
 * 故站点圆心 = min(盒高一半, 33)——小盒对齐真中心，大盒对齐头部中心。
 */
const STATION_ALIGN_MAX = 33;

export interface SpineLayout {
  /** 每个可见簇的相对坐标（左上角） */
  positions: Map<string, { x: number; y: number }>;
  /** 每个簇的站点圆心坐标（相对坐标系） */
  stations: Map<string, { x: number; y: number }>;
  /** 父→子连线对 [parentClusterId, childClusterId] */
  links: Array<[string, string]>;
  /** 折叠簇 → 被隐藏后代总数 */
  hiddenCounts: Map<string, number>;
  /** 整树相对包围盒 */
  bounds: { w: number; h: number };
}

/**
 * 计算岛内树形簇的干支脉络布局。
 *
 * @param topClusters 顶层簇列表（已排序）
 * @param childrenByParent Map<parentClusterId, children[]>
 * @param collapsedIds 已折叠的簇 id 集合
 * @param boxSizeOf 簇的尺寸估算函数
 * @returns SpineLayout
 */
export function layoutSpineTree(
  topClusters: CanvasCluster[],
  childrenByParent: Map<string, CanvasCluster[]>,
  collapsedIds: Set<string>,
  boxSizeOf: (clusterId: string) => { w: number; h: number },
): SpineLayout {
  const positions = new Map<string, { x: number; y: number }>();
  const stations = new Map<string, { x: number; y: number }>();
  const links: Array<[string, string]> = [];
  const hiddenCounts = new Map<string, number>();

  let cursor = 0; // 竖向游标

  // 递归布局函数：返回该簇及其子树占用的竖向高度
  const layoutSubtree = (
    cluster: CanvasCluster,
    depth: number,
    parentY?: number,
  ): number => {
    const x = depth * DEPTH_INDENT;
    const y = cursor;

    const box = boxSizeOf(cluster.id);
    positions.set(cluster.id, { x, y });

    // 站点圆心：在卡片左侧中央
    const stationDiameter = depth === 0 ? STATION_DIAMETER : STATION_DIAMETER_CHILD;
    const stationX = x - stationDiameter / 2 - 6; // 6px 左边距
    const stationY = y + Math.min(box.h / 2, STATION_ALIGN_MAX);
    stations.set(cluster.id, { x: stationX, y: stationY });

    // 从父连线到该簇
    if (parentY !== undefined) {
      links.push([cluster.parentClusterId!, cluster.id]);
    }

    cursor += box.h + TREE_GAP.row;

    const children = childrenByParent.get(cluster.id) ?? [];
    let hiddenDescendants = 0;

    if (collapsedIds.has(cluster.id)) {
      // 折叠：递归计算被隐藏的后代总数，但不布局
      hiddenDescendants = countHiddenDescendants(cluster.id, childrenByParent);
    } else if (children.length > 0) {
      // 展开：递归布局子簇
      for (const child of children) {
        layoutSubtree(child, depth + 1, y);
      }
    }

    if (hiddenDescendants > 0) {
      hiddenCounts.set(cluster.id, hiddenDescendants);
    }

    return cursor - y - TREE_GAP.row; // 减去最后一个 TREE_GAP.row
  };

  // 布局所有顶层簇
  for (const cluster of topClusters) {
    layoutSubtree(cluster, 0);
  }

  // 调整为相对坐标（从 0 开始）
  if (cursor > 0) {
    cursor -= TREE_GAP.row; // 移除最后的间隙
  }

  // 计算包围盒（最大宽度 = 各可见簇的 x + 宽度）
  let maxWidth = 0;
  for (const [id, pos] of positions) {
    maxWidth = Math.max(maxWidth, pos.x + boxSizeOf(id).w);
  }

  return {
    positions,
    stations,
    links,
    hiddenCounts,
    bounds: { w: maxWidth, h: cursor },
  };
}

/**
 * 计算被折叠簇的隐藏后代总数（包括直接子簇、孙簇等所有后代）。
 */
function countHiddenDescendants(
  clusterId: string,
  childrenByParent: Map<string, CanvasCluster[]>,
): number {
  let count = 0;
  const children = childrenByParent.get(clusterId) ?? [];
  for (const child of children) {
    count += 1 + countHiddenDescendants(child.id, childrenByParent);
  }
  return count;
}
