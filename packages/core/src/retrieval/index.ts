/**
 * retrieval —— 检索编排内核（原 src/services/retrieval/，BEV-378 A1 抽出）。
 *
 * 零 SQL、零 Tauri、零 DOM：全部 IO 经 `RetrievalPorts` 注入，桌面 app（Tauri 适配器）、
 * 无头 MCP（node 适配器）与评测脚本共用这一份算法。
 */
export * from './constants.js';
export * from './lexicalQuery.js';
export * from './neighbors.js';
export * from './ports.js';
export * from './pipeline.js';
export * from './rrf.js';
