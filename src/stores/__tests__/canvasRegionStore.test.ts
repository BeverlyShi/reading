/**
 * canvasRegionStore.test.ts — 画布模板区域内存层（画布布局模板 · 批 2）
 *
 * 库层（regions.ts）换成内存假件；渲染走**真引擎**——jsdom 里没有 Worker，templateRuntime
 * 自动回退主线程直调 templateEngine，正好把「槽位改了 → 重跑 layout → placements 变了」
 * 这条链路整条测掉。覆盖：
 *   AC-插入：初始槽位补上 id、参数取模板缺省值、渲染结果写回 store。
 *   AC-改槽位：后插一个槽 → placements 多一项，槽位数据落库。
 *   AC-改参数：站距调大 → 相邻站点的间距跟着变。
 *   AC-加载：读库后逐块补渲染。
 *   AC-坏骨架：layout 抛错 → error 上屏、render 清空，区域本身还在。
 *   AC-换代码：同模型原地换骨架（槽位一个不动、参数只对账），模型不同一律抛错。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CanvasRegion, CreateRegionInput } from '@/services/canvas/regions';
import type { CanvasScope } from '@/services/canvas/types';

/** 库层假件：一张内存表，行为对齐真实现（各写各的列）。 */
const rows = new Map<string, CanvasRegion>();
vi.mock('@/services/canvas/regions', () => ({
  listRegions: async (scope: CanvasScope) =>
    [...rows.values()].filter(r => r.scope.kind === scope.kind && r.scope.id === scope.id),
  createRegion: async (scope: CanvasScope, input: CreateRegionInput) => {
    const region: CanvasRegion = {
      id: `rg-${rows.size + 1}`,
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
      createdAt: 1000,
      updatedAt: 1000,
    };
    rows.set(region.id, region);
    return region;
  },
  updateRegionSlots: async (id: string, slots: unknown, r?: number, c?: number) => {
    const row = rows.get(id);
    if (row) Object.assign(row, { slots, ...(r != null ? { rows: r } : {}), ...(c != null ? { cols: c } : {}) });
  },
  updateRegionParams: async (id: string, params: unknown) => {
    const row = rows.get(id);
    if (row) Object.assign(row, { params });
  },
  moveRegion: async (id: string, x: number, y: number) => {
    const row = rows.get(id);
    if (row) Object.assign(row, { x, y });
  },
  updateRegionSource: async (id: string, source: string, name: string) => {
    const row = rows.get(id);
    if (row) Object.assign(row, { source, name });
  },
  deleteRegion: async (id: string) => { rows.delete(id); },
}));

import { useCanvasRegionStore } from '../canvasRegionStore';
import { slotOps } from '@/services/canvas/templateEngine';
import { TEMPLATE_SAMPLES } from '@/services/canvas/templateSamples';

const PRJ: CanvasScope = { kind: 'project', id: 'prj-1' };
const TIMELINE = TEMPLATE_SAMPLES.find(s => s.key === 'timeline')!.source;
const TREE = TEMPLATE_SAMPLES.find(s => s.key === 'tree')!.source;
const BROKEN = `({
  name: '会炸的模板', slotModel: 'list',
  params: { boom: { type: 'boolean', label: '炸', value: false } },
  initialSlots: [{ label: '甲' }],
  layout: function (slots, p) {
    if (p.boom) throw new Error('说炸就炸');
    return { placements: slots.map(function (s, i) { return { slotId: s.id, x: 0, y: i * 100, w: 380, h: 460 }; }) };
  },
  skin: function () { return '<i></i>'; }
})`;

/** 同为 list 的两版代码：参数一进一出，用来验「换代码只对账参数、不动槽位」 */
const LIST_A = `({
  name: '甲版', slotModel: 'list',
  params: {
    spacing: { type: 'number', label: '站距', min: 100, max: 900, value: 300 },
    zig: { type: 'boolean', label: '交错', value: true }
  },
  initialSlots: [{ label: '一' }, { label: '二' }],
  layout: function (slots, p) {
    return { placements: slots.map(function (s, i) { return { slotId: s.id, x: 0, y: i * p.spacing, w: 380, h: 460 }; }) };
  },
  skin: function () { return '<i>甲</i>'; }
})`;
const LIST_B = LIST_A
  .replace('甲版', '乙版')
  .replace("zig: { type: 'boolean', label: '交错', value: true }", "hue: { type: 'text', label: '色', value: '蓝' }")
  .replace('<i>甲</i>', '<i>乙</i>');

const store = () => useCanvasRegionStore.getState();
const regionAt = (i: number) => store().regions[i];

beforeEach(() => {
  rows.clear();
  useCanvasRegionStore.getState().reset();
});

describe('插到画布', () => {
  it('AC-插入：初始槽位补 id、参数取缺省值、渲染结果写回', async () => {
    const region = await store().addRegionFromSource(PRJ, TIMELINE, { x: 120, y: -40 });

    expect(region.name).toBe('时间轴');
    expect(region.slotModel).toBe('list');
    expect(region.slots.length).toBeGreaterThan(0);
    expect(region.slots.every(s => !!s.id)).toBe(true);
    expect(region.params.direction).toBe('horizontal');

    const rendered = regionAt(0);
    expect(rendered.error).toBeUndefined();
    expect(rendered.render?.placements.length).toBe(rendered.slots.length);
    expect(rendered.render?.skinDoc).toContain('<style>');
    expect(rendered.render?.size.w).toBeGreaterThan(0);
    expect([rendered.x, rendered.y]).toEqual([120, -40]);
  });

  it('AC-加载：读库后逐块补上渲染结果', async () => {
    await store().addRegionFromSource(PRJ, TIMELINE, { x: 0, y: 0 });
    store().reset();

    await store().loadRegions(PRJ);

    expect(store().loadedScopeKey).toBe('project:prj-1');
    expect(store().regions).toHaveLength(1);
    expect(regionAt(0).render?.placements.length).toBe(regionAt(0).slots.length);
  });
});

describe('编辑槽位与参数', () => {
  it('AC-改槽位：后插一个 → placements 多一项，槽位落库', async () => {
    const region = await store().addRegionFromSource(PRJ, TIMELINE, { x: 0, y: 0 });
    const before = regionAt(0).render!.placements.length;

    const next = slotOps.insertAfter(region.slots, region.slots[0].id, () => 'new-slot', '两周后');
    await store().setSlots(region.id, next);

    expect(regionAt(0).slots.map(s => s.id)).toContain('new-slot');
    expect(regionAt(0).render!.placements.length).toBe(before + 1);
    expect(rows.get(region.id)!.slots.map(s => s.id)).toContain('new-slot');
  });

  it('AC-改参数：时间轴改为纵向，相邻站点改为纵向排列', async () => {
    const region = await store().addRegionFromSource(PRJ, TIMELINE, { x: 0, y: 0 });
    const gapOf = () => {
      const ps = regionAt(0).render!.placements;
      return Math.abs(ps[1].y - ps[0].y) + Math.abs(ps[1].x - ps[0].x);
    };
    expect(regionAt(0).render!.placements[1].y).toBe(regionAt(0).render!.placements[0].y);

    await store().setParams(region.id, { ...region.params, direction: 'vertical' });

    expect(gapOf()).toBeGreaterThan(0);
    expect(regionAt(0).render!.placements[1].y).toBeGreaterThan(regionAt(0).render!.placements[0].y);
    expect(rows.get(region.id)!.params.direction).toBe('vertical');
  });

  it('AC-坏骨架：layout 抛错 → 红字上屏、render 清空，区域还在', async () => {
    const region = await store().addRegionFromSource(PRJ, BROKEN, { x: 0, y: 0 });
    expect(regionAt(0).render).toBeDefined();

    await store().setParams(region.id, { boom: true });

    expect(regionAt(0).render).toBeUndefined();
    expect(regionAt(0).error).toContain('说炸就炸');
    expect(store().regions).toHaveLength(1);
  });
});

describe('换代码与删除', () => {
  it('AC-换代码：槽位模型不同直接抛错，区域不动', async () => {
    const region = await store().addRegionFromSource(PRJ, TIMELINE, { x: 0, y: 0 });

    await expect(store().updateSource(region.id, TREE)).rejects.toThrow('只能插成一块新区域');

    expect(regionAt(0).source).toBe(TIMELINE);
    expect(regionAt(0).slotModel).toBe('list');
  });

  it('AC-换代码：同模型原地换骨架——槽位一个不动，参数只对账', async () => {
    const region = await store().addRegionFromSource(PRJ, LIST_A, { x: 0, y: 0 });
    // 先把这块区域「用起来」：调过参数、槽里放了卡
    await store().setParams(region.id, { ...region.params, spacing: 640 });
    await store().setSlots(region.id, slotOps.setCard(region.slots, region.slots[0].id, 'card-1'));
    const slotsBefore = regionAt(0).slots;

    await store().updateSource(region.id, LIST_B);

    const after = regionAt(0);
    expect(after.name).toBe('乙版');
    expect(after.slots).toEqual(slotsBefore);
    // 调过的值留着、新代码没声明的丢掉、新声明的补缺省
    expect(after.params).toEqual({ spacing: 640, hue: '蓝' });
    expect(after.render?.skinDoc).toContain('<i>乙</i>');
    expect(after.render?.placements[1].y).toBe(640);
    expect(rows.get(region.id)!.source).toBe(LIST_B);
    expect(rows.get(region.id)!.params).toEqual({ spacing: 640, hue: '蓝' });
  });

  it('AC-删除：内存与库里都不剩', async () => {
    const region = await store().addRegionFromSource(PRJ, TIMELINE, { x: 0, y: 0 });

    await store().removeRegion(region.id);

    expect(store().regions).toHaveLength(0);
    expect(rows.has(region.id)).toBe(false);
  });
});
