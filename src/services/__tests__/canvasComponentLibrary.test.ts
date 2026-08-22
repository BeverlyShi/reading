/**
 * canvasComponentLibrary.test.ts — 组件库数据层验收（画布交互重构 · 批 2）
 *
 * 骨架同 canvasCardDocs.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-入库：解析结果拆列落库，原文（含说明书头）原样留着。
 *   AC-坏代码：解析不通直接抛错，库里不留半成品。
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
import { addComponent, deleteComponent, listComponents } from '../canvas/componentLibrary';
import { SAMPLE_COMPONENT } from '../canvas/componentSample';

const MINIMAL = '<!--@component\n{"name":"极简"}\n-->\n<div>hi</div>';

beforeAll(async () => {
  await getDb();
});

describe('组件入库', () => {
  it('AC-入库：说明书拆成列，原文留底', async () => {
    const comp = await addComponent(SAMPLE_COMPONENT);

    expect(comp.name).toBe('旅行行程');
    expect(comp.height).toBe(220);
    expect(comp.fields).toHaveLength(7);
    expect(comp.source).toBe(SAMPLE_COMPONENT);
    expect(comp.body).toContain('window.DATA');

    const [row] = await listComponents();
    expect(row).toEqual(comp);
  });

  it('AC-坏代码：解析不通直接抛错，库里不留行', async () => {
    const before = (await listComponents()).length;

    await expect(addComponent('<div>没有说明书头</div>')).rejects.toThrow('说明书头');

    expect((await listComponents()).length).toBe(before);
  });
});

describe('组件读写', () => {
  it('AC-列表：按入库先后排序，同名也各算一个', async () => {
    // 两次入库在同一毫秒内完成时 created_at 会打平，排序就无从谈起——把时钟拨开再比
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    const a = await addComponent(MINIMAL);
    now.mockReturnValue(2_000_000);
    const b = await addComponent(MINIMAL);
    now.mockRestore();

    const ids = (await listComponents()).map(c => c.id);
    expect(ids).toContain(a.id);
    expect(ids.indexOf(a.id)).toBeLessThan(ids.indexOf(b.id));
  });

  it('AC-删除：硬删，读不回来，其它组件不受影响', async () => {
    const doomed = await addComponent(MINIMAL);
    const kept = await addComponent(MINIMAL);

    await deleteComponent(doomed.id);

    const ids = (await listComponents()).map(c => c.id);
    expect(ids).not.toContain(doomed.id);
    expect(ids).toContain(kept.id);
  });
});
