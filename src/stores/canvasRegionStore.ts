/**
 * canvasRegionStore.ts — 画布模板区域（画布布局模板 · 批 2）的内存层
 *
 * 形状同 canvasCardStore：按 scope 装一批区域，loadedScopeKey + loadSeq 防串场。
 * 与卡片那条线的不同在于**每条区域还挂着一次渲染结果**（placements / 区域尺寸 / 拍平槽位 /
 * 皮肤文档）——渲染要跑用户的模板代码，走 Worker 是异步的，所以结果只能缓存在内存里，
 * 库里存的永远只是「输入」（代码快照 + 参数 + 槽位）。
 *
 * 每次 slots / params / source 变了都要重跑一次 render；异步结果用递增 seq 丢弃过期的那次
 * （连着拖参数滑块时，先发的请求可能后回来）。
 *
 * 渲染要把宿主的 --canvas-* 变量值注进皮肤文档，但 store 不碰 DOM：由调用方（画布）经
 * setTokensProvider 装一个取值函数，没装就是空对象（测试环境即此路）。样式预设的覆盖值
 * （画布资产 V2.1 · 批 3）不走 DOM，直接从 canvasStyleStore 取，压在主题 token 之上。
 */
import { create } from 'zustand';
import {
  createRegion, deleteRegion, listRegions, moveRegion as moveRegionRow, restoreRegion,
  updateRegionParams, updateRegionSlots, updateRegionSource,
  type CanvasRegion,
} from '@/services/canvas/regions';
import {
  collectSlotCards, defaultParams, seedSlots,
  type FlatSlot, type ParamValues, type Placement, type RawSlot, type TemplateManifest,
} from '@/services/canvas/templateEngine';
import { getManifest, render } from '@/services/canvas/templateRuntime';
import { scopeKey, type CanvasScope } from '@/services/canvasService';
import { useCanvasCardStore } from './canvasCardStore';
import { canvasStyleTokensFor } from './canvasStyleStore';

/** 一次渲染的产物：区域节点按它摆槽位、摆皮肤、定尺寸。 */
export interface RegionRender {
  manifest: TemplateManifest;
  placements: Placement[];
  size: { w: number; h: number };
  flat: FlatSlot[];
  skinDoc: string;
}

/** 库行 + 运行时结果。render 缺席 = 还没渲出来（或上一次渲染报错，见 error）。 */
export interface RegionState extends CanvasRegion {
  render?: RegionRender;
  /** 模板代码抛错时的中文原话，显示在区域标题条下方 */
  error?: string;
}

interface CanvasRegionStore {
  regions: RegionState[];
  /** 当前内存里这批区域属于哪个范围（scopeKey）；null = 还没加载过 */
  loadedScopeKey: string | null;
  setTokensProvider: (provider: () => Record<string, string>) => void;
  loadRegions: (scope: CanvasScope) => Promise<void>;
  addRegionFromSource: (scope: CanvasScope, source: string, at: { x: number; y: number }) => Promise<RegionState>;
  setSlots: (id: string, slots: RawSlot[], rows?: number, cols?: number) => Promise<void>;
  setParams: (id: string, params: ParamValues) => Promise<void>;
  moveRegion: (id: string, x: number, y: number) => Promise<void>;
  updateSource: (id: string, source: string) => Promise<void>;
  removeRegion: (id: string) => Promise<void>;
  /** 撤销删除：把整行按原 id 放回内存与库里，骨架现跑一遍（见 services/canvas/batchDelete） */
  restoreRegions: (regions: CanvasRegion[]) => Promise<void>;
  rerender: (id: string) => Promise<void>;
  reset: () => void;
}

/** 加载序号：只有最后一次发起的 loadRegions 能写回结果（同 canvasCardStore） */
let loadSeq = 0;
/** 每块区域各自的渲染序号：晚发早回的旧结果一律丢弃 */
const renderSeq = new Map<string, number>();

/** 宿主注入的 token 取值函数（store 不读 DOM，测试里也就不必有 document） */
let tokensProvider: () => Record<string, string> = () => ({});

export const useCanvasRegionStore = create<CanvasRegionStore>((set, get) => ({
  regions: [],
  loadedScopeKey: null,

  setTokensProvider: (provider) => { tokensProvider = provider; },

  loadRegions: async (scope) => {
    const key = scopeKey(scope);
    const seq = ++loadSeq;
    const rows = await listRegions(scope);
    if (seq !== loadSeq) return;
    set({ regions: rows, loadedScopeKey: key });
    // 库里读回来的只是输入，骨架要现跑一遍才有；一块一块并发跑，谁先好谁先上屏
    await Promise.all(rows.map(r => get().rerender(r.id)));
  },

  addRegionFromSource: async (scope, source, at) => {
    // 求值失败直接抛给调用方（模板库面板要把原话显示出来），库里不留半成品
    const manifest = await getManifest(source);
    const region = await createRegion(scope, {
      source,
      name: manifest.name,
      slotModel: manifest.slotModel,
      x: at.x,
      y: at.y,
      params: defaultParams(manifest),
      slots: seedSlots(manifest.initialSlots, () => crypto.randomUUID()),
      ...gridSize(manifest),
    });
    set(s => ({ regions: [...s.regions, region] }));
    await get().rerender(region.id);
    return get().regions.find(r => r.id === region.id) ?? region;
  },

  setSlots: async (id, slots, rows, cols) => {
    patch(set, id, r => ({ ...r, slots, ...(rows != null ? { rows } : {}), ...(cols != null ? { cols } : {}) }));
    await get().rerender(id);
    await updateRegionSlots(id, slots, rows, cols);
  },

  setParams: async (id, params) => {
    patch(set, id, r => ({ ...r, params }));
    await get().rerender(id);
    await updateRegionParams(id, params);
  },

  moveRegion: async (id, x, y) => {
    patch(set, id, r => ({ ...r, x, y }));
    await moveRegionRow(id, x, y);
  },

  updateSource: async (id, source) => {
    const region = get().regions.find(r => r.id === id);
    if (!region) return;
    const manifest = await getManifest(source);
    // 槽位模型换了就不是「原地换骨架」了——槽位数据的形状对不上，只能新建一块区域
    if (manifest.slotModel !== region.slotModel) {
      throw new Error(`这段代码的槽位模型是「${manifest.slotModel}」，与当前区域的「${region.slotModel}」不同，只能插成一块新区域`);
    }
    // 槽位与卡片一个不动，参数只做对账：新代码没声明的键丢掉，新声明的键补上缺省值
    const params = reconcileParams(region.params, manifest);
    patch(set, id, r => ({ ...r, source, name: manifest.name, params }));
    await get().rerender(id);
    await updateRegionSource(id, source, manifest.name, manifest.slotModel);
    await updateRegionParams(id, params);
  },

  removeRegion: async (id) => {
    renderSeq.delete(id);
    set(s => ({ regions: s.regions.filter(r => r.id !== id) }));
    await deleteRegion(id);
  },

  restoreRegions: async (regions) => {
    const known = new Set(get().regions.map(r => r.id));
    const back = regions.filter(r => !known.has(r.id));
    if (back.length === 0) return;
    // 按 createdAt 排回原位（同 listRegions 的 ORDER BY created_at）
    set(s => ({ regions: [...s.regions, ...back].sort((a, b) => a.createdAt - b.createdAt) }));
    for (const region of back) await restoreRegion(region);
    // 骨架是运行时产物，库里没有：恢复出来的区域得现跑一遍才有槽位
    await Promise.all(back.map(r => get().rerender(r.id)));
  },

  rerender: async (id) => {
    const region = get().regions.find(r => r.id === id);
    if (!region) return;
    const seq = (renderSeq.get(id) ?? 0) + 1;
    renderSeq.set(id, seq);

    // 槽里卡片的标题给 secondary() 列目录用；标题的事实源在卡片 store，这里现取一份
    const cards = useCanvasCardStore.getState().cards;
    const cardTitles: Record<string, string> = {};
    collectSlotCards(region.slots).forEach(({ cardId }) => {
      const card = cards.find(c => c.id === cardId);
      if (card) cardTitles[cardId] = card.title;
    });

    try {
      const result = await render(region.source, {
        rawSlots: region.slots,
        params: region.params,
        regionInput: { rows: region.rows, cols: region.cols },
        cardTitles,
        // 逐层合并：主题 token（宿主 DOM 现读）→ 画布级预设 → 预览覆盖 → 本区域的预设。
        // 皮肤是独立文档，继承不到宿主那几层内联变量，只能在这里合好了送进去。
        tokens: { ...tokensProvider(), ...canvasStyleTokensFor(id) },
      });
      if (renderSeq.get(id) !== seq) return;
      patch(set, id, r => ({
        ...r,
        render: {
          manifest: result.manifest,
          placements: result.placements,
          size: result.size,
          flat: result.flat,
          skinDoc: result.skinDoc,
        },
        error: undefined,
      }));
    } catch (err) {
      if (renderSeq.get(id) !== seq) return;
      // 骨架跑不出来就只剩标题条 + 一行红字：区域还在，改回参数 / 代码就能救回来
      patch(set, id, r => ({ ...r, render: undefined, error: err instanceof Error ? err.message : String(err) }));
    }
  },

  reset: () => {
    renderSeq.clear();
    set({ regions: [], loadedScopeKey: null });
  },
}));

type SetState = (fn: (s: CanvasRegionStore) => Partial<CanvasRegionStore>) => void;

/** 只换命中的那一条，其余保持原身份（画布按身份判断要不要重建 RF 节点）。 */
function patch(set: SetState, id: string, fn: (r: RegionState) => RegionState): void {
  set(s => ({ regions: s.regions.map(r => (r.id === id ? fn(r) : r)) }));
}

/**
 * 换代码时的参数对账：用户调过的值优先留着（类型对得上才算数），新代码没声明的键丢掉。
 * 「改个皮肤颜色」这类小改动就不会把调好的站距、交错开关一并打回缺省。
 */
function reconcileParams(current: ParamValues, manifest: TemplateManifest): ParamValues {
  const out = defaultParams(manifest);
  Object.keys(out).forEach(key => {
    const kept = current[key];
    if (kept !== undefined && typeof kept === typeof out[key]) out[key] = kept;
  });
  return out;
}

/** grid 模型的初始格数从 initialSlots 的 cell 推，其余模型恒 1×1。 */
function gridSize(manifest: TemplateManifest): { rows: number; cols: number } {
  if (manifest.slotModel !== 'grid') return { rows: 1, cols: 1 };
  let rows = 1;
  let cols = 1;
  manifest.initialSlots.forEach(s => {
    if (!s.cell) return;
    rows = Math.max(rows, s.cell.row + 1);
    cols = Math.max(cols, s.cell.col + 1);
  });
  return { rows, cols };
}
