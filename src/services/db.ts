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

/**
 * 从迁移 SQL 里解析出全部 `ALTER TABLE <t> ADD COLUMN <c> ...` 语句。
 * 若 sql 中存在任何非该形态的语句（含注释外的其他 DDL/DML），返回 null——
 * 表示这批迁移不适用"逐列存在性验证"的窄幂等判断，交由外层原样抛错。
 */
function parseAddColumnStatements(sql: string): Array<{ table: string; column: string }> | null {
  const withoutComments = sql.replace(/--[^\n]*/g, '');
  const statements = withoutComments
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0);

  if (statements.length === 0) return null;

  const results: Array<{ table: string; column: string }> = [];
  for (const stmt of statements) {
    const m = /^ALTER\s+TABLE\s+([A-Za-z_][A-Za-z0-9_]*)\s+ADD\s+COLUMN\s+([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(stmt);
    if (!m) return null;
    results.push({ table: m[1], column: m[2] });
  }
  return results;
}

async function columnExists(db: Database, table: string, column: string): Promise<boolean> {
  const cols = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table})`);
  return cols.some(c => c.name === column);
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
          // 这是幂等冲突而非真实故障。但该错误文案是全局字符串匹配，不能仅凭报错字样
          // 就断言"整批已生效"：批次里可能是多条 ADD COLUMN，只有其中一列因结构漂移
          // 已存在、其余列其实没加上（假幂等）。窄验证：仅当该迁移 sql 完全由
          // ALTER TABLE ADD COLUMN 语句组成，且逐条用 PRAGMA table_info 验证每个
          // 目标列都已物理存在时，才视为真幂等推进版本；否则原样抛出，不吞真实故障。
          if (/duplicate column name/i.test(message)) {
            const addColumns = parseAddColumnStatements(m.sql);
            if (addColumns) {
              const existsFlags = await Promise.all(
                addColumns.map(({ table, column }) => columnExists(db, table, column)),
              );
              if (existsFlags.every(Boolean)) {
                console.warn(`[migrate] v${m.version} 列已存在（重放场景），视为已应用: ${message}`);
                await db.execute('UPDATE schema_version SET version = ?', [m.version]);
                current = m.version;
                continue;
              }
            }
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
