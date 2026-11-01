/**
 * 内置应用数据（迁移 v109 + apps/records）：迁移就位、增删改查、page 的 null / undefined 两种口径、
 * 删项目连带删记录、页面改名记录跟过去、坏 JSON 读成 {}、data 校验。
 */
import { describe, expect, it } from 'vitest';
import { latestSchemaVersion } from '../../db/node.js';
import { migrate } from '../../db/migrate.js';
import { count, makeMigratedDb } from '../../testing/db.js';
import {
  APP_RECORD_DATA_MAX_BYTES,
  createAppProject,
  createAppRecord,
  deleteAppProject,
  deleteAppRecord,
  listAppProjects,
  listAppRecords,
  moveAppRecordsPage,
  renameAppProject,
  updateAppRecord,
} from '../records.js';

describe('迁移 v109', () => {
  it('两张表与索引就位，重放无害', async () => {
    const db = await makeMigratedDb();
    expect(latestSchemaVersion()).toBe(109);
    const tables = await db.select<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('app_projects','app_records') ORDER BY name",
    );
    expect(tables.map(t => t.name)).toEqual(['app_projects', 'app_records']);
    const indexes = await db.select<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_app_%' ORDER BY name",
    );
    expect(indexes.map(i => i.name)).toEqual(['idx_app_projects_app', 'idx_app_records_app_page', 'idx_app_records_app_project']);
    await db.execute('UPDATE schema_version SET version = 108');
    await expect(migrate(db)).resolves.not.toThrow();
  });
});

describe('记录增删改查', () => {
  it('建、改、删；新的在前；data 原样往返', async () => {
    const db = await makeMigratedDb();
    const a = await createAppRecord(db, { appId: 'notes', page: 'topics/a.md', data: { text: '一' } });
    const b = await createAppRecord(db, { appId: 'notes', page: 'topics/a.md', data: { text: '二', tags: ['x'] } });
    expect(a).toMatchObject({ appId: 'notes', projectId: null, page: 'topics/a.md', data: { text: '一' } });
    expect(a.id).not.toBe(b.id);

    const list = await listAppRecords(db, { appId: 'notes' });
    expect(list.map(r => r.id)).toEqual([b.id, a.id]);

    const updated = await updateAppRecord(db, { id: a.id, data: { text: '改' } });
    expect(updated.data).toEqual({ text: '改' });
    expect(updated.updatedAt).toBeGreaterThanOrEqual(a.updatedAt);
    expect(updated.createdAt).toBe(a.createdAt);

    await deleteAppRecord(db, b.id);
    expect((await listAppRecords(db, { appId: 'notes' })).map(r => r.id)).toEqual([a.id]);
    await expect(updateAppRecord(db, { id: b.id, data: {} })).rejects.toThrow();
  });

  it('page：undefined = 所有页，null = 只要不属于页的，字符串 = 只要这一页；按 appId 分区', async () => {
    const db = await makeMigratedDb();
    const onA = await createAppRecord(db, { appId: 'notes', page: 'a.md', data: {} });
    const onB = await createAppRecord(db, { appId: 'notes', page: 'b.md', data: {} });
    const loose = await createAppRecord(db, { appId: 'notes', data: {} });
    await createAppRecord(db, { appId: 'other', page: 'a.md', data: {} });

    const ids = async (page?: string | null) => (await listAppRecords(db, { appId: 'notes', page })).map(r => r.id).sort();
    expect(await ids(undefined)).toEqual([onA.id, onB.id, loose.id].sort());
    expect(await ids(null)).toEqual([loose.id]);
    expect(await ids('a.md')).toEqual([onA.id]);
  });

  it('data 只收普通 JSON 对象，不超 64KB', async () => {
    const db = await makeMigratedDb();
    for (const data of [null, [], 'x', 1, new Date()]) {
      await expect(createAppRecord(db, { appId: 'notes', data })).rejects.toThrow();
    }
    await expect(createAppRecord(db, { appId: 'notes', data: { text: 'x'.repeat(APP_RECORD_DATA_MAX_BYTES) } })).rejects.toThrow();
    await expect(createAppRecord(db, { appId: 'Bad App', data: {} })).rejects.toThrow();
    expect(await count(db, 'SELECT COUNT(*) AS n FROM app_records')).toBe(0);
  });

  it('库里存坏的 JSON 读出来是 {}', async () => {
    const db = await makeMigratedDb();
    await db.execute(
      "INSERT INTO app_records (id, app_id, data, created_at, updated_at) VALUES ('bad', 'notes', '{oops', 0, 0), ('arr', 'notes', '[1]', 1, 1)",
    );
    const list = await listAppRecords(db, { appId: 'notes' });
    expect(list.map(r => r.data)).toEqual([{}, {}]);
  });
});

describe('项目', () => {
  it('建、改名、列；删项目连带删记录，别的记录不动', async () => {
    const db = await makeMigratedDb();
    const p = await createAppProject(db, { appId: 'notes', name: ' 读书 ', page: 'a.md' });
    const q = await createAppProject(db, { appId: 'notes', name: '工作' });
    expect(p).toMatchObject({ appId: 'notes', name: '读书', page: 'a.md' });
    expect((await renameAppProject(db, { id: q.id, name: '项目' })).name).toBe('项目');
    expect((await listAppProjects(db, 'notes')).map(x => x.name)).toEqual(['读书', '项目']);
    await expect(createAppProject(db, { appId: 'notes', name: '  ' })).rejects.toThrow();

    const inP = await createAppRecord(db, { appId: 'notes', projectId: p.id, data: {} });
    const inQ = await createAppRecord(db, { appId: 'notes', projectId: q.id, data: {} });
    const none = await createAppRecord(db, { appId: 'notes', data: {} });
    expect((await listAppRecords(db, { appId: 'notes', projectId: p.id })).map(r => r.id)).toEqual([inP.id]);
    expect((await listAppRecords(db, { appId: 'notes', projectId: null })).map(r => r.id)).toEqual([none.id]);

    await deleteAppProject(db, p.id);
    expect((await listAppProjects(db, 'notes')).map(x => x.id)).toEqual([q.id]);
    expect((await listAppRecords(db, { appId: 'notes' })).map(r => r.id).sort()).toEqual([inQ.id, none.id].sort());
  });

  it('外键 CASCADE 本身也生效：直接删项目行，记录跟着删', async () => {
    const db = await makeMigratedDb();
    const p = await createAppProject(db, { appId: 'notes', name: 'P' });
    await createAppRecord(db, { appId: 'notes', projectId: p.id, data: {} });
    await db.execute('DELETE FROM app_projects WHERE id = ?', [p.id]);
    expect(await count(db, 'SELECT COUNT(*) AS n FROM app_records')).toBe(0);
  });
});

describe('moveAppRecordsPage', () => {
  it('旧路径的记录与项目跟到新路径，别的页不动', async () => {
    const db = await makeMigratedDb();
    const r1 = await createAppRecord(db, { appId: 'notes', page: 'old.md', data: {} });
    const r2 = await createAppRecord(db, { appId: 'other', page: 'old.md', data: {} });
    const r3 = await createAppRecord(db, { appId: 'notes', page: 'keep.md', data: {} });
    const p = await createAppProject(db, { appId: 'notes', name: 'P', page: 'old.md' });

    expect(await moveAppRecordsPage(db, { from: 'old.md', to: 'new.md' })).toBe(2);
    expect((await listAppRecords(db, { appId: 'notes', page: 'new.md' })).map(r => r.id)).toEqual([r1.id]);
    expect((await listAppRecords(db, { appId: 'other', page: 'new.md' })).map(r => r.id)).toEqual([r2.id]);
    expect((await listAppRecords(db, { appId: 'notes', page: 'keep.md' })).map(r => r.id)).toEqual([r3.id]);
    expect((await listAppProjects(db, 'notes')).find(x => x.id === p.id)?.page).toBe('new.md');
    expect(await moveAppRecordsPage(db, { from: 'new.md', to: 'new.md' })).toBe(0);
  });
});
