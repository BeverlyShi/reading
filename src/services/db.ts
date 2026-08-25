import Database from '@tauri-apps/plugin-sql';
import { invoke } from '@tauri-apps/api/core';
import { migrate } from '@reading/core/db';

// 迁移定义与推进器已随数据层整体迁入 packages/core（桌面壳与无头 MCP 共用同一份），
// 此处原样再导出，保持历史 import 路径 `from './db'` 不变
// （迁移回归测试依赖 MIGRATIONS 分步驱动）。
export { MIGRATIONS, migrate, parseCreateIfNotExistsStatements } from '@reading/core/db';
export type { SqlExecutor } from '@reading/core/db';

export interface BatchStatement {
  sql: string;
  params: unknown[];
  /** CAS 断言：该语句必须恰好影响此行数，否则 Rust 侧回滚整批。缺省保持历史行为。 */
  expected_rows?: number;
}

let initPromise: Promise<Database> | null = null;

export function getDb(): Promise<Database> {
  if (!initPromise) {
    initPromise = Database.load('sqlite:reading-sby.db')
      .then(async db => {
        await db.execute('PRAGMA foreign_keys = ON');
        // WAL：写不阻塞读、读不阻塞写，大幅减少后台密集写入下的 "database is locked"
        await db.execute('PRAGMA journal_mode = WAL');
        // 锁忙时等待重试而非立即报错（SQLITE_BUSY）
        await db.execute('PRAGMA busy_timeout = 5000');
        await migrate(db);
        return db;
      })
      .catch(e => {
        initPromise = null; // allow retry on failure
        throw e;
      });
  }
  return initPromise;
}

/**
 * 一批写语句原子执行（Rust 侧在单条连接的真事务里跑完，全成才提交）。
 *
 * plugin-sql 的 db 每次 execute 都从连接池另取连接，所以「BEGIN IMMEDIATE + 若干语句 +
 * COMMIT」逐条发出去根本不在同一条连接上，写锁把自己挡死（database is locked）。需要真事务的
 * 多语句写一律走这里：调用方在事务外把语句算好（见 core 的 prepareOutlineRevision）。
 */
export async function executeBatchAtomic(
  statements: BatchStatement[]
): Promise<void> {
  await invoke('db_execute_batch', { statements });
}
