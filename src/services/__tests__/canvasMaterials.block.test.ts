/**
 * canvasMaterials.block.test.ts — 材料的积木双写与降级读取（大纲 2.0 · 批次二）
 *
 * 骨架同 canvasChangeSet.test.ts：node:sqlite 驱动**生产代码**跑真实迁移链。覆盖：
 *   AC-双写：五种积木各一例，block_json 落事实源、content 落压平文本（对比表出 markdown 表格）。
 *   AC-纯文本调用方：不给积木照旧可写，block_json 留空，读出来降级为文本积木。
 *   AC-坏 JSON：列里是垃圾也不抛错，回落到 content 的文本积木。
 *   AC-改内容：给积木即双写，不给积木则连旧积木一起清掉（免得读出与正文不符的旧结构）。
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { vi } from 'vitest';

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
import { insertMaterial, loadMaterials, updateMaterialContent } from '../canvas/materials';
import { normalizeMaterialBlock } from '../canvas/materialBlock';
import type { CanvasMaterial, Section } from '../canvas/types';

let seq = 0;
const material = (id: string, clusterId: string, over: Partial<CanvasMaterial> = {}): CanvasMaterial => ({
  id, clusterId, content: '', role: null, sourceMessageId: 'msg-1',
  origin: 'ai', orderIndex: ++seq * 1000, createdAt: ++seq, ...over,
});

const blockJsonOf = async (id: string): Promise<string | null> => {
  const db = await getDb();
  const rows = await db.select<Array<{ block_json: string | null }>>(
    'SELECT block_json FROM canvas_materials WHERE id = ?', [id],
  );
  return rows[0]?.block_json ?? null;
};

beforeAll(async () => {
  await getDb();
});

describe('积木双写', () => {
  it('AC-五种积木各一例：block_json 是事实源，content 是压平文本', async () => {
    const cases: Array<{ id: string; raw: unknown; content: string }> = [
      {
        id: 'mat-text',
        raw: { type: 'text', title: '神经炎症假说', content: '长期皮质醇升高让小胶质细胞持续激活。' },
        content: '神经炎症假说\n长期皮质醇升高让小胶质细胞持续激活。',
      },
      {
        id: 'mat-list',
        raw: { type: 'list', title: '三连症的表现', items: ['注意力涣散', '情绪易激惹', '入睡困难'] },
        content: '三连症的表现\n注意力涣散\n情绪易激惹\n入睡困难',
      },
      {
        id: 'mat-table',
        raw: { type: 'table', title: '两种应对', headers: ['做法', '长期'], rows: [['靠咖啡因', '睡眠更差'], ['规律短睡', '恢复稳定']] },
        content: '两种应对\n| 做法 | 长期 |\n| --- | --- |\n| 靠咖啡因 | 睡眠更差 |\n| 规律短睡 | 恢复稳定 |',
      },
      {
        id: 'mat-timeline',
        raw: {
          type: 'timeline', title: '兴奋剂—镇静剂循环',
          steps: [{ time: '白天', label: '靠咖啡因强撑' }, { time: '晚上', label: '靠酒精求入睡' }],
          loop: '睡眠更差，回到白天更疲惫',
        },
        content: '兴奋剂—镇静剂循环\n白天：靠咖啡因强撑\n晚上：靠酒精求入睡\n回环：睡眠更差，回到白天更疲惫',
      },
      {
        id: 'mat-quote',
        raw: { type: 'quote', title: '作者原话', content: '大脑不是坏了，是过载了。', source: '第 3 章' },
        content: '作者原话\n大脑不是坏了，是过载了。',
      },
    ];

    for (const item of cases) {
      const block = normalizeMaterialBlock(item.raw)!;
      await insertMaterial(material(item.id, 'clu-blocks', { content: '不该被采信的旧正文', block }));
    }

    const rows = await loadMaterials('clu-blocks');
    expect(rows.map(r => r.id)).toEqual(cases.map(c => c.id));
    for (const [i, item] of cases.entries()) {
      // 压平文本自动生成：调用方传进来的 content 不作数
      expect(rows[i].content).toBe(item.content);
      expect(rows[i].block).toEqual(normalizeMaterialBlock(item.raw));
      expect(JSON.parse((await blockJsonOf(item.id))!)).toEqual(rows[i].block);
    }
  });

  it('AC-纯文本调用方：不给积木照旧可写，block_json 留空、读出来降级为文本积木', async () => {
    await insertMaterial(material('mat-plain', 'clu-plain', { content: '一段没有结构的总结' }));

    expect(await blockJsonOf('mat-plain')).toBeNull();
    const [row] = await loadMaterials('clu-plain');
    expect(row.content).toBe('一段没有结构的总结');
    expect(row.block).toEqual({ type: 'text', title: '', body: '一段没有结构的总结' });
  });

  it('AC-坏 JSON：列里是垃圾也不抛错，回落成 content 的文本积木', async () => {
    await insertMaterial(material('mat-broken', 'clu-broken', { content: '正文还在' }));
    const db = await getDb();
    await db.execute('UPDATE canvas_materials SET block_json = ? WHERE id = ?', ['{不是 JSON', 'mat-broken']);

    const [row] = await loadMaterials('clu-broken');
    expect(row.block).toEqual({ type: 'text', title: '', body: '正文还在' });

    // 形状合法 JSON 但不是积木（如少了 type）：同样降级，不连累这条材料
    await db.execute('UPDATE canvas_materials SET block_json = ? WHERE id = ?', ['{"title":"没有 type"}', 'mat-broken']);
    expect((await loadMaterials('clu-broken'))[0].block).toEqual({ type: 'text', title: '', body: '正文还在' });
  });
});

describe('改材料内容', () => {
  it('AC-给积木即双写；不给积木则连旧积木一起清掉', async () => {
    const block = normalizeMaterialBlock({ type: 'list', title: '原主题', items: ['甲', '乙'] })!;
    await insertMaterial(material('mat-update', 'clu-update', { content: '', block }));

    const next = normalizeMaterialBlock({ type: 'list', title: '融合后的主题', items: ['甲', '乙', '丙'] }) as Section;
    await updateMaterialContent('mat-update', '这段不会被采信', next);
    let [row] = await loadMaterials('clu-update');
    expect(row.block).toEqual(next);
    expect(row.content).toBe('融合后的主题\n甲\n乙\n丙');

    await updateMaterialContent('mat-update', '重新综合后的一段纯文本');
    [row] = await loadMaterials('clu-update');
    expect(await blockJsonOf('mat-update')).toBeNull();
    expect(row.content).toBe('重新综合后的一段纯文本');
    expect(row.block).toEqual({ type: 'text', title: '', body: '重新综合后的一段纯文本' });
  });
});
