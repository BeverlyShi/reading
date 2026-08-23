/**
 * db/migrations.ts — 全部 schema 迁移的有序汇总。
 * 按版本段拆到 db/schema/*，此处顺序拼接为单一 MIGRATIONS（升序，即 migrate() 的推进顺序）。
 * 追加新迁移：在 schema/ 的最后一段末尾续写，版本号递增。
 * 导出供迁移回归测试分步驱动（先升到某版 → seed → 再升）；生产逻辑不依赖此导出。
 */
import { SCHEMA_V1_V12 } from './schema/v1_v12.js';
import { SCHEMA_V13_V20 } from './schema/v13_v20.js';
import { SCHEMA_V21_V35 } from './schema/v21_v35.js';
import { SCHEMA_V36_V50 } from './schema/v36_v50.js';
import { SCHEMA_V70_PLUS } from './schema/v70_plus.js';

export const MIGRATIONS: Array<{ version: number; sql: string }> = [
  ...SCHEMA_V1_V12,
  ...SCHEMA_V13_V20,
  ...SCHEMA_V21_V35,
  ...SCHEMA_V36_V50,
  ...SCHEMA_V70_PLUS,
];
