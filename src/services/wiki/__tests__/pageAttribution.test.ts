/**
 * pageAttribution.test.ts — 界面改盘之后的归属记账（问题导向知识库 · 批 2d；架构 v2 任务 B4 起语句在 core，经契约）
 *
 * ports 接真 sqlite（node:sqlite 内存库 + 生产迁移），记账语句用服务里同一份 core 的 localChangeStatements，
 * 这样 upsert 与批量语句的 SQL 本身也一并验到；表结构漂了测试就红。外部改动的对账在服务里（WikiIndexService.attribute），
 * 这里用 aiEditStatements 模拟它记的那一笔。
 */
import { describe, it, expect } from 'vitest';
import { hashContent, markUserEdit, moveRelStates, noteAppRewrite } from '../pageAttribution';
import { makeSqliteExec, migrateExec, noteAiEdit, sqliteStatePorts } from './sqliteStatePorts';

const ROOT = '/wiki';

async function makePorts() {
  const exec = makeSqliteExec();
  await migrateExec(exec);
  return { exec, ports: sqliteStatePorts(exec) };
}

describe('hashContent', () => {
  it('同内容同指纹，改一个字就变', async () => {
    expect(await hashContent('abc')).toBe(await hashContent('abc'));
    expect(await hashContent('abc')).not.toBe(await hashContent('abd'));
    expect((await hashContent('abc')).length).toBe(64);
  });
});

describe('markUserEdit', () => {
  it('重复保存只有一行，AI 标位不被抹掉', async () => {
    const { ports, exec } = await makePorts();

    await noteAiEdit(exec, ROOT, 'questions/a.md', 'AI 写的');
    await markUserEdit(ROOT, 'questions/a.md', '用户改的', ports);
    await markUserEdit(ROOT, 'questions/a.md', '用户又改的', ports);

    const rows = await exec.select<Array<{ edited_by_user: number; edited_by_ai: number; last_seen_hash: string }>>(
      'SELECT edited_by_user, edited_by_ai, last_seen_hash FROM wiki_page_state',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].edited_by_user).toBe(1);
    expect(rows[0].edited_by_ai).toBe(1);
    expect(rows[0].last_seen_hash).toBe(await hashContent('用户又改的'));
  });

  it('新建行与更新行都把审查快照推到这一版全文', async () => {
    const { ports, exec } = await makePorts();
    const snapshotRows = () => exec.select<Array<{ rel: string; review_snapshot: string | null; reviewed_at: number | null }>>(
      'SELECT rel, review_snapshot, reviewed_at FROM wiki_page_state ORDER BY rel',
    );

    await markUserEdit(ROOT, 'questions/new.md', '新建的', ports);
    // 更新行：对账先插了一行（没有快照），用户再保存
    await noteAiEdit(exec, ROOT, 'questions/old.md', 'AI 写的');
    expect((await snapshotRows())[1].review_snapshot).toBeNull();
    await markUserEdit(ROOT, 'questions/old.md', '用户改的', ports);

    const [created, updated] = await snapshotRows();
    expect(created.review_snapshot).toBe('新建的');
    expect(created.reviewed_at).toEqual(expect.any(Number));
    expect(updated.review_snapshot).toBe('用户改的');
    expect(updated.reviewed_at).toEqual(expect.any(Number));
  });

  it('外部改动对账不碰快照：快照停在用户上次保存的那一版', async () => {
    const { ports, exec } = await makePorts();

    await markUserEdit(ROOT, 'questions/a.md', '用户写的', ports);
    await noteAiEdit(exec, ROOT, 'questions/a.md', 'AI 改的');

    expect((await ports.reviewState(ROOT, 'questions/a.md'))).toMatchObject({
      reviewSnapshot: '用户写的', editedByUser: true, editedByAi: true, hash: await hashContent('AI 改的'),
    });
  });
});

describe('noteAppRewrite', () => {
  it('指纹正是改写前那一版就推到改写后，快照用同一个改写过一遍，标位不动', async () => {
    const { ports } = await makePorts();
    await markUserEdit(ROOT, 'a.md', '见 [[旧]]', ports);

    const rewrite = (text: string) => text.replace('[[旧]]', '[[新]]');
    await noteAppRewrite(ROOT, 'a.md', { before: '见 [[旧]]', after: '见 [[新]]' }, rewrite, ports);

    expect(await ports.reviewState(ROOT, 'a.md')).toMatchObject({
      hash: await hashContent('见 [[新]]'), reviewSnapshot: '见 [[新]]', editedByUser: true, editedByAi: false,
    });
  });

  it('上次对账之后外部又改过：指纹原样留着，下一轮对账照旧认出那次外部改动；没有行就不写', async () => {
    const { ports, exec } = await makePorts();
    await markUserEdit(ROOT, 'a.md', '用户那一版 [[旧]]', ports);
    await noteAiEdit(exec, ROOT, 'a.md', 'AI 改的 [[旧]]');

    const rewrite = (text: string) => text.replace('[[旧]]', '[[新]]');
    await noteAppRewrite(ROOT, 'a.md', { before: '盘上不是这一版', after: '改写后' }, rewrite, ports);
    await noteAppRewrite(ROOT, 'none.md', { before: 'x', after: 'y' }, rewrite, ports);

    expect(await ports.reviewState(ROOT, 'a.md')).toMatchObject({ hash: await hashContent('AI 改的 [[旧]]'), reviewSnapshot: '用户那一版 [[新]]' });
    expect(await ports.reviewState(ROOT, 'none.md')).toBeNull();
  });
});

describe('moveRelStates', () => {
  it('整行搬到新 rel（文件夹按前缀），旧行删掉；落在里面的原文位置同一笔换前缀', async () => {
    const { ports, exec } = await makePorts();
    await markUserEdit(ROOT, '甲/笔记.md', '用户写的', ports);
    await exec.execute("INSERT INTO books (id, file_path, title, created_at, rel_path) VALUES ('b1', '/wiki/甲/书.pdf', '书', 0, '甲/书.pdf')");

    await moveRelStates(ROOT, [{ from: '甲', to: '乙' }], ports);

    expect(await ports.reviewState(ROOT, '甲/笔记.md')).toBeNull();
    expect(await ports.reviewState(ROOT, '乙/笔记.md')).toMatchObject({ reviewSnapshot: '用户写的', editedByUser: true });
    expect(await exec.select('SELECT rel_path, file_path FROM books')).toEqual([{ rel_path: '乙/书.pdf', file_path: '/wiki/乙/书.pdf' }]);
  });
});
