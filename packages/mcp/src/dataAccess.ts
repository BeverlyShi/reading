/**
 * dataAccess.ts — 无头 MCP 怎么碰用户的数据：不迁移、按次拿锁、拿不到锁不写。
 *
 * 规矩（架构方案 v2 的 A1）：
 *  1. **不跑 schema 迁移**：迁移只由 app 的知识库服务跑。本进程的 core 和 app 版本对不上时去迁移，会把库
 *     改成 app 不认识的样子。库比本进程认识的旧，就回一句给模型看的话，让用户先开一次 app。
 *  2. **app 没开时才在本进程里执行，执行那一次拿数据目录的锁，执行完就放**：一直拿着会让 app 起不来。
 *     拿不到（别的进程正写着）就照常读、但写一律拒绝（guardedExecutor），说清楚为什么。
 *  3. 本进程里的本地执行一次只跑一件（串行），锁的进出才对得上。
 *
 * 从 server.ts 拆出来为了能单测（server.ts 一加载就开库、连 stdio）。
 */
import {
  DataDirLockedError,
  acquireDataDirLock,
  describeHolder,
  latestSchemaVersion,
  openAppDb,
  readSchemaVersion,
  type LockHolder,
} from '@reading/core/db/node';
import type { SqlExecutor } from '@reading/core/db';

export type ClosableDb = SqlExecutor & { close(): void };

/** 无头 MCP 开库：不迁移（版本对不上只告警） */
export function openMcpDb(dataDir?: string): Promise<ClosableDb> {
  return openAppDb(dataDir, { migrate: false });
}

/** 库比本进程认识的旧：回给模型的一句话；版本对得上（或库更新）为 null */
export async function schemaHint(db: SqlExecutor): Promise<string | null> {
  const current = await readSchemaVersion(db);
  const latest = latestSchemaVersion();
  if (current >= latest) return null;
  return (
    `Reading 的数据库还是旧版本（v${current}，这个连接器需要 v${latest}）。连接器不自己升级数据库：` +
    `请让用户先打开一次 Reading app（打开时会自动升级），再重试这次调用。`
  );
}

/** 写闸：canWrite() 为真才放行 execute；select 一律放行 */
export function guardedExecutor(db: SqlExecutor, canWrite: () => string | null): SqlExecutor {
  return {
    execute(sql, params) {
      const denied = canWrite();
      if (denied) return Promise.reject(new Error(denied));
      return db.execute(sql, params);
    },
    select(sql, params) {
      return db.select(sql, params);
    },
  };
}

/** 不在 run() 里（app 开着、写该转发给 app）却要写 */
const OUTSIDE_LOCAL = 'Reading app 正在运行，写入要交给 app 执行：请重试这次调用。';

export interface LocalRunner {
  /** 给工具依赖用的连接：没拿着锁时写会被拒 */
  db: SqlExecutor;
  /** 在本进程里执行一次：先拿锁（最多等 waitMs），执行完放；拿不到就只读地执行 */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export function createLocalRunner(opts: { dataDir: string; db: SqlExecutor; version: string; waitMs?: number }): LocalRunner {
  /** null = 拿着锁可写；字符串 = 不可写的原因 */
  let denied: string | null = OUTSIDE_LOCAL;
  let queue: Promise<unknown> = Promise.resolve();
  const deniedFor = (holder: LockHolder | null) =>
    `Reading 的数据正被另一个进程使用（${describeHolder(holder)}），这次写入没有执行。` +
    `请让用户打开 Reading app 后再试，或稍后重试。`;

  const once = async <T>(fn: () => Promise<T>): Promise<T> => {
    let release: (() => void) | null = null;
    try {
      const lock = await acquireDataDirLock(opts.dataDir, { kind: 'mcp', version: opts.version }, { waitMs: opts.waitMs ?? 2_000 });
      release = () => lock.release();
      denied = null;
    } catch (e) {
      if (!(e instanceof DataDirLockedError)) throw e;
      denied = deniedFor(e.holder);
    }
    try {
      return await fn();
    } finally {
      denied = OUTSIDE_LOCAL;
      release?.();
    }
  };

  return {
    db: guardedExecutor(opts.db, () => denied),
    run<T>(fn: () => Promise<T>): Promise<T> {
      const next = queue.then(() => once(fn));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
