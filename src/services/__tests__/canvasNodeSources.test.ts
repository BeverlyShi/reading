/**
 * canvasNodeSources.test.ts — BEV-244（深读召回 provenance）数据层验收
 *
 * 用 node:sqlite（真实 SQLite + 完整迁移链，含 v32 canvas_node_sources）驱动生产
 * getNodeSources / setNodeSources，覆盖：写读往返、覆盖式写、转写来源 cfi=null、无来源空数组。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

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
import { getNodeSources, setNodeSources } from '../canvasService';

beforeEach(async () => {
  const db = await getDb();
  await db.execute('DELETE FROM canvas_node_sources');
});

describe('BEV-244 · 节点来源出处（provenance）', () => {
  it('无来源 → 空数组', async () => {
    expect(await getNodeSources('n1')).toEqual([]);
  });

  it('写读往返：保序、保留引文与 CFI', async () => {
    await setNodeSources('n1', [
      { bookId: 'bA', quote: '注意力残留会持续占用认知带宽。', cfi: 'epubcfi(/6/4!/4/2/1:0)' },
      { bookId: 'bA', quote: '前额叶的判断力随之下降。', cfi: 'epubcfi(/6/4!/4/2/3:0)' },
    ]);
    const out = await getNodeSources('n1');
    expect(out).toEqual([
      { bookId: 'bA', quote: '注意力残留会持续占用认知带宽。', cfi: 'epubcfi(/6/4!/4/2/1:0)' },
      { bookId: 'bA', quote: '前额叶的判断力随之下降。', cfi: 'epubcfi(/6/4!/4/2/3:0)' },
    ]);
  });

  it('覆盖式写：二次 set 清掉旧来源、只留新的', async () => {
    await setNodeSources('n1', [{ bookId: 'bA', quote: '旧', cfi: 'epubcfi(/x)' }]);
    await setNodeSources('n1', [{ bookId: 'bB', quote: '新', cfi: null }]);
    const out = await getNodeSources('n1');
    expect(out).toEqual([{ bookId: 'bB', quote: '新', cfi: null }]);
  });

  it('转写来源 cfi 可为 null（跳转走时间码）', async () => {
    await setNodeSources('vid', [{ bookId: 'bV', quote: '第 3 分钟讲到心流', cfi: null }]);
    expect(await getNodeSources('vid')).toEqual([{ bookId: 'bV', quote: '第 3 分钟讲到心流', cfi: null }]);
  });

  it('节点隔离：set n1 不影响 n2', async () => {
    await setNodeSources('n1', [{ bookId: 'bA', quote: 'a', cfi: null }]);
    await setNodeSources('n2', [{ bookId: 'bB', quote: 'b', cfi: null }]);
    expect(await getNodeSources('n1')).toEqual([{ bookId: 'bA', quote: 'a', cfi: null }]);
    expect(await getNodeSources('n2')).toEqual([{ bookId: 'bB', quote: 'b', cfi: null }]);
  });
});
