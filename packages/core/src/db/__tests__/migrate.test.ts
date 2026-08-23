/**
 * 数据层落地验证：node:sqlite 驱动 + 全量真实迁移能建出库、版本推到最新、重跑幂等。
 * 前端侧的迁移回归测试仍在 src/services/__tests__/migration.*.test.ts（走同一份 MIGRATIONS）。
 */
import { describe, it, expect } from 'vitest';
import { MIGRATIONS } from '../index.js';
import { latestSchemaVersion } from '../node.js';
import { makeMigratedDb } from '../../testing/db.js';

describe('migrate on node:sqlite', () => {
  it('跑完全量迁移后 schema_version 等于 MIGRATIONS 最高版', async () => {
    const db = await makeMigratedDb();
    const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version');
    expect(rows[0].version).toBe(latestSchemaVersion());
    db.close();
  });

  it('重跑 migrate 幂等（无新迁移则什么都不做）', async () => {
    const db = await makeMigratedDb();
    const before = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version');
    const { migrate } = await import('../migrate.js');
    await migrate(db);
    const after = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version');
    expect(after[0].version).toBe(before[0].version);
    db.close();
  });

  it('MIGRATIONS 版本号严格升序且无重复', () => {
    const versions = MIGRATIONS.map(m => m.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
  });
});
