/**
 * canvasSpine.ts — 岛内多级簇树形干支脉络布局（BEV-305）
 *
 * 纯函数、零副作用、无 DOM/React 依赖。对岛内树形簇做竖排布局：
 * - 站点列（左侧，宽 STATION_COL = 32px）：22px 站点 + 10px 与卡间距
 * - 卡片列：x = STATION_COL + depth * DEPTH_INDENT，右边缘对齐
 * - 竖排，行距分层：顶层簇间 10px，子簇间 8px
 * - 每个簇左侧一个圆形站点，父→子用贝塞尔连线
 * - collapsed 簇的子树完全隐藏，不参与坐标计算
 * - 计算隐藏的后代计数（用于「+N」徽章）
 * - 宽度按深度收窄：w = max(box.w - depth*DEPTH_INDENT, 220)，右边缘对齐
 */

import type { CanvasCluster } from '../../services/canvasService';

/** 站点列宽度（22px 站点 + 10px 与卡间距） */
export const STATION_COL = 32;

/** 深度缩进量（像素/级） */
export const DEPTH_INDENT = 38;

/** 顶层簇间行距 */
const SPINE_GAP_TOP = 10;
/** 子簇间行距 */
const SPINE_GAP_CHILD = 8;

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
  /** 每个簇的有效宽度（按深度收窄：max(box.w - depth*DEPTH_INDENT, 220)） */
  widths: Map<string, number>;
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
  const widths = new Map<string, number>();
  const links: Array<[string, string]> = [];
  const hiddenCounts = new Map<string, number>();

  let cursor = 0; // 竖向游标
  let lastGap = 0; // 最后一行的间距（用于最后调整）

  // 递归布局函数：返回该簇及其子树占用的竖向高度
  const layoutSubtree = (
    cluster: CanvasCluster,
    depth: number,
    parentY?: number,
  ): number => {
    const x = STATION_COL + depth * DEPTH_INDENT;
    const y = cursor;

    const box = boxSizeOf(cluster.id);
    // 宽度按深度收窄（pill 右边缘对齐）
    const effectiveWidth = Math.max(box.w - depth * DEPTH_INDENT, 220);
    widths.set(cluster.id, effectiveWidth);
    positions.set(cluster.id, { x, y });

    // 站点圆心：各深度站点都居中在自己那格 22px 列轴上（x = depth*DEPTH_INDENT + 11）
    const stationX = depth * DEPTH_INDENT + 11; // 11 = 22/2（站点直径的一半）
    const stationY = y + Math.min(box.h / 2, STATION_ALIGN_MAX);
    stations.set(cluster.id, { x: stationX, y: stationY });

    // 从父连线到该簇
    if (parentY !== undefined) {
      links.push([cluster.parentClusterId!, cluster.id]);
    }

    // 行距分层：顶层簇间 10px，子簇间 8px
    const gap = depth === 0 ? SPINE_GAP_TOP : SPINE_GAP_CHILD;
    cursor += box.h + gap;
    lastGap = gap; // 记下最后一行的间距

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

    return cursor - y - gap; // 减去最后的间隙
  };

  // 布局所有顶层簇
  for (const cluster of topClusters) {
    layoutSubtree(cluster, 0);
  }

  // 调整为相对坐标（从 0 开始）——去掉最后一行的间距
  if (cursor > 0) {
    cursor -= lastGap; // 移除最后一行的实际间隙（而非固定顶层间距）
  }

  // 计算包围盒（最大宽度 = 各可见簇的 x + 有效宽度）
  let maxWidth = 0;
  for (const [id, pos] of positions) {
    const width = widths.get(id) ?? boxSizeOf(id).w;
    maxWidth = Math.max(maxWidth, pos.x + width);
  }

  return {
    positions,
    stations,
    widths,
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
