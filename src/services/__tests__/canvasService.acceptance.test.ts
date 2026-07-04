/**
 * canvasService.acceptance.test.ts — BEV-128 / S1 端到端验收
 *
 * 不同于 canvasService.test.ts（仅单测纯函数 parseNodeDetail），本文件用 Node 24 内置的
 * node:sqlite（真实 SQLite 引擎）替换 @tauri-apps/plugin-sql，从而驱动**生产代码本身**
 * 跑完整链路：getDb() → 真实迁移链 v1–v17 → insertCluster() → loadCanvas() → toNode() → parseNodeDetail()。
 *
 * 这样能验收单测覆盖不到的契约：
 *   AT-1 迁移：全链路迁移（含 v17 ADD COLUMN detail_json）在真实 SQLite 上无错执行，列真实存在。
 *   AT-2 富节点往返：5 种 section（含 table 二维数组、timeline 对象数组）经 TEXT 列 + JSON 无损往返。
 *   AT-3 向后兼容：迁移前的旧行（detail_json 为 NULL）读回 detail === null。
 *   AT-4 降级 + 抗毒化：损坏 / 结构非法的 detail_json 读回 null，且不影响同批健康节点、loadCanvas 不抛错。
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';

// isTauri 守卫放行（否则 insertCluster / loadCanvas 在非 Tauri 环境直接 return）
vi.mock('../env', () => ({ isTauri: () => true }));

// 用真实 node:sqlite 内存库冒充 tauri-plugin-sql 的 Database：
// execute 带参 → 单语句 prepare/run；execute 无参 → exec（迁移是多语句串）；select → prepare/all。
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
  loadCanvas, insertCluster,
  type CanvasCluster, type CanvasNode, type NodeDetail,
} from '../canvasService';

const BOOK_ID = 'book-acc-1';

/** BEV-297：写入层给每块积木补发 id;比较「内容无损往返」时剥掉 id 再深比较。 */
function stripSectionIds(detail: NodeDetail): NodeDetail {
  return { ...detail, sections: detail.sections.map(({ id: _id, ...rest }) => rest as NodeDetail['sections'][number]) };
}

/** 富节点详情样本：覆盖全部 5 种 section（含 table 二维数组、timeline 对象数组、可选 source） */
const RICH_DETAIL: NodeDetail = {
  role: 'concept',
  summary: '长期看不到尽头的高压状态',
  sections: [
    { type: 'text', title: '定义', body: '长期持续、看不到尽头的高压状态' },
    { type: 'list', title: '常见例子', items: ['与伴侣争吵', '巨额债务', '慢性疾病'] },
    { type: 'table', title: '三种压力', headers: ['类型', '临时放松'], rows: [['急性', '有效'], ['慢性', '无效']] },
    { type: 'timeline', title: '被打乱的一天', items: [{ time: '清晨', label: '精力不足' }, { time: '夜里', label: '难以入睡' }] },
    { type: 'quote', title: '书中原文', body: '只有当压力源持续很长……', source: '《忙碌的大脑》' },
  ],
};

beforeAll(async () => {
  // 触发真实迁移链（v1–v17）在内存库上执行
  const db = await getDb();
  // 插入 FK 父行（canvas_* 均 REFERENCES books(id)，PRAGMA foreign_keys=ON 会强校验）
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at) VALUES (?, ?, ?, ?)',
    [BOOK_ID, '/tmp/acc.epub', '验收样书', Date.now()],
  );
});

describe('BEV-128 / S1 端到端验收（真实 SQLite）', () => {
  it('AT-1 迁移：v17 在真实 SQLite 执行后 canvas_nodes 含 detail_json 列', async () => {
    const db = await getDb();
    const cols = await db.select<Array<{ name: string }>>("PRAGMA table_info('canvas_nodes')");
    expect(cols.map(c => c.name)).toContain('detail_json');
  });

  it('AT-2 富节点往返：5 种 section 经 insertCluster→loadCanvas 无损', async () => {
    const now = Date.now();
    const cluster: CanvasCluster = {
      id: 'c-rich', bookId: BOOK_ID, projectId: null, sourceBookId: BOOK_ID, sourceMessageId: 'm1', sourceQuote: '原文',
      title: null, clusterSource: 'ai', parentClusterId: null, islandId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: now,
    };
    const node: CanvasNode = {
      id: 'n-rich', bookId: BOOK_ID, projectId: null, clusterId: 'c-rich', label: '慢性压力',
      detail: RICH_DETAIL, nodeSource: 'ai', derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: now,
    };
    await insertCluster(cluster, [node], []);

    const data = await loadCanvas(BOOK_ID);
    const loaded = data.nodes.find(n => n.id === 'n-rich');
    expect(loaded).toBeDefined();
    // 深比较：往返后内容完全一致；BEV-297 起写入层给每块积木补发 id（内容之外的唯一差异）
    expect(stripSectionIds(loaded!.detail!)).toEqual(RICH_DETAIL);
    for (const s of loaded!.detail!.sections) expect(typeof (s as { id?: string }).id).toBe('string');
  });

  it('AT-3 向后兼容：迁移前旧行（detail_json NULL）读回 detail === null', async () => {
    const db = await getDb();
    // 模拟 v17 之前写入的旧节点：直接插入、不带 detail_json 列 → 该列为 NULL
    await db.execute(
      'INSERT INTO canvas_nodes (id, book_id, cluster_id, label, created_at) VALUES (?, ?, ?, ?, ?)',
      ['n-legacy', BOOK_ID, 'c-rich', '旧节点', Date.now()],
    );
    const data = await loadCanvas(BOOK_ID);
    const legacy = data.nodes.find(n => n.id === 'n-legacy');
    expect(legacy).toBeDefined();
    expect(legacy!.detail).toBeNull();
  });

  it('AT-4 降级 + 抗毒化：坏数据读回 null，且不连累同批健康节点、loadCanvas 不抛错', async () => {
    const db = await getDb();
    // 损坏 JSON
    await db.execute(
      'INSERT INTO canvas_nodes (id, book_id, cluster_id, label, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['n-broken', BOOK_ID, 'c-rich', '坏JSON', '{不是合法json', Date.now()],
    );
    // 合法 JSON 但结构非法（无 sections）
    await db.execute(
      'INSERT INTO canvas_nodes (id, book_id, cluster_id, label, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['n-badshape', BOOK_ID, 'c-rich', '缺sections', '{"role":"concept","summary":"x"}', Date.now()],
    );

    // 同一次 loadCanvas 里混有：健康富节点 + 旧节点 + 坏JSON + 结构非法
    const data = await loadCanvas(BOOK_ID);

    // 整批未抛错、节点齐全
    expect(data.nodes.map(n => n.id).sort()).toEqual(
      ['n-badshape', 'n-broken', 'n-legacy', 'n-rich'].sort(),
    );
    // 坏数据降级为 null
    expect(data.nodes.find(n => n.id === 'n-broken')!.detail).toBeNull();
    expect(data.nodes.find(n => n.id === 'n-badshape')!.detail).toBeNull();
    // 健康节点不受坏邻居影响，detail 依旧完整（块 id 为写入层补发，比较时剥除）
    expect(stripSectionIds(data.nodes.find(n => n.id === 'n-rich')!.detail!)).toEqual(RICH_DETAIL);
  });
});
