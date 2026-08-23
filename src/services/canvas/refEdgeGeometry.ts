/**
 * canvas/refEdgeGeometry.ts — 引用连线的端点几何（卡片引用与关联卡 · 批 3）
 *
 * 引用连线是 floating edge：两端不挂在固定的 handle 上，而是按两张卡此刻的矩形现算「离得
 * 最近的那两条边的中点」。这段算术单独抽出来是因为它是唯一会算错的地方——React Flow 的
 * 边渲染在 jsdom 里跑不动，但左右 / 右左 / 上下三种朝向的判定可以直接测。
 *
 * 同 slotDrop.ts：纯函数，不碰 RF 也不碰 DOM，连 `Position` 枚举都不引（返回小写字面量，
 * 由边组件那侧映射回枚举）。
 */

/** 连接点落在矩形的哪条边上（与 RF 的 `Position` 同字面量） */
export type RefAnchorSide = 'left' | 'right' | 'top' | 'bottom';

export interface RefRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RefAnchors {
  sourceX: number;
  sourceY: number;
  sourceSide: RefAnchorSide;
  targetX: number;
  targetY: number;
  targetSide: RefAnchorSide;
}

/**
 * 两张卡的连接点：水平方向分得开就走左右两侧（画面上最自然的读法「从这里指到那里」），
 * 水平投影重叠时才退化成上下边——那种摆位下走侧边会绕出一条压在卡面上的弧。
 */
export function computeRefAnchors(source: RefRect, target: RefRect): RefAnchors {
  const srcCx = source.x + source.width / 2;
  const srcCy = source.y + source.height / 2;
  const tgtCx = target.x + target.width / 2;
  const tgtCy = target.y + target.height / 2;

  if (target.x >= source.x + source.width) {
    return {
      sourceX: source.x + source.width, sourceY: srcCy, sourceSide: 'right',
      targetX: target.x, targetY: tgtCy, targetSide: 'left',
    };
  }
  if (target.x + target.width <= source.x) {
    return {
      sourceX: source.x, sourceY: srcCy, sourceSide: 'left',
      targetX: target.x + target.width, targetY: tgtCy, targetSide: 'right',
    };
  }
  if (tgtCy >= srcCy) {
    return {
      sourceX: srcCx, sourceY: source.y + source.height, sourceSide: 'bottom',
      targetX: tgtCx, targetY: target.y, targetSide: 'top',
    };
  }
  return {
    sourceX: srcCx, sourceY: source.y, sourceSide: 'top',
    targetX: tgtCx, targetY: target.y + target.height, targetSide: 'bottom',
  };
}
