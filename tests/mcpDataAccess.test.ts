// @vitest-environment node
/**
 * 无头 MCP 碰数据的规矩（packages/mcp/src/dataAccess.ts，架构方案 v2 的 A1）与评测脚本的数据目录（eval/run.ts）：
 *  - 开库不迁移；库比本进程旧时回一句给模型看的话
 *  - 本地执行那一次拿锁、执行完放；拿不到锁时读照常、写被拒（说清楚谁占着）
 *  - 评测必须显式给数据目录，默认拒绝真实目录
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openNodeSqlite, readSchemaVersion, tryAcquireDataDirLock } from '@reading/core/db/node';
import { dataLockPath, dbPath, defaultAppDataDir } from '@reading/core/paths';

import { createLocalRunner, openMcpDb, schemaHint } from '../packages/mcp/src/dataAccess';
import { resolveEvalDataDir } from '../packages/mcp/src/eval/run';

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-data-'));
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function oldDb(): Promise<void> {
  const db = openNodeSqlite(dbPath(dataDir));
  await db.execute('CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1); CREATE TABLE t (x TEXT);');
  db.close();
}

describe('无头 MCP 开库', () => {
  it('不迁移：老库原样沿用，并回一句让用户先开 app', async () => {
    await oldDb();
    const db = await openMcpDb(dataDir);
    expect(await readSchemaVersion(db)).toBe(1);
    const hint = await schemaHint(db);
    expect(hint).toMatch(/旧版本（v1/);
    expect(hint).toMatch(/打开一次 Reading app/);
    db.close();
  });
});

describe('本地执行按次拿锁', () => {
  it('执行时拿着锁、可写；执行完放锁，执行之外写被拒', async () => {
    await oldDb();
    const db = await openMcpDb(dataDir);
    const local = createLocalRunner({ dataDir, db, version: '0.1.0', waitMs: 0 });
    await local.run(async () => {
      expect(fs.existsSync(dataLockPath(dataDir))).toBe(true);
      await local.db.execute('INSERT INTO t VALUES (?)', ['a']);
    });
    expect(fs.existsSync(dataLockPath(dataDir))).toBe(false);
    await expect(local.db.execute('INSERT INTO t VALUES (?)', ['b'])).rejects.toThrow(/交给 app/);
    expect(await local.db.select('SELECT x FROM t')).toEqual([{ x: 'a' }]);
    db.close();
  });

  it('别的进程拿着锁：读照常，写被拒并说出占用者，别人的锁不动', async () => {
    await oldDb();
    const db = await openMcpDb(dataDir);
    const app = tryAcquireDataDirLock(dataDir, { kind: 'app', version: '9.9.9' }).lock!;
    const local = createLocalRunner({ dataDir, db, version: '0.1.0', waitMs: 0 });
    const rows = await local.run(() => local.db.select<Array<{ x: string }>>('SELECT x FROM t'));
    expect(rows).toEqual([]);
    const err = await local.run(() => local.db.execute('INSERT INTO t VALUES (?)', ['c'])).catch((e) => e);
    expect(String(err)).toMatch(/Reading app v9\.9\.9/);
    expect(fs.existsSync(dataLockPath(dataDir))).toBe(true);
    app.release();
    db.close();
  });

  it('本地执行串行：前一件没完，后一件不会进来抢锁', async () => {
    await oldDb();
    const db = await openMcpDb(dataDir);
    const local = createLocalRunner({ dataDir, db, version: '0.1.0', waitMs: 0 });
    const order: string[] = [];
    const a = local.run(async () => {
      order.push('a-start');
      await new Promise((r) => setTimeout(r, 50));
      await local.db.execute('INSERT INTO t VALUES (?)', ['a']);
      order.push('a-end');
    });
    const b = local.run(async () => {
      order.push('b-start');
      await local.db.execute('INSERT INTO t VALUES (?)', ['b']);
    });
    await Promise.all([a, b]);
    expect(order).toEqual(['a-start', 'a-end', 'b-start']);
    db.close();
  });
});

describe('评测脚本的数据目录', () => {
  it('没给数据目录：拒绝', () => {
    expect(() => resolveEvalDataDir(undefined, {})).toThrow(/显式给数据目录/);
  });

  it('真实目录：默认拒绝，READING_EVAL_REAL_DATA=1 才放行', () => {
    const real = defaultAppDataDir();
    expect(() => resolveEvalDataDir(real, {})).toThrow(/真实数据目录/);
    expect(resolveEvalDataDir(undefined, { READING_DATA_DIR: real, READING_EVAL_REAL_DATA: '1' })).toEqual({ dataDir: real, real: true });
  });

  it('快照目录：放行，标成非真实', () => {
    expect(resolveEvalDataDir(undefined, { READING_DATA_DIR: dataDir })).toEqual({ dataDir, real: false });
  });
});
