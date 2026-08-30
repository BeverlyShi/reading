/**
 * pageAttribution.test.ts — 编辑者归属的对账逻辑（问题导向知识库 · 批 2d）
 *
 * ports 接真 sqlite（node:sqlite 内存库 + 生产迁移），这样 upsert 与批量语句的 SQL
 * 本身也一并验到；表结构漂了测试就红。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { migrate, type BatchStatement } from '@/services/db';
import { hashContent, markUserEdit, reconcile, type PageAttributionPorts } from '../pageAttribution';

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
});
