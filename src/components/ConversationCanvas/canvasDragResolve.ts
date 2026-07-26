/**
 * canvasDragResolve.ts — 卡片拖动落点判定纯逻辑（零副作用、可单测）
 *
 * 输入：指针位置、坐标系信息、拖动源上下文
 * 输出：落点类型（插入前/后、成为子级、提升到岛顶层、禁区等）+ 插入线几何
 *
 * 依赖参数注入：无 React、无 @xyflow/react、无任何副作用。
 */

/**
 * 拖动源的几何约束（调用方从 islandLayout 换算好）。
 * 全部坐标：flow 坐标系（画布原点）。
 */
export interface DragGeometry {
  /** 岛的矩形集（岛底板盒子边界；单簇游离卡的隐形岛也在此） */
  islands: Array<{ id: string; x: number; y: number; w: number; h: number }>;
  /** 可作为落点的簇卡矩形（含卡头实测/估算高度） */
  cardRects: Map<string, { x: number; y: number; w: number; h: number }>;
  /** 子树块矩形（簇 id → 覆盖其自身+全部可见后代卡的包围盒；折叠时=自身卡矩形） */
  subtreeRects: Map<string, { x: number; y: number; w: number; h: number }>;
}

/**
 * 拖动源上下文（判定禁区用）。
 */
export interface DragContext {
  srcClusterId: string;
  srcIsSoloIsland: boolean;           // 游离卡（单簇岛）拖动
  subtreeIds: Set<string>;            // 拖动簇自身+全部后代 id
  sourceIslandId?: string;            // 拖动源所属岛（single island 用）
}

/**
 * 落点判定结果（多态）。
 */
export type DropTarget =
  | { kind: 'child'; targetClusterId: string }
  | {
      kind: 'insert';
      targetClusterId: string;
      position: 'before' | 'after';
      // 插入线几何（flow 坐标）：after 且目标子树展开时取子树块底缘
      lineY: number;
      lineX: number;
      lineW: number;
    }
  | { kind: 'promote'; targetIslandId: string }
  | { kind: 'blank' }                  // 仅 srcIsSoloIsland 时有效
  | { kind: 'eject' }                  // 岛内普通簇拖出岛盒子落画布空白 → 弹出成独立岛（子树跟随）
  | { kind: 'forbidden' }              // 目标是拖动簇自身或其子树成员
  | { kind: 'none' };                  // 指针非法等无事发生

/**
 * 判定指针落在卡片的哪一区间（上 25% / 中 50% / 下 25%）。
 */
function getCardBand(pointer: number, cardY: number, cardH: number): 'before' | 'child' | 'after' {
  const relPos = pointer - cardY;
  if (relPos < cardH * 0.25) return 'before';
  if (relPos < cardH * 0.75) return 'child';
  return 'after';
}

/**
 * 点是否在矩形内（含边界）。
 */
function pointInRect(px: number, py: number, rect: { x: number; y: number; w: number; h: number }): boolean {
  return (
    Number.isFinite(px) &&
    Number.isFinite(py) &&
    px >= rect.x &&
    px <= rect.x + rect.w &&
    py >= rect.y &&
    py <= rect.y + rect.h
  );
}

/**
 * 矩形面积（简化比较用）。
 */
function rectArea(rect: { w: number; h: number }): number {
  return rect.w * rect.h;
}

/**
 * 判定指针落在哪个岛（返回第一个匹配的岛 id）。
 */
function findIsland(pointer: { x: number; y: number }, islands: DragGeometry['islands']): string | null {
  for (const island of islands) {
    if (pointInRect(pointer.x, pointer.y, island)) {
      return island.id;
    }
  }
  return null;
}

/**
 * 判定指针命中哪个卡（多个命中取面积最小者——嵌套时子卡优先）。
 * 返回 { clusterId, band }。
 */
function findCard(
  pointer: { x: number; y: number },
  cardRects: DragGeometry['cardRects'],
): { clusterId: string; band: 'before' | 'child' | 'after' } | null {
  let bestMatch: { clusterId: string; area: number; band: 'before' | 'child' | 'after' } | null = null;

  for (const [clusterId, rect] of cardRects) {
    if (pointInRect(pointer.x, pointer.y, rect)) {
      const area = rectArea(rect);
      if (!bestMatch || area < bestMatch.area) {
        const band = getCardBand(pointer.y, rect.y, rect.h);
        bestMatch = { clusterId, area, band };
      }
    }
  }

  return bestMatch ? { clusterId: bestMatch.clusterId, band: bestMatch.band } : null;
}

/**
 * 核心落点判定函数。
 *
 * 命中优先级：
 * 1. 先判卡（cardRects）→ 2. 再判岛（islands）→ 3. 最后判空白（画布）
 *
 * 卡命中后按相对位置分三带：
 * - before (y < 25%)：插到目标前
 * - child (25% ≤ y < 75%)：成为目标子级
 * - after (y ≥ 75%)：插到目标后
 *
 * after 的线 Y 坐标用 subtreeRects 底缘（若目标子树展开），否则用卡矩形底缘；
 * before 的线 Y 用卡矩形顶缘。
 *
 * 禁区：目标卡∈ ctx.subtreeIds → forbidden。
 *
 * 岛命中时：
 * - 源是单簇岛且命中自己 → blank（等价移动，由调用方处理）
 * - 否则 → promote（提为该岛顶层末尾）
 *
 * @returns 落点类型 + 几何信息
 */
export function resolveDropTarget(
  pointer: { x: number; y: number },
  geom: DragGeometry,
  ctx: DragContext,
): DropTarget {
  // 防御指针非法
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
    return { kind: 'none' };
  }

  // 1. 卡优先判定
  const cardHit = findCard(pointer, geom.cardRects);
  if (cardHit) {
    const { clusterId, band } = cardHit;

    // 源是单簇岛且命中的是它自己 → blank（等价移动）
    if (ctx.srcIsSoloIsland && clusterId === ctx.srcClusterId) {
      return { kind: 'blank' };
    }

    // 检查禁区：卡是拖动簇自身或其后代 → forbidden
    if (ctx.subtreeIds.has(clusterId)) {
      return { kind: 'forbidden' };
    }

    if (band === 'child') {
      return { kind: 'child', targetClusterId: clusterId };
    }

    // before / after 情况：计算插入线
    const cardRect = geom.cardRects.get(clusterId)!;
    let lineY: number;

    if (band === 'after') {
      // 优先用子树块底缘（若有），否则用卡矩形底缘
      const subtreeRect = geom.subtreeRects.get(clusterId);
      lineY = subtreeRect ? subtreeRect.y + subtreeRect.h : cardRect.y + cardRect.h;
    } else {
      // before: 用卡矩形顶缘
      lineY = cardRect.y;
    }

    // 防御线 Y 非法
    if (!Number.isFinite(lineY)) {
      // 降级为无线的 insert
      return { kind: 'insert', targetClusterId: clusterId, position: band, lineY: 0, lineX: 0, lineW: 0 };
    }

    return {
      kind: 'insert',
      targetClusterId: clusterId,
      position: band,
      lineY,
      lineX: cardRect.x,
      lineW: cardRect.w,
    };
  }

  // 2. 岛判定
  const islandId = findIsland(pointer, geom.islands);
  if (islandId) {
    // 源是单簇岛且命中自己 → blank
    if (ctx.srcIsSoloIsland && islandId === ctx.sourceIslandId) {
      return { kind: 'blank' };
    }
    // 否则 → promote
    return { kind: 'promote', targetIslandId: islandId };
  }

  // 3. 空白判定（指针在所有卡/岛之外 = 拖出了岛盒子）
  // 游离卡 → blank（等价移动）；岛内普通簇 → eject（弹出成独立岛，子树跟随）
  return ctx.srcIsSoloIsland ? { kind: 'blank' } : { kind: 'eject' };
}

/**
 * 生成整棵子树的后代数文案（不含源簇自己）。
 *
 * @param descendantCount 子树后代总数（subtreeIds.size - 1）
 */
export function ghostSubtreeText(descendantCount: number): string {
  return descendantCount > 0 ? `含 ${descendantCount} 个子级` : '';
}

/**
 * 生成幽灵徽章主文案（无反馈则空字符串）。
 *
 * @param target 落点判定结果
 */
export function ghostBadgeText(target: DropTarget): string {
  switch (target.kind) {
    case 'child':
      return '成为子级';
    case 'insert':
      return target.position === 'before' ? '排到此处' : '排到此处';
    case 'promote':
      return '提为顶层';
    case 'blank':
      return '移动';
    case 'eject':
      return '移出分组';
    case 'forbidden':
    case 'none':
      return '';
  }
}

// 辅助导出，供调用方使用
export function contextFromSubtree(
  srcClusterId: string,
  srcIsSoloIsland: boolean,
  subtreeIds: Set<string>,
  sourceIslandId?: string,
): DragContext {
  return {
    srcClusterId,
    srcIsSoloIsland,
    subtreeIds,
    sourceIslandId,
  };
}
