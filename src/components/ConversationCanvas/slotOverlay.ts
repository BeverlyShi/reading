/**
 * slotOverlay.ts — 槽位的两个「此刻态」（画布布局模板 · 批 3）
 *
 * 「拖到哪个空槽上了」与「指针停在哪张槽内卡上」都不是数据，是拖动 / 悬停这一瞬的视图态：
 * 落库没有意义，塞进 React Flow 节点的 data 更不行——拖动期间 liveNodes 本就停止同步
 * （见 CanvasInner 的跟手机制），data 改了根本送不进画布。
 *
 * 所以走 context：画布持有这两个值，区域节点直接读，节点对象一个字不动。
 */
import { createContext, useContext } from 'react';
import type { SlotHit } from '@/services/canvas/slotDrop';

export interface SlotOverlayValue {
  /** 拖动中命中的空槽：那个槽画成落点高亮 */
  drop: SlotHit | null;
  /** 指针正停在哪张槽内卡上：只有这个槽显示工具条 */
  hover: SlotHit | null;
}

export const SLOT_OVERLAY_EMPTY: SlotOverlayValue = { drop: null, hover: null };

export const SlotOverlayContext = createContext<SlotOverlayValue>(SLOT_OVERLAY_EMPTY);

/** 区域节点视角：这两个值落在我这块区域的哪个槽上（不在我这儿就是 null）。 */
export function useSlotOverlay(regionId: string): { dropSlotId: string | null; hoverSlotId: string | null } {
  const overlay = useContext(SlotOverlayContext);
  return {
    dropSlotId: overlay.drop?.regionId === regionId ? overlay.drop.slotId : null,
    hoverSlotId: overlay.hover?.regionId === regionId ? overlay.hover.slotId : null,
  };
}
