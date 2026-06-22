/**
 * ensureBookProject.test.ts — BEV-246（散书 = 单成员主题）数据层验收
 *
 * 用 node:sqlite（真实 SQLite + 完整迁移链）驱动生产 projectService.ensureBookProject，覆盖：
 *   - 找或建：未归类书打开 → 建「自己的」单成员、无主题研究项目，且写入并入闸门 project_included_books。
 *   - 幂等：二次调用复用同一项目，不重复建、不重复并入。
 *   - 区分度：只匹配「单成员 + 无主题」项目，不会劫持用户手建的多书研究项目。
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
import { ensureBookProject, listProjects, getProject } from '../projectService';

type Db = Awaited<ReturnType<typeof getDb>>;

async function seedBook(db: Db, id: string, title: string, topicId: string | null = null) {
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at, topic_id) VALUES (?,?,?,?,?)',
    [id, `/${id}.epub`, title, 0, topicId],
  );
}
async function includedCount(db: Db, projectId: string, bookId: string): Promise<number> {
  const rows = await db.select<Array<{ n: number }>>(
    'SELECT COUNT(*) AS n FROM project_included_books WHERE project_id = ? AND book_id = ?',
    [projectId, bookId],
  );
  return rows[0]?.n ?? 0;
}

beforeEach(async () => {
  const db = await getDb();
  for (const t of ['canvas_edges', 'canvas_nodes', 'canvas_clusters', 'canvas_layout',
                   'project_node_overrides', 'project_included_books', 'project_node_inclusions',
                   'project_books', 'synthesis_sources', 'projects', 'books', 'topics']) {
    await db.execute(`DELETE FROM ${t}`);
  }
  invokeMock.mockReset();
});

describe('ensureBookProject（散书 = 单成员主题）', () => {
  it('未归类书 → 建单成员无主题项目（名=书名）并写入并入闸门', async () => {
    const db = await getDb();
    await seedBook(db, 'bA', '忙碌的大脑');

    const pid = await ensureBookProject('bA', '忙碌的大脑');

    const proj = await getProject(pid);
    expect(proj).not.toBeNull();
    expect(proj).toMatchObject({ kind: 'research', sourceTopicId: null, name: '忙碌的大脑' });
    expect(proj!.sourceBookIds).toEqual(['bA']);
    // 并入闸门写入 → loadProjectScope 才会显示该书的 book 锚节点
    expect(await includedCount(db, pid, 'bA')).toBe(1);
  });

  it('幂等：二次打开复用同一项目，不重复建、不重复并入', async () => {
    const db = await getDb();
    await seedBook(db, 'bA', '忙碌的大脑');

    const first = await ensureBookProject('bA', '忙碌的大脑');
    const second = await ensureBookProject('bA', '忙碌的大脑');

    expect(second).toBe(first);
    expect(await listProjects()).toHaveLength(1);
    expect(await includedCount(db, first, 'bA')).toBe(1); // INSERT OR IGNORE → 仍单行
  });

  it('区分度：不劫持用户手建的多书研究项目，另建单成员项目', async () => {
    const db = await getDb();
    await seedBook(db, 'bA', '忙碌的大脑');
    await seedBook(db, 'bB', '深度工作');
    // 用户手建的多书研究项目，含 bA + bB
    await db.execute(
      'INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?,?,NULL,0,?,?)',
      ['multi', '专注力研究', 0, 0],
    );
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,0),(?,?,0)',
      ['multi', 'bA', 'multi', 'bB']);

    const pid = await ensureBookProject('bA', '忙碌的大脑');

    expect(pid).not.toBe('multi');           // 不复用多书项目
    const proj = await getProject(pid);
    expect(proj!.sourceBookIds).toEqual(['bA']); // 新建的是单成员
    expect(await listProjects()).toHaveLength(2);
  });
});
