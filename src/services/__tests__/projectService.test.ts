/**
 * projectService.test.ts — 项目落库层验收（BEV-176 / B-2 · D1）
 *
 * 用 node:sqlite（真实 SQLite + 真实迁移链 v1–v21）驱动生产 projectService，覆盖：
 *   - v21：projects.is_deleted 列 + 部分唯一索引「一主题一项目」（仅约束活项目）。
 *   - createEmptyProject / promoteTopicToProject（新建 + 幂等 + 解散后可再升级）。
 *   - listProjects / getProjectStats 统计口径；getDissolveImpact 删/留计数。
 *   - dissolveProject / restoreProject → invoke 契约（projectId）。
 * 解散/撤销的真实 SQL 由 Rust 测试（dissolve_tests）覆盖；此处只校验 JS→Rust 调用约定 +
 * 用直写 is_deleted 模拟解散效果验证「再升级」。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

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
  createEmptyProject, promoteTopicToProject, listProjects,
  getProjectStats, getDissolveImpact, dissolveProject, restoreProject,
} from '../projectService';

type Db = Awaited<ReturnType<typeof getDb>>;

async function seedTopic(db: Db, id: string, name: string) {
  await db.execute('INSERT INTO topics (id, name, created_at, updated_at) VALUES (?,?,?,?)', [id, name, 0, 0]);
}
async function seedBook(db: Db, id: string, topicId: string | null) {
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES (?,?,?,?,?)',
    [id, `/${id}.epub`, id, 0, topicId],
  );
}
async function seedNode(db: Db, o: { id: string; bookId?: string | null; projectId?: string | null; source?: 'ai' | 'user'; derivedFrom?: string | null }) {
  await db.execute(
    `INSERT INTO canvas_nodes (id, book_id, project_id, label, node_source, position_x, position_y, position_locked, is_deleted, derived_from_node_id, created_at)
     VALUES (?,?,?,?,?,0,0,0,0,?,0)`,
    [o.id, o.bookId ?? null, o.projectId ?? null, o.id, o.source ?? 'ai', o.derivedFrom ?? null],
  );
}

beforeEach(async () => {
  const db = await getDb();
  for (const t of ['canvas_edges', 'canvas_nodes', 'canvas_clusters', 'canvas_layout',
                   'project_node_overrides', 'project_books', 'synthesis_sources', 'projects', 'books', 'topics']) {
    await db.execute(`DELETE FROM ${t}`);
  }
  invokeMock.mockReset();
});

describe('createEmptyProject', () => {
  it('落库空项目（无主题），listProjects 归为 empty', async () => {
    const id = await createEmptyProject('我的研究');
    const list = await listProjects();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id, name: '我的研究', kind: 'empty', sourceTopicId: null });
  });
});

describe('promoteTopicToProject（AC2 一主题一项目）', () => {
  it('新建研究型项目：名=主题名，灌入该主题所有书', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '注意力与睡眠');
    await seedBook(db, 'bookA', 't1');
    await seedBook(db, 'bookB', 't1');
    await seedBook(db, 'bookC', null); // 别的主题，不应灌入

    const r = await promoteTopicToProject('t1');
    expect(r.created).toBe(true);
    expect(r.name).toBe('注意力与睡眠');

    const list = await listProjects();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'research', sourceTopicId: 't1' });
    expect(list[0].sourceBookIds.sort()).toEqual(['bookA', 'bookB']);
  });

  it('幂等：同主题二次升级直接返回已有项目（不新建）', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    const first = await promoteTopicToProject('t1');
    const second = await promoteTopicToProject('t1');
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);
    expect(await listProjects()).toHaveLength(1);
  });

  it('解散后释放占用：同主题可再次升级为新项目', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    const first = await promoteTopicToProject('t1');
    // 模拟解散（真实解散走 Rust；此处直写 is_deleted 验证再升级）
    await db.execute('UPDATE projects SET is_deleted = 1 WHERE id = ?', [first.id]);
    const again = await promoteTopicToProject('t1');
    expect(again.created).toBe(true);
    expect(again.id).not.toBe(first.id);
    // 活项目列表只剩新的
    const list = await listProjects();
    expect(list.map(p => p.id)).toEqual([again.id]);
  });

  it('DB 部分唯一索引兜底：两个活项目挂同一主题 → 第二条写入被拒', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    await db.execute('INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?,?,?,0,?,?)', ['p1', 'A', 't1', 0, 0]);
    await expect(
      db.execute('INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?,?,?,0,?,?)', ['p2', 'B', 't1', 0, 0]),
    ).rejects.toThrow();
  });
});

describe('getProjectStats / listProjects 统计口径', () => {
  it('研究型：N 来源 / M 节点(成员live∪project锚) / K 归纳 / 手建 / 跨书连线 / 领地', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    await seedBook(db, 'A', 't1');
    const r = await promoteTopicToProject('t1'); // 项目挂书 A
    const pid = r.id;
    // 成员书 A 的 live 节点（BEV-160 策展模型：需纳入才计入全景口径；
    // 此处节点在 promote 之后才 seed，故显式纳入，模拟「种子书整张纳入」的等价结果）
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'a2', bookId: 'A' });
    await db.execute(
      `INSERT INTO project_node_inclusions (project_id, book_id, target_kind, target_id, added_at) VALUES (?,?, 'node', ?, 0), (?,?, 'node', ?, 0)`,
      [pid, 'A', 'a1', pid, 'A', 'a2'],
    );
    // project 锚产出
    await seedNode(db, { id: 'synth1', projectId: pid, source: 'ai' });
    await seedNode(db, { id: 'user1', projectId: pid, source: 'user' });
    await db.execute('INSERT INTO canvas_clusters (id, project_id, cluster_source, position_x, position_y, position_locked, is_deleted, created_at) VALUES (?,?,?,0,0,0,0,0)', ['terr', pid, 'ai']);
    await db.execute('INSERT INTO canvas_edges (id, project_id, source_node_id, target_node_id, source_kind, target_kind, edge_source, is_deleted, created_at) VALUES (?,?,?,?,?,?,?,0,0)', ['cross', pid, 'a1', 'synth1', 'node', 'node', 'user']);

    const stats = await getProjectStats(pid);
    expect(stats.sourceCount).toBe(1);
    expect(stats.nodeCount).toBe(4);       // a1,a2,synth1,user1
    expect(stats.synthCount).toBe(1);
    expect(stats.userNodeCount).toBe(1);
    expect(stats.crossEdgeCount).toBe(1);
    expect(stats.territoryCount).toBe(1);
  });
});

describe('getDissolveImpact', () => {
  it('返回删除组计数 + 保留组成员书数 + 收尾分叉元信息', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    await seedBook(db, 'A', 't1');
    const r = await promoteTopicToProject('t1');
    await seedNode(db, { id: 'synth1', projectId: r.id, source: 'ai' });
    await seedNode(db, { id: 'user1', projectId: r.id, source: 'user' });

    const impact = await getDissolveImpact(r.id);
    expect(impact).toMatchObject({
      projectId: r.id, kind: 'research', sourceTopicId: 't1',
      synthCount: 1, userNodeCount: 1, sourceBookCount: 1,
    });
  });

  it('不存在/已软删项目 → null', async () => {
    expect(await getDissolveImpact('nope')).toBeNull();
  });
});

describe('dissolveProject / restoreProject → invoke 契约', () => {
  it('以 projectId 调用对应 Rust 命令', async () => {
    await dissolveProject('P1');
    expect(invokeMock).toHaveBeenCalledWith('dissolve_project', { projectId: 'P1' });
    await restoreProject('P1');
    expect(invokeMock).toHaveBeenCalledWith('restore_project', { projectId: 'P1' });
  });
});
