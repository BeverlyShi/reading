/**
 * canvasTemplateLibrary.test.ts — 模板库数据层验收（画布布局模板 · 批 1）
 *
 * 骨架同 canvasComponentLibrary.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-入库：name / slot_model 拆列落库，代码原文原样留着。
 *   AC-坏代码：求值不通直接抛错，库里不留半成品。
 *   AC-列表：按入库先后排序，全局不分 scope。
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
import { addTemplate, deleteTemplate, listTemplates } from '../canvas/templateLibrary';
import { TEMPLATE_SAMPLES } from '../canvas/templateSamples';

const GRID = TEMPLATE_SAMPLES.find(s => s.key === 'grid')!.source;
const MINIMAL = "({ name: '极简', slotModel: 'tree', layout: function(){ return { placements: [] }; }, skin: function(){ return ''; } })";

beforeAll(async () => {
  await getDb();
});

describe('模板入库', () => {
  it('AC-入库：名字与槽位模型拆成列，代码原文留底', async () => {
    const tpl = await addTemplate(GRID);

    expect(tpl.name).toBe('通用网格');
    expect(tpl.slotModel).toBe('list');
    expect(tpl.source).toBe(GRID);

    const [row] = await listTemplates();
    expect(row).toEqual(tpl);
  });

  it('AC-坏代码：求值不通直接抛错，库里不留行', async () => {
    const before = (await listTemplates()).length;

    await expect(addTemplate("({ slotModel: 'list' })")).rejects.toThrow('缺少 layout');

    expect((await listTemplates()).length).toBe(before);
  });
});

describe('模板读写', () => {
  it('AC-列表：按入库先后排序，同名也各算一个', async () => {
    // 两次入库在同一毫秒内完成时 created_at 会打平，排序就无从谈起——把时钟拨开再比
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    const a = await addTemplate(MINIMAL);
    now.mockReturnValue(2_000_000);
    const b = await addTemplate(MINIMAL);
    now.mockRestore();

    const ids = (await listTemplates()).map(t => t.id);
    expect(ids).toContain(a.id);
    expect(ids.indexOf(a.id)).toBeLessThan(ids.indexOf(b.id));
  });

  it('AC-删除：硬删，读不回来，其它模板不受影响', async () => {
    const doomed = await addTemplate(MINIMAL);
    const kept = await addTemplate(MINIMAL);

    await deleteTemplate(doomed.id);

    const ids = (await listTemplates()).map(t => t.id);
    expect(ids).not.toContain(doomed.id);
    expect(ids).toContain(kept.id);
  });
});
