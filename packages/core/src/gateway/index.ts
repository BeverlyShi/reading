/**
 * @reading/core/gateway — 模型网关（架构任务 11）：三套模型接入合一。
 *
 * - 服务商适配与登记：providers/（换服务商只改这里和 models.ts）
 * - 任务 → 模型、助手模型 → 服务商 + Pi 模型 id：models.ts
 * - Key：宿主注入 readKey（界面经桌面壳读钥匙串；Node 侧见 ./node 的 readProviderKey）
 * - 重试与超时：http.ts；用量统计：usage.ts
 *
 * 本入口与进程无关（不碰 node:*），界面可以直接引；Node 侧接线在 `@reading/core/gateway/node`。
 */

export * from './types.js';
export * from './errors.js';
export * from './http.js';
export * from './models.js';
export * from './usage.js';
export * from './gateway.js';
export { PROVIDERS, getProvider, isProviderId, keychainProviders, type ProviderId, type ProviderInfo } from './providers/index.js';
export { deepseekAdapter, DEEPSEEK_BASE_URL, DEEPSEEK_TOOLS_BASE_URL } from './providers/deepseek.js';
export { containsDsml, stripDsml, salvageDsmlToolCalls, DsmlStreamFilter } from './dsmlGuard.js';
export { ToolCallAssembler } from './toolCallAssembly.js';
