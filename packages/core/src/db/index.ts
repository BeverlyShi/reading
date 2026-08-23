/**
 * db —— 纯定义入口：迁移清单 + migrate + SqlExecutor 接口，**不得 import 任何 `node:*`**。
 * 前端（浏览器侧）import 的就是这里；node:sqlite 驱动在 `@reading/core/db/node`。
 */
export type { SqlExecutor, Migration } from './types.js';
export { MIGRATIONS } from './migrations.js';
export { migrate, parseCreateIfNotExistsStatements } from './migrate.js';
