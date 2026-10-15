/**
 * pageAttribution.test.ts — 编辑者归属的对账逻辑（问题导向知识库 · 批 2d）
 *
 * ports 接真 sqlite（node:sqlite 内存库 + 生产迁移），这样 upsert 与批量语句的 SQL
 * 本身也一并验到；表结构漂了测试就红。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import { hashContent, markUserEdit, moveRelState, reconcile, type PageAttributionPorts } from '../pageAttribution';

const ROOT = '/wiki';

function makePorts() {
  const sqlite = new DatabaseSync(':memory:');
  const exec = {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
  const ports: PageAttributionPorts = {
    select: exec.select,
    executeBatch: async (statements: BatchStatement[]) => {
      for (const s of statements) await exec.execute(s.sql, s.params);
    },
  };
  return { ports, exec };
}

describe('hashContent', () => {
  it('同内容同指纹，改一个字就变', async () => {
    expect(await hashContent('abc')).toBe(await hashContent('abc'));
    expect(await hashContent('abc')).not.toBe(await hashContent('abd'));
    expect((await hashContent('abc')).length).toBe(64);
  });
});

describe('reconcile', () => {
  let ports: PageAttributionPorts;
  let exec: ReturnType<typeof makePorts>['exec'];

  beforeEach(async () => {
    ({ ports, exec } = makePorts());
    await migrate(exec as unknown as Parameters<typeof migrate>[0]);
  });

  const rows = () => exec.select<Array<{ rel: string; last_seen_hash: string; edited_by_user: number; edited_by_ai: number }>>(
    'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai FROM wiki_page_state ORDER BY rel',
  );

  it('新页：库里没有的页面视为 AI 凭空写出来的', async () => {
    const attribution = await reconcile(ROOT, [{ rel: 'questions/a.md', content: '正文' }], ports);
    expect(attribution.get('questions/a.md')).toEqual({ user: false, ai: true });
    expect(await rows()).toEqual([
      { rel: 'questions/a.md', last_seen_hash: await hashContent('正文'), edited_by_user: 0, edited_by_ai: 1 },
    ]);
  });

  it('内容变了：打 AI 标并推进指纹，用户标位保留', async () => {
    await markUserEdit(ROOT, 'questions/a.md', '第一版', ports);
    const attribution = await reconcile(ROOT, [{ rel: 'questions/a.md', content: '第二版' }], ports);

    expect(attribution.get('questions/a.md')).toEqual({ user: true, ai: true });
    const [row] = await rows();
    expect(row.last_seen_hash).toBe(await hashContent('第二版'));
    expect(row.edited_by_user).toBe(1);
    expect(row.edited_by_ai).toBe(1);
  });

  it('内容没变：一个字都不动', async () => {
    await reconcile(ROOT, [{ rel: 'questions/a.md', content: '正文' }], ports);
    const before = await rows();
    const attribution = await reconcile(ROOT, [{ rel: 'questions/a.md', content: '正文' }], ports);
    expect(await rows()).toEqual(before);
    expect(attribution.get('questions/a.md')).toEqual({ user: false, ai: true });
  });

  it('存量用户页没有快照：内容没变时对账把当前全文补记成快照', async () => {
    await markUserEdit(ROOT, 'questions/a.md', '用户写的', ports);
    await exec.execute('UPDATE wiki_page_state SET review_snapshot = NULL, reviewed_at = NULL');
    await reconcile(ROOT, [{ rel: 'questions/a.md', content: '用户写的' }], ports);
    const [row] = await exec.select<Array<{ review_snapshot: string | null; edited_by_ai: number }>>(
      'SELECT review_snapshot, edited_by_ai FROM wiki_page_state WHERE rel = ?', ['questions/a.md'],
    );
    expect(row.review_snapshot).toBe('用户写的');
    expect(row.edited_by_ai).toBe(0);
  });

  it('存量用户页没有快照但内容已经变了：不补快照（不知道用户那一版是什么），只打 AI 标', async () => {
    await markUserEdit(ROOT, 'questions/a.md', '用户写的', ports);
    await exec.execute('UPDATE wiki_page_state SET review_snapshot = NULL, reviewed_at = NULL');
    await reconcile(ROOT, [{ rel: 'questions/a.md', content: 'AI 改过的' }], ports);
    const [row] = await exec.select<Array<{ review_snapshot: string | null; edited_by_ai: number }>>(
      'SELECT review_snapshot, edited_by_ai FROM wiki_page_state WHERE rel = ?', ['questions/a.md'],
    );
    expect(row.review_snapshot).toBeNull();
    expect(row.edited_by_ai).toBe(1);
  });

  it('AI 写的页没有快照：对账不补（没有用户内容就不审）', async () => {
    await reconcile(ROOT, [{ rel: 'questions/ai.md', content: 'AI 写的' }], ports);
    await reconcile(ROOT, [{ rel: 'questions/ai.md', content: 'AI 写的' }], ports);
    const [row] = await exec.select<Array<{ review_snapshot: string | null }>>(
      'SELECT review_snapshot FROM wiki_page_state WHERE rel = ?', ['questions/ai.md'],
    );
    expect(row.review_snapshot).toBeNull();
  });

  it('用户刚保存过：紧接着的对账不把自己的保存误判成 AI', async () => {
    await markUserEdit(ROOT, 'questions/a.md', '用户写的');
    // 上一行走默认 ports（非 Tauri 环境下是空实现），这里换成真库再来一次
    await markUserEdit(ROOT, 'questions/a.md', '用户写的', ports);
    const attribution = await reconcile(ROOT, [{ rel: 'questions/a.md', content: '用户写的' }], ports);

    expect(attribution.get('questions/a.md')).toEqual({ user: true, ai: false });
    const [row] = await rows();
    expect(row.edited_by_ai).toBe(0);
  });

  it('从磁盘消失的页面记录保留，仍出现在归属里', async () => {
    await reconcile(ROOT, [
      { rel: 'questions/a.md', content: 'A' },
      { rel: 'questions/b.md', content: 'B' },
    ], ports);
    const attribution = await reconcile(ROOT, [{ rel: 'questions/a.md', content: 'A' }], ports);

    expect((await rows()).map(r => r.rel)).toEqual(['questions/a.md', 'questions/b.md']);
    expect(attribution.get('questions/b.md')).toEqual({ user: false, ai: true });
  });

  it('只看当前根：别的根的同名页不干扰', async () => {
    await markUserEdit('/other', 'questions/a.md', '别处的', ports);
    const attribution = await reconcile(ROOT, [{ rel: 'questions/a.md', content: '这里的' }], ports);

    expect(attribution.size).toBe(1);
    expect(attribution.get('questions/a.md')).toEqual({ user: false, ai: true });
  });
});

describe('markUserEdit', () => {
  it('重复保存只有一行，AI 标位不被抹掉', async () => {
    const { ports, exec } = makePorts();
    await migrate(exec as unknown as Parameters<typeof migrate>[0]);

    await reconcile('/wiki', [{ rel: 'questions/a.md', content: 'AI 写的' }], ports);
    await markUserEdit('/wiki', 'questions/a.md', '用户改的', ports);
    await markUserEdit('/wiki', 'questions/a.md', '用户又改的', ports);

    const rows = await exec.select<Array<{ edited_by_user: number; edited_by_ai: number; last_seen_hash: string }>>(
      'SELECT edited_by_user, edited_by_ai, last_seen_hash FROM wiki_page_state',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].edited_by_user).toBe(1);
    expect(rows[0].edited_by_ai).toBe(1);
    expect(rows[0].last_seen_hash).toBe(await hashContent('用户又改的'));
  });

  it('新建行与更新行都把审查快照推到这一版全文', async () => {
    const { ports, exec } = makePorts();
    await migrate(exec as unknown as Parameters<typeof migrate>[0]);
    const snapshotRows = () => exec.select<Array<{ rel: string; review_snapshot: string | null; reviewed_at: number | null }>>(
      'SELECT rel, review_snapshot, reviewed_at FROM wiki_page_state ORDER BY rel',
    );

    // 新建行
    await markUserEdit('/wiki', 'questions/new.md', '新建的', ports);
    // 更新行：对账先插了一行（没有快照），用户再保存
    await reconcile('/wiki', [{ rel: 'questions/old.md', content: 'AI 写的' }], ports);
    expect((await snapshotRows())[1].review_snapshot).toBeNull();
    await markUserEdit('/wiki', 'questions/old.md', '用户改的', ports);

    const [created, updated] = await snapshotRows();
    expect(created.review_snapshot).toBe('新建的');
    expect(created.reviewed_at).toEqual(expect.any(Number));
    expect(updated.review_snapshot).toBe('用户改的');
    expect(updated.reviewed_at).toEqual(expect.any(Number));
  });

  it('外部改动对账不碰快照：快照停在用户上次保存的那一版', async () => {
    const { ports, exec } = makePorts();
    await migrate(exec as unknown as Parameters<typeof migrate>[0]);

    await markUserEdit('/wiki', 'questions/a.md', '用户写的', ports);
    await reconcile('/wiki', [{ rel: 'questions/a.md', content: 'AI 改的' }], ports);

    const [row] = await exec.select<Array<{ review_snapshot: string | null }>>('SELECT review_snapshot FROM wiki_page_state');
    expect(row.review_snapshot).toBe('用户写的');
  });
});

describe('moveRelState', () => {
  it('审查快照正是迁移前那一版就换成迁移后的全文；已有待审查改动的快照原样带走', async () => {
    const { ports, exec } = makePorts();
    await migrate(exec as unknown as Parameters<typeof migrate>[0]);

    // 用户写过、没有待审查改动：迁移顺手加的出处行不该变成一条「新增」
    await markUserEdit('/wiki', 'sources/a.md', '用户写的', ports);
    await moveRelState('/wiki', 'sources/a.md', '输出/a.md', { from: '用户写的', to: '[[book:b1]]\n\n用户写的' }, ports);
    // 外部改过、还没审：快照停在用户那一版，改动照旧待审查
    await markUserEdit('/wiki', 'sources/b.md', '用户那一版', ports);
    await reconcile('/wiki', [{ rel: 'sources/b.md', content: 'AI 改的' }], ports);
    await moveRelState('/wiki', 'sources/b.md', '输出/b.md', { from: 'AI 改的', to: '[[book:b1]]\n\nAI 改的' }, ports);

    const rows = await exec.select<Array<{ rel: string; review_snapshot: string | null }>>(
      'SELECT rel, review_snapshot FROM wiki_page_state ORDER BY rel',
    );
    expect(rows).toEqual([
      { rel: '输出/a.md', review_snapshot: '[[book:b1]]\n\n用户写的' },
      { rel: '输出/b.md', review_snapshot: '用户那一版' },
    ]);
  });
});
