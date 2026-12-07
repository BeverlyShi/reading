/**
 * 数据目录隔离与实例锁（架构方案 v2 的 A1）：
 *  - 两个服务指向同一个数据目录，第二个拒绝启动（不开库、不迁移）；第一个关了第二个才能起
 *  - 持锁进程已死（或是上次开机留下的锁）可以接管
 *  - 旁路进程开库不迁移（migrate: false）；只读打开写不进去
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DataDirLockedError, startKnowledgeService } from '../../service/node/runtime.js';
import { dataLockPath, dbPath, defaultAppDataDir, isRealAppDataDir } from '../../paths.js';
import { acquireDataDirLock, readDataDirLock, tryAcquireDataDirLock, type LockHolder } from '../lock.js';
import { latestSchemaVersion, openAppDb, openNodeSqlite, readSchemaVersion } from '../node.js';

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-test-'));
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 一个刚退出的进程号：一定是死的 */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', '0']);
  return r.pid!;
}

function writeLock(h: Partial<LockHolder>): void {
  const holder: LockHolder = {
    pid: process.pid,
    kind: 'app',
    version: '0.0.1',
    startedAt: Date.now(),
    bootAt: Date.now() - Math.round(os.uptime() * 1000),
    host: os.hostname(),
    token: 'someone-else',
    ...h,
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(dataLockPath(dataDir), JSON.stringify(holder));
}

describe('数据目录锁', () => {
  it('独占：同一目录第二次拿不到，放了才能拿', () => {
    const a = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '1' });
    expect(a.lock).not.toBeNull();
    const b = tryAcquireDataDirLock(dataDir, { kind: 'mcp', version: '1' });
    expect(b.lock).toBeNull();
    expect(b.holder?.kind).toBe('app');
    a.lock!.release();
    expect(fs.existsSync(dataLockPath(dataDir))).toBe(false);
    const c = tryAcquireDataDirLock(dataDir, { kind: 'mcp', version: '1' });
    expect(c.lock).not.toBeNull();
    c.lock!.release();
  });

  it('锁文件记着进程号、版本、身份', () => {
    const { lock } = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '2.3.4', appPid: 4242 });
    const h = readDataDirLock(dataDir)!;
    expect(h).toMatchObject({ pid: process.pid, appPid: 4242, kind: 'app', version: '2.3.4' });
    lock!.release();
  });

  it('持锁进程已死：接管', () => {
    writeLock({ pid: deadPid() });
    const r = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '1' });
    expect(r.lock).not.toBeNull();
    expect(readDataDirLock(dataDir)?.pid).toBe(process.pid);
    r.lock!.release();
  });

  it('上次开机留下的锁（进程号碰巧活着也算死）：接管', () => {
    writeLock({ pid: process.ppid, bootAt: Date.now() - 30 * 86_400_000 });
    const r = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '1' });
    expect(r.lock).not.toBeNull();
    r.lock!.release();
  });

  it('同进程号但不是本进程拿的（上次崩了留下、进程号又轮到自己）：接管', () => {
    writeLock({ pid: process.pid, token: 'stale' });
    const r = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '1' });
    expect(r.lock).not.toBeNull();
    r.lock!.release();
  });

  it('持锁进程活着：等到期限还拿不到就抛，带持有者', async () => {
    writeLock({ pid: process.ppid, kind: 'mcp', version: '0.1.0' });
    const t0 = Date.now();
    const err = await acquireDataDirLock(dataDir, { kind: 'app', version: '1' }, { waitMs: 300 }).catch((e) => e);
    expect(err).toBeInstanceOf(DataDirLockedError);
    expect((err as DataDirLockedError).holder?.kind).toBe('mcp');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
    // 别人的锁没被动过
    expect(readDataDirLock(dataDir)?.token).toBe('someone-else');
  });

  it('等的时候对方放了：拿到', async () => {
    const first = tryAcquireDataDirLock(dataDir, { kind: 'mcp', version: '1' }).lock!;
    setTimeout(() => first.release(), 150);
    const second = await acquireDataDirLock(dataDir, { kind: 'app', version: '1' }, { waitMs: 2_000 });
    expect(second.holder.kind).toBe('app');
    second.release();
  });

  it('放锁只删自己的：被人接管后再放不动别人的锁', () => {
    const { lock } = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '1' });
    writeLock({ pid: process.ppid, token: 'taken-over' });
    lock!.release();
    expect(readDataDirLock(dataDir)?.token).toBe('taken-over');
  });

  it('真实数据目录的判定只看平台默认目录，不看 READING_DATA_DIR', () => {
    expect(isRealAppDataDir(defaultAppDataDir())).toBe(true);
    expect(isRealAppDataDir(dataDir)).toBe(false);
  });
});

describe('知识库服务的实例锁', () => {
  it('两个服务指向同一目录：第二个拒绝，不开库；第一个关了第二个能起', async () => {
    const dbFile = path.join(dataDir, 'app.db');
    const first = await startKnowledgeService({ appVersion: '1.0.0', dataDir, dbFile, contentMigrations: false, wikiIndex: { watch: false } });
    try {
      const err = await startKnowledgeService({ appVersion: '2.0.0', dataDir, dbFile: path.join(dataDir, 'other.db') }).catch((e) => e);
      expect(err).toBeInstanceOf(DataDirLockedError);
      expect((err as DataDirLockedError).holder).toMatchObject({ kind: 'app', version: '1.0.0', pid: process.pid });
      // 被拒的那个连库都没开
      expect(fs.existsSync(path.join(dataDir, 'other.db'))).toBe(false);
    } finally {
      first.close();
    }
    expect(fs.existsSync(dataLockPath(dataDir))).toBe(false);
    const second = await startKnowledgeService({ appVersion: '2.0.0', dataDir, dbFile, contentMigrations: false, wikiIndex: { watch: false } });
    expect(readDataDirLock(dataDir)?.version).toBe('2.0.0');
    second.close();
  });

  it('持锁的服务进程已死：新服务接管启动，锁里记着 appPid', async () => {
    writeLock({ pid: deadPid(), version: '0.9.0' });
    const s = await startKnowledgeService({
      appVersion: '1.0.0',
      dataDir,
      dbFile: ':memory:',
      contentMigrations: false,
      wikiIndex: { watch: false },
      lock: { appPid: 777 },
    });
    expect(readDataDirLock(dataDir)).toMatchObject({ pid: process.pid, appPid: 777, version: '1.0.0' });
    s.close();
  });
});

describe('旁路进程开库：不迁移', () => {
  /** 造一个停在 v1 的老库 */
  function oldDb(): void {
    const db = openNodeSqlite(dbPath(dataDir));
    void db.execute('CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1);');
    db.close();
  }

  it('migrate: false 原样沿用老版本', async () => {
    oldDb();
    const db = await openAppDb(dataDir, { migrate: false });
    expect(await readSchemaVersion(db)).toBe(1);
    expect(latestSchemaVersion()).toBeGreaterThan(1);
    db.close();
  });

  it('readOnly：不迁移，写会被 SQLite 拒绝', async () => {
    oldDb();
    const db = await openAppDb(dataDir, { readOnly: true });
    expect(await readSchemaVersion(db)).toBe(1);
    await expect(db.execute('UPDATE schema_version SET version = 2')).rejects.toThrow(/readonly|read-only/i);
    db.close();
  });
});
