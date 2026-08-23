/**
 * canvasRegions.test.ts — 画布模板区域的数据层验收（画布布局模板 · 批 2）
 *
 * 骨架同 canvasCardDocs.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-新建：代码快照 / 参数 / 槽位原样落库，坐标照传入。
 *   AC-范围隔离：不同 scope 互不串场。
 *   AC-改槽位：只动槽位（与格数），参数与位置不动。
 *   AC-改参数 / 改位置 / 换代码：三条写入口各管各的。
 *   AC-坏 JSON：params / slots 存了坏值，读出来是 {} / []，不抛错。
 *   AC-删除：硬删，读不回来。
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import { getDb } from '../db';
import {
  createRegion, deleteRegion, listRegions, moveRegion,
  updateRegionParams, updateRegionSlots, updateRegionSource, type CreateRegionInput,
} from '../canvas/regions';
import type { CanvasScope } from '../canvas/types';

const PRJ: CanvasScope = { kind: 'project', id: 'prj-1' };
const BOOK: CanvasScope = { kind: 'book', id: 'bk-1' };
const SOURCE = "({ name: '时间轴', slotModel: 'list', layout: function(){}, skin: function(){} })";

function input(over: Partial<CreateRegionInput> = {}): CreateRegionInput {
  return {
    source: SOURCE,
    name: '时间轴',
    slotModel: 'list',
    x: 120,
    y: -40,
    params: { spacing: 180, zigzag: true },
    slots: [{ id: 's1', label: '一周后' }, { id: 's2', label: '一个月后' }],
    ...over,
  };
}

beforeAll(async () => {
  await getDb();
});

describe('新建区域', () => {
  it('AC-新建：代码快照 / 参数 / 槽位原样落库', async () => {
    const region = await createRegion(PRJ, input());

    const rows = await listRegions(PRJ);
    expect(rows).toEqual([region]);
    expect(rows[0].source).toBe(SOURCE);
    expect(rows[0].params).toEqual({ spacing: 180, zigzag: true });
    expect(rows[0].slots.map(s => s.id)).toEqual(['s1', 's2']);
    expect([rows[0].x, rows[0].y]).toEqual([120, -40]);
    expect([rows[0].rows, rows[0].cols]).toEqual([1, 1]);

    await deleteRegion(region.id);
  });

  it('AC-范围隔离：别的范围的区域读不到', async () => {
    const mine = await createRegion(PRJ, input());
    const other = await createRegion(BOOK, input({ name: '大纲树', slotModel: 'tree' }));

    expect((await listRegions(PRJ)).map(r => r.id)).toEqual([mine.id]);
    const book = await listRegions(BOOK);
    expect(book.map(r => r.id)).toEqual([other.id]);
    expect(book[0].slotModel).toBe('tree');

    await deleteRegion(mine.id);
    await deleteRegion(other.id);
  });
});

describe('区域读写', () => {
  it('AC-改槽位：槽位与格数一起写，参数与位置不动', async () => {
    const region = await createRegion(PRJ, input({ slotModel: 'grid' }));

    await updateRegionSlots(region.id, [{ id: 's9', label: '', cell: { row: 1, col: 0 } }], 2, 3);

    const [row] = await listRegions(PRJ);
    expect(row.slots).toEqual([{ id: 's9', label: '', cell: { row: 1, col: 0 } }]);
    expect([row.rows, row.cols]).toEqual([2, 3]);
    expect(row.params).toEqual({ spacing: 180, zigzag: true });
    expect([row.x, row.y]).toEqual([120, -40]);

    await deleteRegion(region.id);
  });

  it('AC-改参数 / 改位置：各写各的，互不覆盖', async () => {
    const region = await createRegion(PRJ, input());

    await updateRegionParams(region.id, { spacing: 300, zigzag: false });
    await moveRegion(region.id, -8, 640);

    const [row] = await listRegions(PRJ);
    expect(row.params).toEqual({ spacing: 300, zigzag: false });
    expect([row.x, row.y]).toEqual([-8, 640]);
    expect(row.slots.map(s => s.id)).toEqual(['s1', 's2']);

    await deleteRegion(region.id);
  });

  it('AC-换代码：代码与冗余的名字 / 模型一起换，槽位留着', async () => {
    const region = await createRegion(PRJ, input());
    const next = SOURCE.replace('时间轴', '时间轴 v2');

    await updateRegionSource(region.id, next, '时间轴 v2', 'list');

    const [row] = await listRegions(PRJ);
    expect(row.source).toBe(next);
    expect(row.name).toBe('时间轴 v2');
    expect(row.slots.map(s => s.id)).toEqual(['s1', 's2']);

    await deleteRegion(region.id);
  });

  it('AC-坏 JSON：参数与槽位读不出来时当 {} / []，不抛错', async () => {
    const region = await createRegion(PRJ, input());
    const db = await getDb();
    await db.execute(
      'UPDATE canvas_regions SET params_json = ?, slots_json = ? WHERE id = ?',
      ['{坏', '不是数组', region.id],
    );

    const [row] = await listRegions(PRJ);
    expect(row.params).toEqual({});
    expect(row.slots).toEqual([]);

    await deleteRegion(region.id);
  });

  it('AC-删除：硬删，读不回来，其它区域不受影响', async () => {
    const doomed = await createRegion(PRJ, input());
    const kept = await createRegion(PRJ, input());

    await deleteRegion(doomed.id);

    const ids = (await listRegions(PRJ)).map(r => r.id);
    expect(ids).not.toContain(doomed.id);
    expect(ids).toContain(kept.id);

    await deleteRegion(kept.id);
  });
});
