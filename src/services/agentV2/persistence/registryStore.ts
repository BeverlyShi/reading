/**
 * persistence/registryStore.ts — v2 研究会话 / 证据登记簿持久化出口（BEV-370/373）
 *
 * 实现按话题拆成三个文件（守 400 行/文件惯例）：
 *  - registrySessionStore.ts：会话创建/查询/终态迁移/累计墙钟。
 *  - registryAttemptStore.ts：检索认领（预算 claim）/ 候选证据别名登记 / 预算派生。
 *  - registryEvidenceStore.ts：引用即晋升的 Evidence 落点（BEV-373）。
 * 这里只做桶导出，保持单一 import 路径（`persistence/index.ts` 的
 * `export * as registryStore from './registryStore'` 不受影响）。
 */

export * from './registrySessionStore';
export * from './registryAttemptStore';
export * from './registryEvidenceStore';
