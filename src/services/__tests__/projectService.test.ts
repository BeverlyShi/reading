// @vitest-environment node
/**
 * projectService.test.ts — 项目落库层验收（BEV-176 / B-2 · D1）
 *
 * 用 node:sqlite（真实 SQLite + 真实迁移链 v1–v21）驱动生产 projectService，覆盖：
 *   - v21：projects.is_deleted 列 + 部分唯一索引「一主题一项目」（仅约束活项目）。
 *   - promoteTopicToProject（新建 + 幂等 + 项目失活后可再升级）。
 *   - listProjects / listProjectRefs / listProjectMemberBooks 的取数口径。
 * BEV-194：「项目」对用户下线后，createEmptyProject / 解散撤销（dissolve/restore）已移除；
 * 主题删除连带项目硬删由 Rust delete_topic_tests 覆盖。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

const invokeMock = vi.fn();

vi.mock('@/platform', async importOriginal => {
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
  return {
    ...(await importOriginal<typeof import('@/platform')>()),
    openDatabase: () => FakeDb.load(),
    invoke: (...args: unknown[]) => invokeMock(...args),
  };
});

import { getDb } from '../db';
import {
  promoteTopicToProject, listProjects,
  listProjectRefs, listProjectMemberBooks,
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
beforeEach(async () => {
  const db = await getDb();
  for (const t of ['project_node_overrides', 'project_books', 'synthesis_sources',
                   'projects', 'books', 'topics']) {
    await db.execute(`DELETE FROM ${t}`);
  }
  invokeMock.mockReset();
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

  it('项目失活后释放占用：同主题可再次升级为新项目', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    const first = await promoteTopicToProject('t1');
    // 模拟项目失活（直写 is_deleted=1）：验证 promote 的「一主题一活项目」守卫放行再升级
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

describe('listProjectRefs / listProjectMemberBooks（项目范围取值域）', () => {
  it('只给活项目的 id + 名；成员书一次全量取回后按项目分组', async () => {
    const db = await getDb();
    await seedTopic(db, 't1', '主题一');
    await seedTopic(db, 't2', '主题二');
    await seedBook(db, 'A', 't1');
    await seedBook(db, 'B', 't1');
    await seedBook(db, 'C', 't2');
    const p1 = await promoteTopicToProject('t1');
    const p2 = await promoteTopicToProject('t2');

    expect((await listProjectRefs()).map(p => p.name).sort()).toEqual(['主题一', '主题二']);
    const members = await listProjectMemberBooks();
    expect(members[p1.id].sort()).toEqual(['A', 'B']);
    expect(members[p2.id]).toEqual(['C']);

    // 解散的项目不进取值域（成员行还在表里，调用方按活项目清单取用）
    await db.execute('UPDATE projects SET is_deleted = 1 WHERE id = ?', [p2.id]);
    expect((await listProjectRefs()).map(p => p.id)).toEqual([p1.id]);
  });
});
