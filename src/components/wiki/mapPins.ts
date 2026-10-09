import type { GraphPoint } from '@/services/wiki/relationMapTypes';

type View = { x: number; y: number; scale: number };
type Rect = { x: number; y: number; width: number; height: number };

/** 指引签指向的目标：普通节点给坐标；主题给区域 rect（坐标取 rect 中心，屏外按整个 rect 判断） */
export interface PinTarget {
  id: string;
  point: GraphPoint;
  rect?: Rect;
  /** 签的估算宽度（标题 + 类型字 + 箭头），用来把签夹在视口里、判断同边重叠 */
  width: number;
}

export interface MapPin {
  id: string;
  left: number;
  top: number;
  width: number;
  edge: 'top' | 'right' | 'bottom' | 'left';
  /** 从视口中心指向目标的角度（度，0 = 正右，顺时针） */
  angle: number;
}

export const PIN_HEIGHT = 28;
const PIN_LIMIT = 5;
/** 节点点位离视口边多近就算屏外 */
const NODE_INSET = 12;
/** 签贴着视口边内缩多少 */
const EDGE_INSET = 10;
/** 同一条边上重叠时沿边错开的步长 */
const STAGGER = 32;

/** 估算签宽：12px 字，汉字按 12、其他按 7；标题最多约 10 个汉字宽 */
export function estimatePinWidth(title: string, typeLabel: string): number {
  const textWidth = (text: string) => [...text].reduce((sum, char) => sum + (/[⺀-￿]/.test(char) ? 12 : 7), 0);
  // 左右内边距 10 + 箭头 12 + 两处间距 4
  return Math.ceil(20 + 12 + 8 + Math.min(120, textWidth(title)) + textWidth(typeLabel));
}

/**
 * 屏外邻居的指引签：只给完全跑出视口的目标出签，按离视口中心由近到远最多取 5 个；
 * 签落在「视口中心 → 目标」射线与视口（内缩 10px）的交点上，整体夹在视口内，同边重叠时沿边错开。
 */
export function offscreenPins(targets: PinTarget[], view: View, size: { width: number; height: number }): MapPin[] {
  const { width: W, height: H } = size;
  if (W <= 2 * EDGE_INSET + PIN_HEIGHT || H <= 2 * EDGE_INSET + PIN_HEIGHT) return [];
  const cx = W / 2, cy = H / 2;
  const toScreen = (p: GraphPoint) => ({ x: p.x * view.scale + view.x, y: p.y * view.scale + view.y });
  const outside = targets.flatMap(target => {
    const p = toScreen(target.point);
    if (target.rect) {
      const left = target.rect.x * view.scale + view.x, top = target.rect.y * view.scale + view.y;
      const right = left + target.rect.width * view.scale, bottom = top + target.rect.height * view.scale;
      if (right > 0 && left < W && bottom > 0 && top < H) return [];
    } else if (p.x >= NODE_INSET && p.x <= W - NODE_INSET && p.y >= NODE_INSET && p.y <= H - NODE_INSET) return [];
    const dx = p.x - cx, dy = p.y - cy;
    if (!dx && !dy) return [];
    return [{ target, dx, dy, distance: Math.hypot(dx, dy) }];
  }).sort((a, b) => a.distance - b.distance).slice(0, PIN_LIMIT);

  const placed: MapPin[] = [];
  for (const { target, dx, dy } of outside) {
    const halfW = cx - EDGE_INSET, halfH = cy - EDGE_INSET;
    const tx = dx ? halfW / Math.abs(dx) : Infinity, ty = dy ? halfH / Math.abs(dy) : Infinity;
    const t = Math.min(tx, ty);
    const edge: MapPin['edge'] = tx <= ty ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top');
    const hit = { x: cx + dx * t, y: cy + dy * t };
    const width = Math.min(target.width, W - 2 * EDGE_INSET);
    const clampLeft = (left: number) => Math.max(EDGE_INSET, Math.min(left, W - EDGE_INSET - width));
    const clampTop = (top: number) => Math.max(EDGE_INSET, Math.min(top, H - EDGE_INSET - PIN_HEIGHT));
    // 签贴在边上：左右边签的外沿贴边，上下边同理；沿边方向以交点居中
    let left = edge === 'left' ? EDGE_INSET : edge === 'right' ? W - EDGE_INSET - width : clampLeft(hit.x - width / 2);
    let top = edge === 'top' ? EDGE_INSET : edge === 'bottom' ? H - EDGE_INSET - PIN_HEIGHT : clampTop(hit.y - PIN_HEIGHT / 2);
    const along = edge === 'left' || edge === 'right' ? 'y' : 'x';
    const overlaps = (l: number, tp: number) => placed.some(pin => pin.edge === edge
      && l < pin.left + pin.width && pin.left < l + width && tp < pin.top + PIN_HEIGHT && pin.top < tp + PIN_HEIGHT);
    // 先往正方向一步步错开，顶到头再往反方向找；都找不到就叠着放
    if (overlaps(left, top)) {
      const start = along === 'y' ? top : left;
      const clamp = along === 'y' ? clampTop : clampLeft;
      const limit = Math.ceil((along === 'y' ? H : W) / STAGGER);
      let found: number | null = null;
      for (const sign of [1, -1]) {
        for (let step = 1; step <= limit && found === null; step++) {
          const next = start + sign * step * STAGGER;
          if (clamp(next) !== next) break;
          if (!(along === 'y' ? overlaps(left, next) : overlaps(next, top))) found = next;
        }
        if (found !== null) break;
      }
      if (found !== null) { if (along === 'y') top = found; else left = found; }
    }
    placed.push({ id: target.id, left, top, width, edge, angle: Math.atan2(dy, dx) * 180 / Math.PI });
  }
  return placed;
}
