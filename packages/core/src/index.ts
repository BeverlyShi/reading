/**
 * @reading/core —— 可脱离 UI 独立运行的内核：数据层 + 检索 + 多表事务命令 + 钥匙串。
 * 桌面壳与无头 MCP 都只是它的一张皮。
 *
 * 注意：本入口会拉起 `node:*`（db/node、keychain），浏览器侧请只 import 子路径
 * `@reading/core/db`（纯定义）。
 */
export * from './db/index.js';
export * from './db/node.js';
export * from './commands/index.js';
export * from './outline/index.js';
export * from './retrieval/index.js';
export * from './keychain/index.js';
export * from './fts/index.js';
export * from './vector/index.js';
export * from './refs.js';
export * from './tools/index.js';
export * from './paths.js';
