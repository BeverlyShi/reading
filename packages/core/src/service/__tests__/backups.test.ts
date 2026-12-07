/**
 * 自动备份（任务 A2）：schema 迁移前备份、备份失败不迁移、每日备份一天一份、两类备份的份数上限。
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { latestSchemaVersion, openNodeSqlite } from '../../db/node.js';
import { migrate } from '../../db/migrate.js';
import { dailyBackupsDir, preMigrationBackupsDir } from '../../paths.js';
import {
  DAILY_KEEP_DAYS,
  DailyBackup,
  PRE_MIGRATION_KEEP,
  WEEKLY_KEEP_WEEKS,
  backupStamp,
  dailyToPrune,
  parseBackupStamp,
  pruneDailyBackups,
  prunePreMigrationBackups,
} from '../node/backups.js';
import { openRepository } from '../node/repository.js';
import { MigrationBackupError, startBlockedService, startKnowledgeService } from '../node/runtime.js';
import { memoryEndpointPair } from '../endpoint.js';
import { createPortApiClient } from '../portClient.js';
import { validateArgs } from '../../api/index.js';

let dataDir: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'backups-test-'));
});
afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const dbFile = () => path.join(dataDir, 'reading-sby.db');

/** 一个迁到最新、再把版本号拨回上一版的库：服务起来要重放最后一个迁移（v114 纯 CREATE IF NOT EXISTS，重放无害） */
async function oldDb(): Promise<number> {
  const db = openNodeSqlite(dbFile());
  await migrate(db);
  await db.execute("INSERT INTO settings (key, value) VALUES ('marker', '\"before\"')");
  const from = latestSchemaVersion() - 1;
  await db.execute('UPDATE schema_version SET version = ?', [from]);
  db.close();
  return from;
}

async function schemaVersionOf(file: string): Promise<number> {
  const db = openNodeSqlite(file);
  try {
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version');
    return Number(rows[0]?.version ?? 0);
  } finally {
    db.close();
  }
}

describe('schema 迁移前备份', () => {
  it('老库迁移前先备份一份（文件名带迁移前版本），备份里是迁移前的库', async () => {
    const from = await oldDb();
    // 迁移后服务会在后台跑一次体检并落 service/doctor-last.json：关服务前先 settle()，否则 afterEach 删目录会撞上（ENOTEMPTY）
    const s = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: dbFile(), contentMigrations: false, wikiIndex: { watch: false } });
    try {
      const files = await fs.readdir(preMigrationBackupsDir(dataDir));
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(new RegExp(`^reading-sby-v${from}-\\d{8}-\\d{6}\\.db$`));
      const backup = path.join(preMigrationBackupsDir(dataDir), files[0]);
      expect(await schemaVersionOf(backup)).toBe(from);
      const copy = openNodeSqlite(backup);
      expect(await copy.select("SELECT value FROM settings WHERE key = 'marker'")).toEqual([{ value: '"before"' }]);
      copy.close();
      // 主库迁到了最新
      const rows = await s.repo.db.select<Array<{ version: number }>>('SELECT version FROM schema_version');
      expect(rows[0].version).toBe(latestSchemaVersion());
    } finally {
      await s.settle();
      s.close();
    }
  });

  it('新装的空库（版本 0）与已是最新的库不备份', async () => {
    const s1 = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: dbFile(), contentMigrations: false, wikiIndex: { watch: false } });
    await s1.settle();
    s1.close();
    const s2 = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: dbFile(), contentMigrations: false, wikiIndex: { watch: false } });
    await s2.settle();
    s2.close();
    await expect(fs.readdir(preMigrationBackupsDir(dataDir))).rejects.toThrow();
  });

  it('备份失败：抛 MigrationBackupError，一条迁移都不跑', async () => {
    const from = await oldDb();
    // 备份目录的位置被一个普通文件占着：mkdir 失败
    await fs.mkdir(path.dirname(preMigrationBackupsDir(dataDir)), { recursive: true });
    await fs.writeFile(preMigrationBackupsDir(dataDir), 'not a dir');
    const err = await startKnowledgeService({ appVersion: '9.9.9', dataDir, dbFile: dbFile(), contentMigrations: false, wikiIndex: { watch: false } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MigrationBackupError);
    expect((err as Error).message).toContain(`v${from}`);
    expect(await schemaVersionOf(dbFile())).toBe(from);
  });

  it('停住的服务：system.info 报未就绪，裸 SQL 回备份失败的原因', async () => {
    const blocked = startBlockedService({ appVersion: '9.9.9', reason: '升级数据库前备份失败' });
    const [a, b] = memoryEndpointPair();
    blocked.server.connect(a, 'ui');
    const client = createPortApiClient({ origin: 'ui', connectTimeoutMs: 500, validate: validateArgs });
    client.attach(b);
    try {
      expect((await client.call('system.info', {})).ready).toBe(false);
      await expect(client.call('settings.get', { key: 'reader_font_size' })).rejects.toMatchObject({ code: 'unavailable' });
      await expect(client.request('x.sql.select', { sql: 'SELECT 1' })).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringContaining('备份失败'),
      });
    } finally {
      blocked.close();
    }
  });

  it('迁移前备份最多留 3 份', async () => {
    const dir = path.join(dataDir, 'pre');
    await fs.mkdir(dir);
    for (let i = 0; i < 6; i++) {
      await fs.writeFile(path.join(dir, `reading-sby-v${100 + i}-${backupStamp(new Date(2026, 0, 1 + i))}.db`), '');
    }
    await fs.writeFile(path.join(dir, 'README.txt'), '不是备份，不碰');
    await prunePreMigrationBackups(dir);
    const left = (await fs.readdir(dir)).sort();
    expect(left.filter((f) => f.endsWith('.db'))).toHaveLength(PRE_MIGRATION_KEEP);
    expect(left).toContain('README.txt');
    // 留下的是最新的三份
    expect(left.filter((f) => f.endsWith('.db')).map((f) => f.slice(0, 16))).toEqual(['reading-sby-v103', 'reading-sby-v104', 'reading-sby-v105']);
  });
});

describe('每日备份', () => {
  it('一天只备一份；备份是完整的库', async () => {
    const repo = openRepository({ file: dbFile() });
    try {
      await migrate(repo.db);
      const dir = dailyBackupsDir(dataDir);
      const now = new Date(2026, 11, 7, 10, 0, 0);
      const daily = new DailyBackup({ dir, exclusive: (fn) => repo.exclusive(fn), lastActivity: () => 0, now: () => now });
      const first = await daily.runOnce();
      expect(first).toBeTruthy();
      expect(await daily.runOnce()).toBeNull();
      expect(await fs.readdir(dir)).toHaveLength(1);
      expect(await schemaVersionOf(first!)).toBe(latestSchemaVersion());
    } finally {
      repo.close();
    }
  });

  it('计时：启动后等够空闲才备份', async () => {
    const repo = openRepository({ file: dbFile() });
    try {
      await migrate(repo.db);
      const dir = dailyBackupsDir(dataDir);
      let busyUntil = Date.now() + 80;
      const daily = new DailyBackup({
        dir,
        exclusive: (fn) => repo.exclusive(fn),
        lastActivity: () => (Date.now() < busyUntil ? Date.now() : busyUntil),
        firstDelayMs: 5,
        idleMs: 40,
      });
      daily.start();
      await new Promise((r) => setTimeout(r, 60));
      await daily.idle();
      expect(await fs.readdir(dir).catch(() => [])).toHaveLength(0);
      busyUntil = Date.now();
      await new Promise((r) => setTimeout(r, 200));
      await daily.idle();
      daily.close();
      expect(await fs.readdir(dir)).toHaveLength(1);
    } finally {
      repo.close();
    }
  });

  it('保留规则：两个月的每日备份清理后不超过 7 + 4 份，最近 7 天各一份都在', async () => {
    const dir = path.join(dataDir, 'daily');
    await fs.mkdir(dir);
    const today = new Date(2026, 11, 31, 9, 0, 0);
    const names: string[] = [];
    for (let i = 0; i < 60; i++) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, 9, 0, 0);
      const name = `reading-sby-${backupStamp(d)}.db`;
      names.push(name);
      await fs.writeFile(path.join(dir, name), '');
    }
    // 同一天两份：只留新的那份
    await fs.writeFile(path.join(dir, `reading-sby-${backupStamp(new Date(2026, 11, 31, 8, 0, 0))}.db`), '');
    await pruneDailyBackups(dir);
    const left = (await fs.readdir(dir)).sort().reverse();
    expect(left.length).toBeLessThanOrEqual(DAILY_KEEP_DAYS + WEEKLY_KEEP_WEEKS);
    expect(left.length).toBe(DAILY_KEEP_DAYS + WEEKLY_KEEP_WEEKS);
    expect(left.slice(0, DAILY_KEEP_DAYS)).toEqual(names.slice(0, DAILY_KEEP_DAYS));
    // 剩下的每份落在不同的周，且都比按天留的早
    const older = left.slice(DAILY_KEEP_DAYS).map((n) => parseBackupStamp(n)!);
    const mondays = new Set(older.map((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)).toDateString()));
    expect(mondays.size).toBe(WEEKLY_KEEP_WEEKS);
    // 再清一遍不动
    expect(await pruneDailyBackups(dir)).toEqual([]);
  });

  it('dailyToPrune：不足 7 天的全留', () => {
    const files = [0, 1, 2].map((i) => ({ file: `f${i}`, at: new Date(2026, 0, 10 - i) }));
    expect(dailyToPrune(files)).toEqual([]);
  });
});
