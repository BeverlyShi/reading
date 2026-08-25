/**
 * canvas/batchDelete.ts — 框选批量删除与撤销（画布框选 · 批 1）
 *
 * 框选出来的一批卡片 / 区域，删的时候不弹二次确认——挡在误删前面的是**撤销**：删之前把这一刀
 * 砍掉的东西整份拍下来（快照），Ctrl/⌘+Z 就照着快照原样放回去。栈只在内存里，关掉应用就没了：
 * 撤销是「刚才手滑了」的补救，不是版本历史。
 *
 * 删除本身一步新路子都不走，全部委托既有的 store action：区域走 removeRegion（槽里没被选中的
 * 卡先按最后一次渲染的绝对坐标释放成自由卡，同单删区域的口径）、卡片走 removeCard。多出来的只有
 * 两件事：
 *   1. **连带孤儿**：删完之后失去全部入口的收起卡（findOrphanCollapsed）一并删，不再逐个弹窗问
 *      ——批量删本来就是「这一片不要了」，一张张问反而是打断。孤儿删掉可能又造出新孤儿，跑到不动点。
 *   2. **摘槽位**：被删的卡如果在某块**存活**区域的槽里，槽位要腾空，否则那个槽位永远占着一张
 *      不存在的卡。撤销时把整份槽位数据原样写回（连槽内偏移一起）。
 */
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore, type RegionState } from '@/stores/canvasRegionStore';
import { findOrphanCollapsed } from './cardRefs';
import { collectSlotCards, slotOps, type RawSlot } from './templateEngine';
import type { CardDoc } from './cardDocs';
import type { CanvasRegion } from './regions';

/** 一次批量删除拍下的全部现场：照着它就能把画布还原成删之前的样子。 */
export interface DeleteSnapshot {
  /** 被删区域整行（骨架是运行时产物，恢复时现跑，不进快照） */
  regions: CanvasRegion[];
  /** 被删卡片的整份文档（含正文、坐标、收起态） */
  cards: CardDoc[];
  /** 存活区域被摘掉卡片**之前**的槽位数据，撤销时整条写回 */
  slots: Array<{ regionId: string; slots: RawSlot[] }>;
  /** 被删区域里没被选中的卡：释放成自由卡之前的坐标，撤销时挪回去 */
  released: Array<{ cardId: string; x: number; y: number }>;
}

export interface DeleteSelectionInput {
  cardIds: readonly string[];
  regionIds: readonly string[];
}

/** 撤销栈：只在内存里，不跨会话；深到 30 步足够覆盖「手滑连删几刀」。 */
const undoStack: DeleteSnapshot[] = [];
const UNDO_MAX = 30;

export function canUndoDelete(): boolean {
  return undoStack.length > 0;
}

/** 切范围（换书 / 换主题）时清栈：跨范围撤销会把别处的卡塞进这块画布。 */
export function clearDeleteUndo(): void {
  undoStack.length = 0;
}

/**
 * 删掉选中的卡片与区域，返回这一刀的快照（什么都没删到 → null）。
 * 区域里没被选中的槽内卡不跟着删，按最后一次渲染的绝对坐标落回画布（同单删区域的口径）。
 */
export async function deleteSelection(input: DeleteSelectionInput): Promise<DeleteSnapshot | null> {
  const cards = useCanvasCardStore.getState().cards;
  const regions = useCanvasRegionStore.getState().regions;

  const doomedRegions = regions.filter(r => input.regionIds.includes(r.id));
  const doomedRegionIds = new Set(doomedRegions.map(r => r.id));
  const doomedCardIds = new Set(input.cardIds.filter(id => cards.some(c => c.id === id)));
  expandOrphans(cards, doomedCardIds);
  if (doomedCardIds.size === 0 && doomedRegions.length === 0) return null;

  const snapshot: DeleteSnapshot = {
    regions: doomedRegions.map(stripRender),
    cards: cards.filter(c => doomedCardIds.has(c.id)),
    slots: regions
      .filter(r => !doomedRegionIds.has(r.id)
        && collectSlotCards(r.slots).some(({ cardId }) => doomedCardIds.has(cardId)))
      .map(r => ({ regionId: r.id, slots: r.slots })),
    released: doomedRegions.flatMap(region => collectSlotCards(region.slots)
      .filter(({ cardId }) => !doomedCardIds.has(cardId))
      .flatMap(({ cardId }) => {
        const card = cards.find(c => c.id === cardId);
        return card ? [{ cardId, x: card.x, y: card.y }] : [];
      })),
  };

  // 先散区域（留下的卡落回画布），再摘存活区域的槽位，最后删卡
  for (const region of doomedRegions) {
    await releaseSlotCards(region, doomedCardIds);
    await useCanvasRegionStore.getState().removeRegion(region.id);
  }
  for (const { regionId, slots } of snapshot.slots) {
    const emptied = collectSlotCards(slots)
      .filter(({ cardId }) => doomedCardIds.has(cardId))
      .reduce((acc, { slotId }) => slotOps.setCard(acc, slotId, null), slots);
    await useCanvasRegionStore.getState().setSlots(regionId, emptied);
  }
  for (const id of doomedCardIds) {
    await useCanvasCardStore.getState().removeCard(id);
  }

  undoStack.push(snapshot);
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  return snapshot;
}

/**
 * 撤销最近一次批量删除（栈空 → null）。恢复顺序是删除的逆序：卡片先回来（区域重渲要按槽内卡的
 * 标题排图例），再放回区域与槽位，最后把释放出去的卡挪回原坐标。
 *
 * 只还原这一刀砍掉的东西：删完之后又往腾出来的槽里放了别的卡，撤销会把那次改动一起盖掉——
 * 撤销紧跟着删除用才算数，这条链路不做三方合并。
 */
export async function undoLastDelete(): Promise<DeleteSnapshot | null> {
  const snapshot = undoStack.pop();
  if (!snapshot) return null;

  await useCanvasCardStore.getState().restoreCards(snapshot.cards);
  await useCanvasRegionStore.getState().restoreRegions(snapshot.regions);
  for (const { regionId, slots } of snapshot.slots) {
    await useCanvasRegionStore.getState().setSlots(regionId, slots);
  }
  for (const { cardId, x, y } of snapshot.released) {
    await useCanvasCardStore.getState().moveCard(cardId, x, y);
  }
  return snapshot;
}

/** 骨架、报错都是内存里的运行时产物，快照只留库里那份输入。 */
function stripRender(region: RegionState): CanvasRegion {
  const { render: _render, error: _error, ...row } = region;
  return row;
}

/**
 * 连带的孤儿关联卡：删完这批之后没有任何别的卡引用得到的收起卡，一并计入删除集。
 * 删掉孤儿可能又让下一张卡成为孤儿，所以跑到不动点为止（引用链有环也不会转不出来：
 * 每一轮至少多一张进集合，集合有上界）。
 */
function expandOrphans(cards: readonly CardDoc[], doomed: Set<string>): void {
  for (;;) {
    const orphans = findOrphanCollapsed(cards.filter(c => !doomed.has(c.id)));
    if (orphans.length === 0) return;
    orphans.forEach(id => doomed.add(id));
  }
}

/** 区域没了，槽里没被选中的卡按最后一次渲染的绝对坐标落回画布（同 CanvasInner 的单删口径）。 */
async function releaseSlotCards(region: RegionState, doomedCardIds: ReadonlySet<string>): Promise<void> {
  const placements = region.render?.placements ?? [];
  for (const { slotId, cardId } of collectSlotCards(region.slots)) {
    if (doomedCardIds.has(cardId)) continue;
    const placement = placements.find(p => p.slotId === slotId);
    const offset = slotOps.findSlot(region.slots, slotId)?.offset;
    await useCanvasCardStore.getState().moveCard(
      cardId,
      region.x + (placement?.x ?? 0) + (offset?.dx ?? 0),
      region.y + (placement?.y ?? 0) + (offset?.dy ?? 0),
    );
  }
}
