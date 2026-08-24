/**
 * outline —— 主题大纲的纯函数内核：类型 + 8 原语的校验与应用 + 快照序列化。
 * 不碰数据库、不碰时钟，外部能力一律经 OutlineOpsContext 注入；落库在 commands/outline.ts。
 */
export * from './types.js';
export * from './ops.js';
export * from './serialize.js';
