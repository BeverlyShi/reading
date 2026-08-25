/**
 * batchDelete.test.ts — 框选批量删除与撤销（画布框选 · 批 1）
 *
 * 两张库表都换成内存假件（cardDocs / regions），store 与模板引擎都用真的：jsdom 里没有 Worker，
 * templateRuntime 自动回退主线程直调，于是「区域散了 → 槽内卡按最后一次 layout 的绝对坐标落回画布」
 * 这条链路能整条测掉。覆盖：
 *   AC-混合快照：一刀同时砍卡片与区域，两边的整份文档都进快照。
 *   AC-释放与恢复：被删区域里没被选中的槽内卡变成自由卡，撤销后回到原槽位与原坐标。
 *   AC-单卡 / 单区域：卡头与标题条那两颗删除键走的也是这条路（选中集只有一个成员），
 *     顺带治掉「删了槽内卡，槽位还占着一张幽灵卡」的老毛病。
 *   AC-摘槽位：存活区域里被删的卡把槽位腾空（连偏移一起），撤销后原样写回。
 *   AC-连带孤儿：删掉唯一引用它的卡 → 收起的关联卡一并删，撤销后一起回来。
 *   AC-多步撤销：栈是后进先出，一次只回退一刀。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CardDoc } from '@/services/canvas/cardDocs';
import type { CanvasRegion, CreateRegionInput } from '@/services/canvas/regions';
import type { CanvasScope } from '@/services/canvas/types';

/** 卡片表假件 */
const cardRows = new Map<string, CardDoc>();
vi.mock('@/services/canvas/cardDocs', () => ({
  listCardDocs: async () => [...cardRows.values()],
  createCardDoc: async (input: { scope: CanvasScope; x: number; y: number; collapsed?: boolean }) => {
    const card: CardDoc = {
      id: `card-${cardRows.size + 1}`,
      scope: input.scope,
      x: input.x,
      y: input.y,
      title: '',
      docJson: '',
      collapsed: input.collapsed ?? false,
      createdAt: 1000 + cardRows.size,
      updatedAt: 1000,
    };
    cardRows.set(card.id, card);
    return card;
  },
  restoreCardDoc: async (card: CardDoc) => { cardRows.set(card.id, { ...card }); },
  updateCardDocContent: async (id: string, title: string, docJson: string) => {
    const row = cardRows.get(id);
    if (row) Object.assign(row, { title, docJson });
  },
  updateCardDocPosition: async (id: string, x: number, y: number) => {
    const row = cardRows.get(id);
    if (row) Object.assign(row, { x, y });
  },
  updateCardDocCollapsed: async () => {},
  deleteCardDoc: async (id: string) => { cardRows.delete(id); },
}));

/** 区域表假件（同 canvasRegionStore.test.ts 的形状） */
const regionRows = new Map<string, CanvasRegion>();
vi.mock('@/services/canvas/regions', () => ({
  listRegions: async () => [...regionRows.values()],
  createRegion: async (scope: CanvasScope, input: CreateRegionInput) => {
    const region: CanvasRegion = {
      id: `rg-${regionRows.size + 1}`,
      scope,
      name: input.name,
      slotModel: input.slotModel,
      source: input.source,
      x: input.x,
      y: input.y,
      params: input.params,
      slots: input.slots,
      rows: input.rows ?? 1,
      cols: input.cols ?? 1,
      createdAt: 2000 + regionRows.size,
      updatedAt: 2000,
    };
    regionRows.set(region.id, region);
    return region;
  },
  restoreRegion: async (region: CanvasRegion) => { regionRows.set(region.id, { ...region }); },
  updateRegionSlots: async (id: string, slots: unknown) => {
    const row = regionRows.get(id);
    if (row) Object.assign(row, { slots });
  },
  updateRegionParams: async () => {},
  moveRegion: async (id: string, x: number, y: number) => {
    const row = regionRows.get(id);
    if (row) Object.assign(row, { x, y });
  },
  updateRegionSource: async () => {},
  deleteRegion: async (id: string) => { regionRows.delete(id); },
}));

import {
  canUndoDelete, clearDeleteUndo, deleteSelection, undoLastDelete,
} from '@/services/canvas/batchDelete';
import { slotOps } from '@/services/canvas/templateEngine';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';

const PRJ: CanvasScope = { kind: 'project', id: 'prj-1' };

/** 两个槽位竖着排、间距 300 的最简模板：坐标好算，断言才说得清。 */
const LIST = `({
  name: '两格', slotModel: 'list',
  params: { spacing: { type: 'number', label: '间距', min: 100, max: 900, value: 300 } },
  initialSlots: [{ label: '一' }, { label: '二' }],
  layout: function (slots, p) {
    return { placements: slots.map(function (s, i) { return { slotId: s.id, x: 0, y: i * p.spacing, w: 380, h: 460 }; }) };
  },
  skin: function () { return '<i></i>'; }
})`;

const cardStore = () => useCanvasCardStore.getState();
const regionStore = () => useCanvasRegionStore.getState();
const cardById = (id: string) => cardStore().cards.find(c => c.id === id);
const regionById = (id: string) => regionStore().regions.find(r => r.id === id);

/** 一份引用了 targetId 的正文（cardRef mark 就长这样，见 cardRefs）。 */
const docRef = (targetId: string) => JSON.stringify({
  type: 'doc',
  content: [{
    type: 'paragraph',
    content: [{ type: 'text', text: '看这张', marks: [{ type: 'cardRef', attrs: { cardId: targetId } }] }],
  }],
});

/** 直接种一张卡（内存与库同时种）：id 要可预期，不走 addCardAt 那条随机 id 的路。 */
function seedCard(id: string, patch: Partial<CardDoc> = {}): CardDoc {
  const card: CardDoc = {
    id, scope: PRJ, x: 0, y: 0, title: id, docJson: '', collapsed: false,
    createdAt: 1000 + cardRows.size, updatedAt: 1000, ...patch,
  };
  cardRows.set(id, card);
  useCanvasCardStore.setState(s => ({ cards: [...s.cards, card] }));
  return card;
}

/** 插一块区域并把卡片放进槽里，返回区域与它的两个槽位 id。 */
async function seedRegion(at: { x: number; y: number }, cardIds: Array<string | null>) {
  const region = await regionStore().addRegionFromSource(PRJ, LIST, at);
  const slotIds = region.slots.map(s => s.id);
  let slots = region.slots;
  cardIds.forEach((cardId, i) => {
    if (cardId) slots = slotOps.setCard(slots, slotIds[i], cardId);
  });
  await regionStore().setSlots(region.id, slots);
  return { regionId: region.id, slotIds };
}

beforeEach(() => {
  cardRows.clear();
  regionRows.clear();
  clearDeleteUndo();
  cardStore().reset();
  regionStore().reset();
});

describe('批量删除', () => {
  it('AC-混合快照：卡片与区域一起删，两边的整份文档都进快照', async () => {
    seedCard('free-1', { x: 10, y: 20, title: '自由卡' });
    seedCard('in-slot-1');
    seedCard('in-slot-2');
    const { regionId } = await seedRegion({ x: 1000, y: 500 }, ['in-slot-1', 'in-slot-2']);

    const snapshot = await deleteSelection({ cardIds: ['free-1', 'in-slot-1'], regionIds: [regionId] });

    expect(snapshot).not.toBeNull();
    expect(snapshot!.cards.map(c => c.id).sort()).toEqual(['free-1', 'in-slot-1']);
    expect(snapshot!.cards.find(c => c.id === 'free-1')).toMatchObject({ x: 10, y: 20, title: '自由卡' });
    expect(snapshot!.regions.map(r => r.id)).toEqual([regionId]);
    // 骨架是运行时产物，不进快照
    expect('render' in snapshot!.regions[0]).toBe(false);

    // 内存与库里都不剩
    expect(cardStore().cards.map(c => c.id)).toEqual(['in-slot-2']);
    expect([...cardRows.keys()]).toEqual(['in-slot-2']);
    expect(regionStore().regions).toHaveLength(0);
    expect(regionRows.size).toBe(0);
    expect(canUndoDelete()).toBe(true);
  });

  it('AC-释放与恢复：区域里没被选中的卡落回画布，撤销后回到原槽位与原坐标', async () => {
    seedCard('in-slot-1', { x: 7, y: 8 });
    seedCard('in-slot-2', { x: 7, y: 9 });
    const { regionId, slotIds } = await seedRegion({ x: 1000, y: 500 }, ['in-slot-1', 'in-slot-2']);

    await deleteSelection({ cardIds: ['in-slot-1'], regionIds: [regionId] });

    // 第二个槽位在 y = 1×300 处，加上区域原点就是这张卡此刻的绝对坐标
    expect(cardById('in-slot-2')).toMatchObject({ x: 1000, y: 800 });

    await undoLastDelete();

    const region = regionById(regionId);
    expect(region).toBeDefined();
    expect(slotOps.findSlot(region!.slots, slotIds[0])?.cardId).toBe('in-slot-1');
    expect(slotOps.findSlot(region!.slots, slotIds[1])?.cardId).toBe('in-slot-2');
    // 释放前的坐标原样挪回去（库里那份也一起）
    expect(cardById('in-slot-2')).toMatchObject({ x: 7, y: 9 });
    expect(cardRows.get('in-slot-2')).toMatchObject({ x: 7, y: 9 });
    expect(cardById('in-slot-1')).toMatchObject({ x: 7, y: 8 });
    expect(canUndoDelete()).toBe(false);
  });

  it('AC-单卡删除：卡头那颗删除键走的也是这条路——槽位腾空，撤销回原槽', async () => {
    seedCard('in-slot-1', { x: 3, y: 4 });
    seedCard('in-slot-2');
    const { regionId, slotIds } = await seedRegion({ x: 0, y: 0 }, ['in-slot-1', 'in-slot-2']);

    // 卡头删除 = 选中集里只有这一张卡
    const snapshot = await deleteSelection({ cardIds: ['in-slot-1'], regionIds: [] });

    expect(snapshot!.cards.map(c => c.id)).toEqual(['in-slot-1']);
    expect(snapshot!.regions).toHaveLength(0);
    // 老毛病治掉了：卡没了，槽位不能还占着一张幽灵卡
    expect(slotOps.findSlot(regionById(regionId)!.slots, slotIds[0])?.cardId).toBeUndefined();
    expect(cardRows.has('in-slot-1')).toBe(false);

    await undoLastDelete();

    expect(slotOps.findSlot(regionById(regionId)!.slots, slotIds[0])?.cardId).toBe('in-slot-1');
    expect(cardById('in-slot-1')).toMatchObject({ x: 3, y: 4 });
    expect(cardRows.has('in-slot-1')).toBe(true);
  });

  it('AC-单区域删除：标题条那颗删除键——槽里的卡全部落回画布，撤销后全部回槽', async () => {
    seedCard('in-slot-1', { x: 3, y: 4 });
    seedCard('in-slot-2', { x: 5, y: 6 });
    const { regionId, slotIds } = await seedRegion({ x: 200, y: 100 }, ['in-slot-1', 'in-slot-2']);

    const snapshot = await deleteSelection({ cardIds: [], regionIds: [regionId] });

    expect(snapshot!.regions.map(r => r.id)).toEqual([regionId]);
    expect(snapshot!.cards).toHaveLength(0);
    // 两张卡都留在画布上，落在这块区域最后一次 layout 摆出来的位置
    expect(cardById('in-slot-1')).toMatchObject({ x: 200, y: 100 });
    expect(cardById('in-slot-2')).toMatchObject({ x: 200, y: 400 });
    expect(regionRows.size).toBe(0);

    await undoLastDelete();

    const back = regionById(regionId)!;
    expect(slotOps.findSlot(back.slots, slotIds[0])?.cardId).toBe('in-slot-1');
    expect(slotOps.findSlot(back.slots, slotIds[1])?.cardId).toBe('in-slot-2');
    expect(cardById('in-slot-1')).toMatchObject({ x: 3, y: 4 });
    expect(cardById('in-slot-2')).toMatchObject({ x: 5, y: 6 });
    expect(back.render?.placements).toHaveLength(2);
  });

  it('AC-摘槽位：存活区域里被删的卡把槽位腾空，撤销后连偏移一起写回', async () => {
    seedCard('in-slot-1');
    seedCard('in-slot-2');
    const { regionId, slotIds } = await seedRegion({ x: 0, y: 0 }, ['in-slot-1', 'in-slot-2']);
    // 第一张卡在槽里挪过一段：撤销要把这段偏移也还回来
    await regionStore().setSlots(regionId, slotOps.setOffset(regionById(regionId)!.slots, slotIds[0], { dx: 12, dy: -8 }));

    await deleteSelection({ cardIds: ['in-slot-1'], regionIds: [] });

    const emptied = regionById(regionId)!;
    expect(slotOps.findSlot(emptied.slots, slotIds[0])?.cardId).toBeUndefined();
    expect(slotOps.findSlot(emptied.slots, slotIds[1])?.cardId).toBe('in-slot-2');

    await undoLastDelete();

    const back = regionById(regionId)!;
    expect(slotOps.findSlot(back.slots, slotIds[0])?.cardId).toBe('in-slot-1');
    expect(slotOps.findSlot(back.slots, slotIds[0])?.offset).toEqual({ dx: 12, dy: -8 });
    expect(cardById('in-slot-1')).toBeDefined();
  });

  it('AC-连带孤儿：失去唯一入口的收起卡一并删，撤销后一起回来', async () => {
    seedCard('src-1', { docJson: docRef('hidden-1') });
    seedCard('hidden-1', { collapsed: true });
    seedCard('bystander');

    const snapshot = await deleteSelection({ cardIds: ['src-1'], regionIds: [] });

    expect(snapshot!.cards.map(c => c.id).sort()).toEqual(['hidden-1', 'src-1']);
    expect(cardStore().cards.map(c => c.id)).toEqual(['bystander']);

    await undoLastDelete();

    expect(cardStore().cards.map(c => c.id).sort()).toEqual(['bystander', 'hidden-1', 'src-1']);
    expect(cardById('hidden-1')?.collapsed).toBe(true);
    expect(cardById('src-1')?.docJson).toBe(docRef('hidden-1'));
  });

  it('AC-什么都没删到：返回 null，不往栈里压空快照', async () => {
    seedCard('free-1');

    const snapshot = await deleteSelection({ cardIds: ['不存在的卡'], regionIds: ['不存在的区域'] });

    expect(snapshot).toBeNull();
    expect(canUndoDelete()).toBe(false);
    expect(cardStore().cards).toHaveLength(1);
  });
});

describe('撤销栈', () => {
  it('AC-多步撤销：后进先出，一次只回退一刀', async () => {
    seedCard('a');
    seedCard('b');
    seedCard('c');

    await deleteSelection({ cardIds: ['a'], regionIds: [] });
    await deleteSelection({ cardIds: ['b'], regionIds: [] });
    expect(cardStore().cards.map(c => c.id)).toEqual(['c']);

    await undoLastDelete();
    expect(cardStore().cards.map(c => c.id)).toEqual(['b', 'c']);

    await undoLastDelete();
    // 恢复的卡按 createdAt 排回原位，不是一律接在队尾
    expect(cardStore().cards.map(c => c.id)).toEqual(['a', 'b', 'c']);
    expect(canUndoDelete()).toBe(false);
    expect(await undoLastDelete()).toBeNull();
  });

  it('AC-清栈：切范围后不许再撤回上一块画布的东西', async () => {
    seedCard('a');
    await deleteSelection({ cardIds: ['a'], regionIds: [] });

    clearDeleteUndo();

    expect(canUndoDelete()).toBe(false);
    expect(await undoLastDelete()).toBeNull();
  });
});
