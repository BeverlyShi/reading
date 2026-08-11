/**
 * migration.duplicateColumnGuard.test.ts — db.ts 迁移兜底窄验证回归（code review #1）
 *
 * 背景：db.ts 对迁移失败里 /duplicate column name/i 的兜底原先是全局字符串匹配，一律
 * 视为幂等推进版本；本轮收窄为「解析该迁移 sql 里的全部 ALTER ADD COLUMN 语句 + 逐条
 * PRAGMA table_info 验证目标列已存在」才放行，否则原样抛出。
 *
 * 覆盖：
 *  - AC-真幂等：v57（单条 ALTER）重放，版本拨回 56、列已存在 → 静默通过，不抛错。
 *  - AC-假幂等：构造"多列 ALTER 批次中仅首列存在"的漂移场景（借用 v38 的 4 列 ALTER）
 *    → migrate 抛错而非吞掉。
 */
import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
}
type FakeDb = ReturnType<typeof makeDb>;
const mig = (db: FakeDb) => migrate(db as unknown as Parameters<typeof migrate>[0]);

async function version(db: FakeDb): Promise<number> {
  const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
  return rows[0]?.version ?? -1;
}

describe('迁移兜底窄验证 · duplicate column name', () => {
  it('AC-真幂等：v57 重放（版本拨回 56、列已存在）→ 静默通过', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // 拨回 56（context_text 列此时物理上仍然存在，模拟"正常迁移后版本号被误拨回"）
    await db.execute('UPDATE schema_version SET version = 56');
    // v68 不是纯 ALTER 批次（加列与会话键归并同处一个 foreign_keys=OFF 事务，同 v20/v54 口径），
    // 本兜底按设计不覆盖它；重放前把它加的三列去掉，让 v68 能原样重跑，
    // 测试焦点仍是 v57 那条纯 ALTER 的幂等放行。
    await db.execute('ALTER TABLE ai_conversations DROP COLUMN env');
    await db.execute('ALTER TABLE ai_conversations DROP COLUMN legacy_conversation_id');
    await db.execute('ALTER TABLE agent_messages DROP COLUMN legacy_conversation_id');

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(mig(db)).resolves.toBeUndefined();
    expect(await version(db)).toBe(LATEST);
    expect(warn.mock.calls.some(args => String(args[0]).includes('v57'))).toBe(true);
    warn.mockRestore();
  });

  it('AC-假幂等：多列 ALTER 批次仅首列存在（结构漂移）→ 抛错而非吞掉', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // 模拟 v38 批次（headline/archetype/slot/order_index 四列 ALTER）曾因异常中断——
    // headline 已落地，其余三列缺失；先把已落地的一列以外全部丢弃回到漂移前状态，
    // 再把版本拨回 37 重放，v38 重跑时会在第一条 ALTER（headline）就撞上 duplicate。
    await db.execute('ALTER TABLE canvas_clusters DROP COLUMN archetype');
    await db.execute('ALTER TABLE canvas_nodes DROP COLUMN slot');
    await db.execute('ALTER TABLE canvas_nodes DROP COLUMN order_index');
    await db.execute('UPDATE schema_version SET version = 37');

    await expect(mig(db)).rejects.toThrow(/Migration v38 failed/);

    // 版本号未被误推进（不是"看到报错字样就放行"）
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
    expect(rows[0].version).toBe(37);
  });
});
