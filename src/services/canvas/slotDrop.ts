/**
 * slotDrop.ts — 卡片落点的几何裁决（画布布局模板 · 批 3）
 *
 * 拖一张卡片松手时只有三种结局：还在原槽里（记一段槽内偏移）、落进另一个空槽（入槽 / 换槽）、
 * 被拖离区域太远（脱槽变自由卡）。这三件事全是**盒子与点的算术**，与 React Flow、DOM、store
 * 都没关系，所以整段抽在这里：画布只负责把「此刻的区域盒子与槽位盒子」喂进来。
 *
 * 坐标口径：region 的 x/y 是画布绝对坐标，槽位盒子相对区域左上角（跟 layout 的 placement 同源）。
 */

/** 一个槽位的盒子。filled=槽里已经有卡，落点判定一律跳过（含拖动中的那张卡自己的槽）。 */
export interface DropSlotBox {
  slotId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  filled: boolean;
}

/** 一块区域的盒子 + 它此刻的槽位。w/h 取骨架尺寸，不含右侧图例栏（图例里没有槽位）。 */
export interface DropRegionBox {
  regionId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  slots: DropSlotBox[];
}

export interface SlotHit {
  regionId: string;
  slotId: string;
}

/** 卡片中心离区域边界超过这么多才算「拖出去了」——手一抖就脱槽太容易误伤 */
export const DETACH_THRESHOLD = 60;
/** 区域边界外这一圈也算「还在这块区域上」，贴边的槽位才够得着 */
const REGION_HIT_PAD = 20;

/**
 * 卡片中心落在哪块区域的哪个空槽里。多块区域重叠时取先命中的那块（区域本就不该叠着放）。
 */
export function hitEmptySlot(regions: DropRegionBox[], point: { x: number; y: number }): SlotHit | null {
  for (const region of regions) {
    const lx = point.x - region.x;
    const ly = point.y - region.y;
    if (lx < -REGION_HIT_PAD || ly < -REGION_HIT_PAD
      || lx > region.w + REGION_HIT_PAD || ly > region.h + REGION_HIT_PAD) continue;
    for (const slot of region.slots) {
      if (slot.filled) continue;
      if (lx >= slot.x && lx <= slot.x + slot.w && ly >= slot.y && ly <= slot.y + slot.h) {
        return { regionId: region.regionId, slotId: slot.slotId };
      }
    }
  }
  return null;
}

/**
 * 槽内卡片松手时：还算在这块区域里（记偏移、不弹回），还是已经脱槽（写回绝对坐标变自由卡）。
 *
 * @param region    区域自身的宽高
 * @param rel       卡片左上角相对区域的位置
 * @param placement 槽位盒子（只用宽高算卡片中心；卡片尺寸就是 layout 给的槽位尺寸）
 */
export function classifyDrop(
  region: { w: number; h: number },
  rel: { x: number; y: number },
  placement: { w: number; h: number },
  threshold: number = DETACH_THRESHOLD,
): 'stay' | 'detach' {
  const cx = rel.x + placement.w / 2;
  const cy = rel.y + placement.h / 2;
  const out = Math.max(-cx, cx - region.w, -cy, cy - region.h);
  return out > threshold ? 'detach' : 'stay';
}

/** 两次命中是不是同一个槽（拖动中只在真的换了目标时才动高亮）。 */
export function sameSlotHit(a: SlotHit | null, b: SlotHit | null): boolean {
  if (!a || !b) return a === b;
  return a.regionId === b.regionId && a.slotId === b.slotId;
}
