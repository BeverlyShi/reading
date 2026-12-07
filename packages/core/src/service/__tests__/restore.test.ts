/**
 * 任务 B6：从备份恢复（两步：备份当前库 + 落待办 → 下次启动开库前换库文件）、模型用量落盘、写入流水。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { validateArgs, type Origin } from '../../api/index.js';
import { latestSchemaVersion, openNodeSqlite } from '../../db/node.js';
import { migrate } from '../../db/migrate.js';
import type { ProviderInfo } from '../../gateway/providers/index.js';
import { preRestoreBackupsDir } from '../../paths.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { usageDay } from '../modelUsage.js';
import type { DiagRecord } from '../node/diagLog.js';
import {
  PRE_RESTORE_KEEP,
  RestoreError,
  applyPendingRestore,
  hasPendingRestore,
  inspectBackup,
  listAllBackups,
  resolveBackup,
} from '../node/restore.js';
import { startKnowledgeService, type KnowledgeService } from '../node/runtime.js';
import { WriteLog, pickPaths, writeName } from '../node/writeLog.js';

let dataDir: string;
const dbFile = () => path.join(dataDir, 'reading-sby.db');

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'restore-test-'));
});
afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const start = (extra: Parameters<typeof startKnowledgeService>[0] extends infer O ? Partial<O> : never = {}) =>
  startKnowledgeService({
    appVersion: '9.9.9',
    dataDir,
    dbFile: dbFile(),
    contentMigrations: false,
    wikiIndex: { watch: false },
    doctor: false,
    ...extra,
  });

function connect(svc: KnowledgeService, origin: Origin = 'ui') {
  const [a, b] = memoryEndpointPair();
  svc.server.connect(a, origin);
  const client = createPortApiClient({ origin, connectTimeoutMs: 500, validate: validateArgs });
  client.attach(b);
  return client;
}

async function marker(svc: KnowledgeService): Promise<string | null> {
  const rows = await svc.repo.db.select<Array<{ value: string }>>("SELECT value FROM settings WHERE key = 'marker'");
  return rows[0] ? JSON.parse(rows[0].value) : null;
}
const setMarker = (svc: KnowledgeService, v: string) =>
  svc.repo.db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('marker', ?)", [JSON.stringify(v)]);

describe('从备份恢复', () => {
  it('恢复到手动备份、重启后生效；恢复前的库在 pre-restore 里，可以再恢复回来（反悔）', async () => {
    let restarts = 0;
    let svc = await start({ requestRestart: () => restarts++ });
    await setMarker(svc, 'A');
    const ui = connect(svc);
    const { path: backupPath } = await ui.call('system.backup', {});
    await setMarker(svc, 'B');

    const listed = (await ui.request('x.backup.list', {})) as { backups: Array<{ kind: string; name: string; bytes: number }>; lastRestore: unknown };
    expect(listed.lastRestore).toBeNull();
    const manual = listed.backups.find((b) => b.kind === 'manual')!;
    expect(manual.name).toBe(path.basename(backupPath));
    expect(manual.bytes).toBeGreaterThan(0);

    const r = (await ui.request('x.backup.restore', { kind: 'manual', name: manual.name })) as { preRestore: string; restarting: boolean };
    expect(r.restarting).toBe(true);
    expect(await hasPendingRestore(dataDir)).toBe(true);
    await new Promise((res) => setTimeout(res, 350));
    expect(restarts).toBe(1);
    // 待办落了，库还没动
    expect(await marker(svc)).toBe('B');
    svc.close();

    const notes: DiagRecord[] = [];
    svc = await start({ diag: { write: async (rec: DiagRecord) => void notes.push(rec) } as never });
    expect(await marker(svc)).toBe('A');
    expect(await hasPendingRestore(dataDir)).toBe(false);
    expect(notes.find((n) => n.kind === 'restore')).toMatchObject({ backupKind: 'manual', backup: manual.name, preRestore: r.preRestore });
    const ui2 = connect(svc);
    const after = (await ui2.request('x.backup.list', {})) as { backups: Array<{ kind: string; name: string }>; lastRestore: { ok: boolean; preRestore: string } };
    expect(after.lastRestore).toMatchObject({ ok: true, preRestore: r.preRestore });
    expect(after.backups.some((b) => b.kind === 'pre-restore' && b.name === r.preRestore)).toBe(true);

    // 反悔：从恢复前那份再恢复回来
    await ui2.request('x.backup.restore', { kind: 'pre-restore', name: r.preRestore });
    svc.close();
    svc = await start();
    expect(await marker(svc)).toBe('B');
    svc.close();
  });

  it('坏备份、版本更新的备份、目录外的名字：拒绝，不落待办、不备份当前库', async () => {
    const svc = await start();
    const ui = connect(svc);
    const dir = path.join(dataDir, 'backups');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'reading-sby-20260101-000000.db'), 'not a database at all, definitely not sqlite');
    await expect(ui.request('x.backup.restore', { kind: 'manual', name: 'reading-sby-20260101-000000.db' })).rejects.toMatchObject({ code: 'invalid_args' });

    const newer = path.join(dir, 'reading-sby-20260102-000000.db');
    const db = openNodeSqlite(newer);
    await migrate(db);
    await db.execute('UPDATE schema_version SET version = ?', [latestSchemaVersion() + 1]);
    db.close();
    await expect(ui.request('x.backup.restore', { kind: 'manual', name: path.basename(newer) })).rejects.toThrow(/更新版本/);

    await expect(ui.request('x.backup.restore', { kind: 'manual', name: '../reading-sby.db' })).rejects.toMatchObject({ code: 'invalid_args' });
    await expect(ui.request('x.backup.restore', { kind: 'nope', name: 'reading-sby-20260102-000000.db' })).rejects.toMatchObject({ code: 'invalid_args' });
    expect(await hasPendingRestore(dataDir)).toBe(false);
    expect(await fs.readdir(preRestoreBackupsDir(dataDir)).catch(() => [])).toEqual([]);
    svc.close();
  });

  it('换库时清掉旧库的 -wal / -shm；备份在待办之后被删了：库原样、结局记失败', async () => {
    let svc = await start();
    await setMarker(svc, 'A');
    const ui = connect(svc);
    const { path: backupPath } = await ui.call('system.backup', {});
    await setMarker(svc, 'B');
    await ui.request('x.backup.restore', { kind: 'manual', name: path.basename(backupPath) });
    svc.close();
    await fs.rm(backupPath);
    const outcome = await applyPendingRestore(dataDir, dbFile());
    expect(outcome).toMatchObject({ ok: false });
    expect(await hasPendingRestore(dataDir)).toBe(false);
    svc = await start();
    expect(await marker(svc)).toBe('B');
    svc.close();
  });

  it('恢复前备份最多留 5 份', async () => {
    const svc = await start();
    const ui = connect(svc);
    const { path: backupPath } = await ui.call('system.backup', {});
    for (let i = 0; i < PRE_RESTORE_KEEP + 2; i++) {
      await ui.request('x.backup.restore', { kind: 'manual', name: path.basename(backupPath) });
    }
    const names = (await fs.readdir(preRestoreBackupsDir(dataDir))).filter((n) => !n.startsWith('.'));
    expect(names.length).toBe(PRE_RESTORE_KEEP);
    svc.close();
  });

  it('resolveBackup / inspectBackup 的口径', async () => {
    expect(() => resolveBackup(dataDir, 'daily', 'x/../../etc.db')).toThrow(RestoreError);
    expect(() => resolveBackup(dataDir, 'daily', '.reading-sby-20260101-000000.db.partial')).toThrow(RestoreError);
    expect(resolveBackup(dataDir, 'daily', 'reading-sby-20260101-000000.db')).toBe(path.join(dataDir, 'backups', 'daily', 'reading-sby-20260101-000000.db'));
    const empty = path.join(dataDir, 'empty.db');
    openNodeSqlite(empty).close();
    expect(() => inspectBackup(empty)).toThrow(/版本信息/);
    expect(await listAllBackups(dataDir)).toEqual([]);
  });
});

describe('模型用量落盘', () => {
  it('按天 × 任务 × 模型累加；重启后 models.usage 不清零', async () => {
    let svc = await start({ models: { readKey: async (_p: ProviderInfo) => 'sk', fetch: async () => new Response('{}') } });
    let agent = connect(svc, 'agent');
    const rec = (at: number, tokens: number, ok = true) => ({
      at, source: 'agent' as const, task: 'agent', provider: 'deepseek', model: 'deepseek-flash',
      promptTokens: tokens - 1, completionTokens: 1, totalTokens: tokens, costUsd: 0.5, ok, ms: 10,
    });
    const now = Date.now();
    await agent.call('models.recordUsage', { record: rec(now, 10) });
    await agent.call('models.recordUsage', { record: rec(now, 20, false) });
    await agent.call('models.recordUsage', { record: rec(now - 3 * 86_400_000, 5) });
    svc.close();

    svc = await start();
    agent = connect(svc, 'agent');
    const ui = connect(svc);
    const usage = await ui.call('models.usage', {});
    expect(usage.all).toMatchObject({ calls: 3, failures: 1, totalTokens: 35 });
    expect(usage.all.costUsd).toBeCloseTo(1.5);
    expect(usage.byTask.agent.calls).toBe(3);
    expect(usage.byModel['deepseek/deepseek-flash'].totalTokens).toBe(35);
    // 明细只在内存：重启后为空
    expect(usage.recent).toEqual([]);

    const days = (await ui.request('x.models.usageByDay', { days: 2 })) as Array<{ day: string; calls: number; totalTokens: number }>;
    expect(days).toEqual([expect.objectContaining({ day: usageDay(new Date(now)), calls: 2, totalTokens: 30 })]);
    const month = (await ui.request('x.models.usageByDay', { days: 30 })) as unknown[];
    expect(month).toHaveLength(2);
    svc.close();
  });
});

describe('写入流水', () => {
  it('契约里的写操作记操作名、发起方、路径、结局；读操作与模型调用不记；不记正文', async () => {
    const notes: DiagRecord[] = [];
    const svc = await start({ diag: { write: async (rec: DiagRecord) => void notes.push(rec), flush: async () => {} } as never });
    const ui = connect(svc);
    await ui.call('settings.set', { key: 'ui_language', value: 'en' });
    await ui.call('system.info', {});
    await ui.request('x.sql.execute', { sql: "INSERT OR REPLACE INTO settings (key, value) VALUES ('k', '\"secret text\"')", params: [] });
    await ui.request('x.sql.execute', { sql: "UPDATE settings SET value = '1' WHERE key = 'k'", params: [] });
    await ui.request('x.sql.select', { sql: 'SELECT * FROM settings', params: [] });
    svc.close();
    const writes = notes.filter((n) => n.kind === 'write');
    expect(writes).toContainEqual(expect.objectContaining({ name: 'settings.set', origin: 'ui', ok: true }));
    expect(writes.some((w) => w.name === 'system.info')).toBe(false);
    expect(writes).toContainEqual(expect.objectContaining({ via: 'sql', name: 'INSERT settings', origin: 'ui', n: 1 }));
    expect(writes).toContainEqual(expect.objectContaining({ via: 'sql', name: 'UPDATE settings', n: 1 }));
    expect(writes.some((w) => w.name === 'SELECT settings')).toBe(false);
    expect(JSON.stringify(writes)).not.toContain('secret');
    expect(JSON.stringify(writes)).not.toContain('"en"');
  });

  it('pickPaths 只挑像路径的字段；writeName 的口径', () => {
    expect(pickPaths({ path: 'a/b.md', content: '正文', meta: { from: 'x.md', to: 'y.md', body: 'no' }, rels: ['c.md', 3] })).toEqual([
      'a/b.md', 'x.md', 'y.md', 'c.md',
    ]);
    expect(pickPaths(null)).toEqual([]);
    expect(writeName({ op: 'pages.write' })).toBe('pages.write');
    expect(writeName({ op: 'pages.get' })).toBeNull();
    expect(writeName({ op: 'models.complete' })).toBeNull();
    expect(writeName({ op: 'x.cmd', args: { cmd: 'delete_book_with_degrade' } })).toBe('x.cmd:delete_book_with_degrade');
    expect(writeName({ op: 'x.sql.execute' })).toBeNull();
  });

  it('裸 SQL 写按表与发起方并条', () => {
    const notes: DiagRecord[] = [];
    const log = new WriteLog((r) => notes.push(r), 10_000);
    for (let i = 0; i < 5; i++) log.noteSql('UPDATE books SET x = 1', 'ui', i !== 2);
    log.noteSql('UPDATE books SET x = 1', 'service', true);
    log.noteSql('select 1', 'ui', true);
    expect(notes).toEqual([]);
    log.flush();
    expect(notes).toEqual([
      { kind: 'write', via: 'sql', name: 'UPDATE books', origin: 'ui', n: 5, failed: 1 },
      { kind: 'write', via: 'sql', name: 'UPDATE books', origin: 'service', n: 1 },
    ]);
  });
});
