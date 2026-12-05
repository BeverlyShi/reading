/**
 * @reading/core/api —— 知识库服务（后端）与各客户端之间的接口契约。浏览器安全（不引 node:*）。
 * 设计说明见 docs/architecture/backend-api.md。
 */
export * from './version.js';
export * from './protocol.js';
export * from './schema.js';
export * from './changes.js';
export * from './settings.js';
export type { OpSpec } from './op.js';
export * from './registry.js';
export * from './client.js';
