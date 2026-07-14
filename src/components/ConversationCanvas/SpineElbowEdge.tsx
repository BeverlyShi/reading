/**
 * SpineElbowEdge — 树形干支脉络的「电梯井」elbow 曲线（BEV-305 v2）
 *
 * 父→子支线边用 elbow 路径替代 bezier：
 * - 从父站点底部垂直落下
 * - 到子站点所在行高度再水平拐进圆点左侧
 * - 同一父的多条子线共用垂直干道，不交叉
 *
 * 路径公式（从原型定稿）：M sx,sy C sx,(sy+ty)/2 sx,ty tx,ty
 *   (sx,sy) = sourceX/sourceY（父站点下方 handle）
 *   (tx,ty) = targetX/targetY（子站点左侧 handle）
 */

import type { EdgeProps } from '@xyflow/react';
import { BaseEdge } from '@xyflow/react';

export function SpineElbowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  style,
  markerEnd,
}: EdgeProps) {
  // 电梯井 elbow 路径：垂直 → 水平
  const path = `M ${sourceX},${sourceY} C ${sourceX},${(sourceY + targetY) / 2} ${sourceX},${targetY} ${targetX},${targetY}`;

  return <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />;
}
