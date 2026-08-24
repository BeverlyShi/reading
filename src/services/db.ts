import Database from '@tauri-apps/plugin-sql';
import { migrate } from '@reading/core/db';

// 迁移定义与推进器已随数据层整体迁入 packages/core（桌面壳与无头 MCP 共用同一份），
// 此处原样再导出，保持历史 import 路径 `from './db'` 不变
// （迁移回归测试依赖 MIGRATIONS 分步驱动）。
export { MIGRATIONS, migrate, parseCreateIfNotExistsStatements } from '@reading/core/db';
export type { SqlExecutor } from '@reading/core/db';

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
