/**
 * 客户端的轻量入口（`@reading/core/service/client`）：只有端点、MessagePort 版客户端、信封与老通道的命令表，
 * 不带契约的 schema 与服务端。预加载脚本用它——每个窗口加载都要解析一遍，越小越好。
 */
export * from './endpoint.js';
export * from './portClient.js';
export * from './envelope.js';
export * from './legacy.js';
export type { ServiceBridge } from './bridgeClient.js';
