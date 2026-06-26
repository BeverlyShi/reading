/**
 * canvasService.merge.test.ts — BEV-200 / 去重①（BEV-202）软合并数据层行为验收
 *
 * 仿 canvasService.acceptance.test.ts：用 node:sqlite（真实 SQLite）替换 plugin-sql，驱动**生产代码本身**
 * 跑完整链：getDb() → 真实迁移链 → insertCluster() → mergeNodes/setMergePrimary/dissolveMergeGroup/unmergeNode
 * /deleteNode/deleteCluster。覆盖 BEV-202 验收：
 *
 *   AC-出生批次：新提炼的节点 birth_batch_id = 所属簇 id（插入路径已接上）。
 *   AC-软合并：两节点结成组，主标记正确，底层节点都在（不销毁）。
 *   AC-×N 自动：删一个成员，组自动归一化（剩 ≤1 退回独立）。
 *   AC-改主 / 解散 / 拆单张：均可，底层节点全程不丢。
 *   AC-跨批次删除：删一个批次，别批次的合并成员降级保留、其连线不破坏（完整体验 BEV-205，此处验数据不被弄坏）。
 *   AC-守卫：少于两个节点 / 节点不存在 → 抛错。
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
import {
  insertCluster, loadCanvas, mergeNodes, setMergePrimary, dissolveMergeGroup, unmergeNode,
  deleteNode, deleteCluster,
  loadPendingSuggestions, applyMergeSuggestion, dismissSuggestion, undoAutoMerge,
  getClusterMergeImpact,
  type CanvasCluster, type CanvasNode, type CanvasEdge,
} from '../canvasService';

const BOOK_SCOPE = { kind: 'book' as const, id: 'book-merge-1' };

const BOOK = 'book-merge-1';
let seq = 0;

const mkCluster = (id: string): CanvasCluster => ({
  id, bookId: BOOK, projectId: null, sourceBookId: BOOK, sourceMessageId: `msg-${id}`, sourceQuote: null,
  title: null, clusterSource: 'ai', parentClusterId: null, islandId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});
const mkNode = (id: string, clusterId: string): CanvasNode => ({
  id, bookId: BOOK, projectId: null, clusterId, label: id, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});

/** 读回若干节点的合并态（按 id 升序）；返回的行存在 = 该节点存活 */
async function raw(ids: string[]) {
  const db = await getDb();
  const ph = ids.map(() => '?').join(',');
  return db.select<Array<{ id: string; merge_group_id: string | null; merge_is_primary: number }>>(
    `SELECT id, merge_group_id, merge_is_primary FROM canvas_nodes WHERE id IN (${ph}) ORDER BY id`, ids,
  );
}
/** 组内存活成员数（= ×N 的派生口径） */
async function groupCount(groupId: string): Promise<number> {
  const db = await getDb();
  const [{ n }] = await db.select<Array<{ n: number }>>(
    'SELECT COUNT(*) AS n FROM canvas_nodes WHERE merge_group_id = ? AND is_deleted = 0', [groupId],
  );
  return n;
}

/** 直插一条 pending 建议（模拟 203 引擎的产出，供 204-B 生命周期测试） */
async function seedSuggestion(id: string, existingId: string, newId: string, action = 'confirm_merge', verdict = 'duplicate', dupBlocks = '[0]') {
  const db = await getDb();
  await db.execute(
    `INSERT INTO canvas_merge_suggestions (id, book_id, project_id, existing_node_id, new_node_id, verdict, action, status, merge_group_id, dup_blocks, created_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
    [id, BOOK, existingId, newId, verdict, action, dupBlocks, ++seq],
  );
}

beforeEach(async () => {
  const db = await getDb();
  await db.execute('DELETE FROM canvas_merge_suggestions');
  await db.execute('DELETE FROM canvas_edges');
  await db.execute('DELETE FROM canvas_nodes');
  await db.execute('DELETE FROM canvas_clusters');
});

describe('BEV-202 出生批次', () => {
  it('新提炼的节点 birth_batch_id = 所属簇 id（loadCanvas 读得到）', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA')], []);
    const { nodes } = await loadCanvas(BOOK);
    const byId = new Map(nodes.map(n => [n.id, n]));
    expect(byId.get('nA1')?.birthBatchId).toBe('cA');
    expect(byId.get('nA2')?.birthBatchId).toBe('cA');
    // 默认未合并
    expect(byId.get('nA1')?.mergeGroupId ?? null).toBe(null);
    expect(byId.get('nA1')?.mergeIsPrimary).toBe(false);
  });
});

describe('BEV-202 软合并 / 拆分', () => {
  it('合并两张：同组、主标记正确、底层两张都在', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA')], []);
    const groupId = await mergeNodes('nA1', ['nA2']);
    expect(groupId).toBeTruthy();

    const rows = await raw(['nA1', 'nA2']);
    expect(rows.length).toBe(2); // 底层节点不销毁
    expect(rows.every(r => r.merge_group_id === groupId)).toBe(true);
    expect(rows.find(r => r.id === 'nA1')?.merge_is_primary).toBe(1);
    expect(rows.find(r => r.id === 'nA2')?.merge_is_primary).toBe(0);
    expect(await groupCount(groupId)).toBe(2); // ×N = 2
  });

  it('改主：组内代表可切换', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA')], []);
    await mergeNodes('nA1', ['nA2']);
    await setMergePrimary('nA2');
    const rows = await raw(['nA1', 'nA2']);
    expect(rows.find(r => r.id === 'nA1')?.merge_is_primary).toBe(0);
    expect(rows.find(r => r.id === 'nA2')?.merge_is_primary).toBe(1);
  });

  it('删一个成员：剩一张自动退回独立，底层不丢，×N 减一', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA')], []);
    await mergeNodes('nA1', ['nA2']);
    await deleteNode('nA2');

    const rows = await raw(['nA1', 'nA2']);
    expect(rows.length).toBe(1); // nA2 删除，nA1 仍在
    expect(rows[0].id).toBe('nA1');
    expect(rows[0].merge_group_id).toBe(null); // 剩一张 → 整组解散
    expect(rows[0].merge_is_primary).toBe(0);
  });

  it('解散整组：成员都退回独立，节点都在', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA')], []);
    const groupId = await mergeNodes('nA1', ['nA2']);
    await dissolveMergeGroup(groupId);
    const rows = await raw(['nA1', 'nA2']);
    expect(rows.length).toBe(2);
    expect(rows.every(r => r.merge_group_id === null && r.merge_is_primary === 0)).toBe(true);
  });

  it('拆出单张（3 成员）：移走主后组内另立新主，其余仍合并', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA'), mkNode('nA3', 'cA')], []);
    const groupId = await mergeNodes('nA1', ['nA2', 'nA3']); // 主 nA1
    await unmergeNode('nA1');

    const rows = await raw(['nA1', 'nA2', 'nA3']);
    const nA1 = rows.find(r => r.id === 'nA1')!;
    expect(nA1.merge_group_id).toBe(null); // 拆出 → 独立
    const rest = rows.filter(r => r.id !== 'nA1');
    expect(rest.every(r => r.merge_group_id === groupId)).toBe(true); // 其余仍合并
    expect(rest.filter(r => r.merge_is_primary === 1).length).toBe(1); // 组内恰一个新主
    expect(await groupCount(groupId)).toBe(2);
  });
});

describe('BEV-202 删除按底层节点正确作用', () => {
  it('删一个批次：别批次的合并成员降级保留，其连线不破坏', async () => {
    // 批次 A：nA1；批次 B：nB1；批次 C：nC1。nB1—nC1 有连线。nA1 与 nB1 合并。
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await insertCluster(mkCluster('cB'), [mkNode('nB1', 'cB')], []);
    const edge: CanvasEdge = {
      id: 'eBC', bookId: BOOK, projectId: null, sourceNodeId: 'nB1', targetNodeId: 'nC1',
      sourceKind: 'node', targetKind: 'node', sourceHandle: null, targetHandle: null,
      relationshipLabel: '支撑', relationshipType: 'supports',
      evidenceQuote: null, edgeSource: 'user', createdAt: ++seq,
    };
    await insertCluster(mkCluster('cC'), [mkNode('nC1', 'cC')], [edge]);

    await mergeNodes('nA1', ['nB1']); // 跨批次合并：组 = {nA1(主), nB1}

    await deleteCluster('cA'); // 删掉批次 A

    const rows = await raw(['nA1', 'nB1', 'nC1']);
    expect(rows.find(r => r.id === 'nA1')).toBeUndefined(); // 批次 A 的节点已删
    const nB1 = rows.find(r => r.id === 'nB1')!;
    expect(nB1).toBeTruthy();                 // 别批次成员降级保留，不整张消失
    expect(nB1.merge_group_id).toBe(null);    // 组只剩一张 → 解散
    expect(rows.find(r => r.id === 'nC1')).toBeTruthy();

    // nB1—nC1 的连线没被误删
    const db = await getDb();
    const edges = await db.select<Array<{ id: string }>>('SELECT id FROM canvas_edges WHERE id = ?', ['eBC']);
    expect(edges.length).toBe(1);
  });
});

describe('BEV-202 合并守卫', () => {
  it('少于两个节点 → 抛错', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await expect(mergeNodes('nA1', [])).rejects.toThrow();
  });

  it('节点不存在 → 抛错', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await expect(mergeNodes('nA1', ['ghost'])).rejects.toThrow();
  });
});

describe('BEV-204-B 建议生命周期', () => {
  it('loadPendingSuggestions 返回 pending 建议并带两端节点；端点已删的跳过', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await insertCluster(mkCluster('cB'), [mkNode('nB1', 'cB')], []);
    await seedSuggestion('sg1', 'nA1', 'nB1');
    await seedSuggestion('sg2', 'nA1', 'ghost'); // 端点不存在 → 应被跳过

    const list = await loadPendingSuggestions(BOOK_SCOPE);
    expect(list.map(s => s.id)).toEqual(['sg1']);
    expect(list[0].existing.id).toBe('nA1');
    expect(list[0].candidate.id).toBe('nB1');
    expect(list[0].dupBlocks).toEqual([0]);
  });

  it('applyMergeSuggestion → 软合并两节点 + 建议转 applied（不再 pending）', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await insertCluster(mkCluster('cB'), [mkNode('nB1', 'cB')], []);
    await seedSuggestion('sg1', 'nA1', 'nB1');

    await applyMergeSuggestion('sg1');

    const rows = await raw(['nA1', 'nB1']);
    expect(rows[0].merge_group_id).toBeTruthy();
    expect(rows[0].merge_group_id).toBe(rows[1].merge_group_id); // 同组
    expect(await loadPendingSuggestions(BOOK_SCOPE)).toHaveLength(0); // 不再待确认
  });

  it('dismissSuggestion → 标 dismissed、不动节点、不再 pending', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await insertCluster(mkCluster('cB'), [mkNode('nB1', 'cB')], []);
    await seedSuggestion('sg1', 'nA1', 'nB1');

    await dismissSuggestion('sg1');

    expect(await loadPendingSuggestions(BOOK_SCOPE)).toHaveLength(0);
    expect((await raw(['nB1']))[0].merge_group_id).toBe(null); // 节点未被合并
  });

  it('undoAutoMerge → 把副卡拆出合并组（剩一张则解散）', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await insertCluster(mkCluster('cB'), [mkNode('nB1', 'cB')], []);
    await mergeNodes('nA1', ['nB1']); // 模拟静默已合
    await seedSuggestion('sg1', 'nA1', 'nB1', 'auto_merged');

    await undoAutoMerge('sg1');

    const rows = await raw(['nA1', 'nB1']);
    expect(rows.every(r => r.merge_group_id === null)).toBe(true); // 拆出后剩一张 → 整组解散
  });
});

describe('BEV-205 删批次的降级保留影响', () => {
  it('跨批次合并 → 返回删后会保留的合并卡标题', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    await insertCluster(mkCluster('cB'), [mkNode('nB1', 'cB')], []);
    await mergeNodes('nA1', ['nB1']); // 跨批次合并

    expect((await getClusterMergeImpact('cA')).survivingLabels).toEqual(['nB1']); // 删 cA → nB1 保留
    expect((await getClusterMergeImpact('cB')).survivingLabels).toEqual(['nA1']); // 删 cB → nA1 保留
  });

  it('组成员都在本批 → 无降级保留（整组随删消失）', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA'), mkNode('nA2', 'cA')], []);
    await mergeNodes('nA1', ['nA2']);
    expect((await getClusterMergeImpact('cA')).survivingLabels).toEqual([]);
  });

  it('无合并 → 空', async () => {
    await insertCluster(mkCluster('cA'), [mkNode('nA1', 'cA')], []);
    expect((await getClusterMergeImpact('cA')).survivingLabels).toEqual([]);
  });
});
