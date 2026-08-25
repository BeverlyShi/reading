/**
 * canvas/regions.ts — 画布上的模板区域（canvas_regions / v86）读写。
 *
 * 一条区域 = 模板代码的**快照**（source）+ 当前参数 + 槽位数据 + 落点。骨架怎么摆、皮肤长
 * 什么样，全是拿 source 现跑出来的（见 templateRuntime），本层只搬运不求值。
 *
 * 编辑区域改的是槽位数据不是代码，所以写入口按「改了什么」分开：槽位 / 参数 / 位置 / 代码
 * 各走各的 UPDATE——拖一下区域不该把用户正调着的参数顺手覆盖回去（同 cardDocs 的分写口径）。
 *
 * params_json / slots_json 解析不出来一律当空（{} / []）：一条坏 JSON 不该让整块画布读不出来。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import type { ParamValues, RawSlot, SlotModel } from './templateEngine';
import type { CanvasScope } from './types';

/** 画布上的一块模板区域（v86）。 */
export interface CanvasRegion {
  id: string;
  scope: CanvasScope;
  /** 冗余自代码：标题条与列表直接读，不必为拿个名字把代码求值一遍 */
  name: string;
  slotModel: SlotModel;
  /** 模板代码快照 */
  source: string;
  x: number;
  y: number;
  params: ParamValues;
  /** 原始树 / 列表（不是拍平后的） */
  slots: RawSlot[];
  /** grid 的格数，其余模型恒 1 */
  rows: number;
  cols: number;
  createdAt: number;
  updatedAt: number;
}

interface RegionRow {
  id: string; scope_kind: string; scope_id: string;
  name: string; slot_model: string; source: string;
  x: number; y: number; params_json: string; slots_json: string;
  rows: number; cols: number;
  created_at: number; updated_at: number;
}

const SLOT_MODELS: SlotModel[] = ['list', 'tree', 'grid'];

const toRegion = (r: RegionRow): CanvasRegion => ({
  id: r.id,
  // 脏值一律回落 book（同 cardDocs 的容错纪律）
  scope: { kind: r.scope_kind === 'project' ? 'project' : 'book', id: r.scope_id },
  name: r.name,
  slotModel: SLOT_MODELS.includes(r.slot_model as SlotModel) ? r.slot_model as SlotModel : 'list',
  source: r.source,
  x: r.x,
  y: r.y,
  params: parseJson<ParamValues>(r.params_json, {}),
  slots: parseJson<RawSlot[]>(r.slots_json, []),
  rows: intOr(r.rows, 1),
  cols: intOr(r.cols, 1),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** 取某范围的全部区域（created_at 升序 = 先插的排前面）。非 Tauri → 空。 */
export async function listRegions(scope: CanvasScope): Promise<CanvasRegion[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<RegionRow[]>(
    'SELECT * FROM canvas_regions WHERE scope_kind = ? AND scope_id = ? ORDER BY created_at',
    [scope.kind, scope.id],
  );
  return rows.map(toRegion);
}

export interface CreateRegionInput {
  source: string;
  name: string;
  slotModel: SlotModel;
  x: number;
  y: number;
  params: ParamValues;
  slots: RawSlot[];
  rows?: number;
  cols?: number;
}

/**
 * 「插到画布」：把一份模板代码连同初始槽位一起落成区域。
 * 非 Tauri 环境不落库，但仍返回同形状的内存对象供调用方走完流程（同 createCardDoc 口径）。
 */
export async function createRegion(scope: CanvasScope, input: CreateRegionInput): Promise<CanvasRegion> {
  const now = Date.now();
  const region: CanvasRegion = {
    id: crypto.randomUUID(),
    scope,
    name: input.name,
    slotModel: input.slotModel,
    source: input.source,
    x: input.x,
    y: input.y,
    params: input.params,
    slots: input.slots,
    rows: intOr(input.rows, 1),
    cols: intOr(input.cols, 1),
    createdAt: now,
    updatedAt: now,
  };
  await insertRegionRow(region);
  return region;
}

/**
 * 按原样重新落一块区域（撤销删除专用，见 canvas/batchDelete）：id、代码、参数、槽位分配、
 * 时间戳一个不变。骨架是运行时产物，恢复后由 store 现跑一遍，不进这一层。
 */
export async function restoreRegion(region: CanvasRegion): Promise<void> {
  await insertRegionRow(region);
}

async function insertRegionRow(region: CanvasRegion): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    `INSERT INTO canvas_regions
       (id, scope_kind, scope_id, name, slot_model, source, x, y, params_json, slots_json, rows, cols, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      region.id, region.scope.kind, region.scope.id, region.name, region.slotModel, region.source,
      region.x, region.y, JSON.stringify(region.params), JSON.stringify(region.slots),
      region.rows, region.cols, region.createdAt, region.updatedAt,
    ],
  );
}

/** 槽位增删 / 排序 / 折叠 / 入槽出槽，以及 grid 加行加列（格数跟着一起写）。 */
export async function updateRegionSlots(id: string, slots: RawSlot[], rows?: number, cols?: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  if (rows == null && cols == null) {
    await execWithRetry(
      db, 'UPDATE canvas_regions SET slots_json = ?, updated_at = ? WHERE id = ?',
      [JSON.stringify(slots), Date.now(), id],
    );
    return;
  }
  await execWithRetry(
    db, 'UPDATE canvas_regions SET slots_json = ?, rows = ?, cols = ?, updated_at = ? WHERE id = ?',
    [JSON.stringify(slots), intOr(rows, 1), intOr(cols, 1), Date.now(), id],
  );
}

/** 参数面板改一个滑块就写一次：只动 params，槽位与位置不碰。 */
export async function updateRegionParams(id: string, params: ParamValues): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_regions SET params_json = ?, updated_at = ? WHERE id = ?',
    [JSON.stringify(params), Date.now(), id],
  );
}

/** 拖标题条松手后落位置。 */
export async function moveRegion(id: string, x: number, y: number): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_regions SET x = ?, y = ?, updated_at = ? WHERE id = ?', [x, y, Date.now(), id],
  );
}

/** 「编辑代码」原地换骨架：代码与冗余的名字 / 模型一起换，槽位与卡片不动。 */
export async function updateRegionSource(id: string, source: string, name: string, slotModel: SlotModel): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_regions SET source = ?, name = ?, slot_model = ?, updated_at = ? WHERE id = ?',
    [source, name, slotModel, Date.now(), id],
  );
}

/** 硬删一块区域（不弹二次确认，撤销靠 canvas/batchDelete 的快照）。槽里的卡片由调用方先释放成自由卡，这里不碰 canvas_cards。 */
export async function deleteRegion(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, 'DELETE FROM canvas_regions WHERE id = ?', [id]);
}

function parseJson<T>(raw: string, fallback: T): T {
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw) as unknown;
    if (Array.isArray(fallback)) return (Array.isArray(value) ? value : fallback) as T;
    return (value && typeof value === 'object' ? value : fallback) as T;
  } catch {
    return fallback;
  }
}

function intOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}
