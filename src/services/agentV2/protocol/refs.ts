/**
 * protocol/refs.ts — 兼容壳：ref 命名约定已迁到 packages/core（`@reading/core/refs`），
 * 无头侧（MCP 工具）与 app 内 agent 必须构造出逐字相同的 ref，故只留一份实现。
 * 新代码请直接从 `@reading/core/refs` 取。
 */
export * from '@reading/core/refs';
