import Database from '@tauri-apps/plugin-sql';
import { MIGRATIONS } from './db/migrations';

// 迁移定义已按版本段拆到 db/schema/*，由 db/migrations.ts 汇总；此处再导出，
// 保持历史 import 路径 `from './db'` 不变（迁移回归测试依赖 MIGRATIONS 分步驱动）。
export { MIGRATIONS };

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

export async function migrate(db: Database): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)
  `);

  const rows = await db.select<Array<{ version: number }>>(
    'SELECT version FROM schema_version LIMIT 1'
  );
  if (rows.length === 0) {
    await db.execute('INSERT INTO schema_version VALUES (0)');
  }

  let current = rows[0]?.version ?? 0;

  for (const m of MIGRATIONS) {
    if (m.version > current) {
      // 历史版本 v20/v30/v35 已内部管理事务（BEGIN/COMMIT），避免嵌套 BEGIN 报错；
      // 其他版本无事务，包装成单次执行以原子化迁移 + 版本推进
      const hasManagedTransaction = /\bBEGIN\b/i.test(m.sql);

      if (hasManagedTransaction) {
        // v20/v30/v35 内部已有 BEGIN/COMMIT，直接执行，然后更新版本号
        await db.execute(m.sql);
        await db.execute('UPDATE schema_version SET version = ?', [m.version]);
      } else {
        // 其他版本：在单次 execute 内包装事务，防半迁移态
        try {
          await db.execute(
            `BEGIN IMMEDIATE;\n${m.sql}\nUPDATE schema_version SET version = ${m.version};\nCOMMIT;`
          );
        } catch (error) {
          // 事务失败时尝试回滚（可能连接已离开事务，吞掉回滚错误）
          try {
            await db.execute('ROLLBACK;');
          } catch {
            // 忽略回滚错误
          }
          const message =
            error instanceof Error ? error.message : String(error);
          // BEV-377 第三步：SQLite 的 ALTER TABLE ADD COLUMN 无 IF NOT EXISTS 语法。
          // 版本被回退重放场景（见 migration.v52.test.ts：漂移修复测试人为把
          // schema_version 拨回 51 后重跑 migrate()，51 之后的迁移全部重放一次）下，
          // 若该列物理上已存在（前一次正常迁移已加过），会报 "duplicate column name"——
          // 这是幂等冲突而非真实故障，视为该迁移已生效，推进版本号后继续，不中断迁移链。
          if (/duplicate column name/i.test(message)) {
            console.warn(`[migrate] v${m.version} 列已存在（重放场景），视为已应用: ${message}`);
            await db.execute('UPDATE schema_version SET version = ?', [m.version]);
            current = m.version;
            continue;
          }
          throw new Error(
            `Migration v${m.version} failed: ${message}`
          );
        }
      }
      current = m.version;
    }
  }
}
