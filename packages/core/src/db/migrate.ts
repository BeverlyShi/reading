/**
 * db/migrate.ts — 迁移推进器（原 src/services/db.ts 的 migrate/parseAddColumnStatements/columnExists，
 * 随数据层整体迁入 core；前端经 src/services/db.ts re-export，历史 import 路径不变）。
 */
import type { SqlExecutor } from './types.js';
import { MIGRATIONS } from './migrations.js';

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

async function columnExists(db: SqlExecutor, table: string, column: string): Promise<boolean> {
  const cols = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table})`);
  return cols.some(c => c.name === column);
}

export async function migrate(db: SqlExecutor): Promise<void> {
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

  await healCreateDrift(db, current);
}

/**
 * 从迁移 SQL 里解析出全部 `CREATE TABLE/INDEX IF NOT EXISTS` 语句，返回其中的建表名。
 * 若 sql 中存在任何非该形态的语句（ALTER/INSERT/UPDATE 等），返回 null——
 * 表示这批迁移不是「纯建表建索引」，重放不一定幂等，不参与漂移自愈。
 */
export function parseCreateIfNotExistsStatements(sql: string): { tables: string[] } | null {
  const withoutComments = sql.replace(/--[^\n]*/g, '');
  const statements = withoutComments
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0);

  if (statements.length === 0) return null;

  const tables: string[] = [];
  for (const stmt of statements) {
    const table = /^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][A-Za-z0-9_]*)\b/i.exec(stmt);
    if (table) {
      tables.push(table[1]);
      continue;
    }
    const index =
      /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+[A-Za-z_][A-Za-z0-9_]*\s+ON\s+[A-Za-z_][A-Za-z0-9_]*\b/i.exec(stmt);
    if (!index) return null;
  }
  return { tables };
}

/**
 * 从迁移 SQL 里解析出全部 `DROP TABLE [IF EXISTS] <t>` 的表名。
 * 与 CREATE 解析不同，这里不要求整批"纯净"：只要出现 DROP TABLE 就把表名捡出来，
 * 同批里混着 ALTER/DML 也照收——只是用来认「这张表已经被退役了」，不涉及重放。
 */
export function parseDropTableStatements(sql: string): string[] {
  const withoutComments = sql.replace(/--[^\n]*/g, '');
  const statements = withoutComments
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0);

  const tables: string[] = [];
  for (const stmt of statements) {
    const m = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?[`"[]?([A-Za-z_][A-Za-z0-9_]*)[`"\]]?/i.exec(stmt);
    if (m) tables.push(m[1]);
  }
  return tables;
}

/**
 * 收集「已退役」的表名 → 最后一次 drop 掉它的迁移版本号。只看已应用（version <= current）
 * 的迁移：还没跑到的 drop 不算数，那张表此刻仍该存在。
 */
function collectDroppedTables(current: number): Map<string, number> {
  const dropped = new Map<string, number>();
  for (const m of MIGRATIONS) {
    if (m.version > current) continue;
    for (const table of parseDropTableStatements(m.sql)) {
      const prev = dropped.get(table) ?? 0;
      if (m.version > prev) dropped.set(table, m.version);
    }
  }
  return dropped;
}

/**
 * 结构漂移自愈：多条开发分支共用同一个开发库时，甲分支先把 schema_version 推到 N，
 * 乙分支上的 v N 迁移就被主循环的 `m.version > current` 永远跳过——版本号说已经建了，
 * 表其实从没建出来，运行时一路报 "no such table"。
 *
 * 只对**纯 CREATE ... IF NOT EXISTS** 的迁移做补建（整段重放天然幂等），发现建表目标里
 * 有任何一张缺失就原样重放整段 sql（索引也一并补回来），版本号不动——版本本来就没错，
 * 错的是表。带 ALTER/DML 的迁移不碰：重放不幂等，宁可让它照旧报错。
 *
 * 但「缺失」不等于「漂移」：功能退役时会有一条高版本迁移 DROP 掉一批表（如 v99 退役内置
 * agent 的 agent_* 十四张），而当初建它们的 v50/v51/v72 正好是纯 CREATE IF NOT EXISTS
 * 形态——自愈在 migrate 末尾看见表没了就整段重放，drop 完的表当场被建回来，退役等于没做。
 * 所以补建前先扫一遍所有已应用迁移里的 DROP TABLE，凡被**更高版本** drop 掉的表名一律从
 * 「缺失即补建」名单里剔除。只认严格更高的版本：同批次内先 drop 后 create 的重建写法
 * （如 v52 补救 chat_evidence）目标仍然该在，不能误伤。
 */
async function healCreateDrift(db: SqlExecutor, current: number): Promise<void> {
  const dropped = collectDroppedTables(current);

  for (const m of MIGRATIONS) {
    if (m.version > current) continue;

    const created = parseCreateIfNotExistsStatements(m.sql);
    // tables 为空 = 这批只建索引，索引依附的表不归它管，交给建表那批去判
    if (!created || created.tables.length === 0) continue;

    // 已被更高版本 drop 掉的表 = 退役，不是漂移，不参与补建
    const candidates = created.tables.filter(t => (dropped.get(t) ?? 0) <= m.version);
    if (candidates.length === 0) continue;

    const placeholders = candidates.map(() => '?').join(', ');
    const rows = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${placeholders})`,
      candidates,
    );
    const existing = new Set(rows.map(r => r.name));
    const missing = candidates.filter(t => !existing.has(t));
    if (missing.length === 0) continue;

    console.warn(`[migrate] v${m.version} 漂移自愈：补建表 ${missing.join(', ')}`);
    await db.execute(m.sql);
  }
}
